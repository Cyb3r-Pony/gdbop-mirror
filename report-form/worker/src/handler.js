// Request handling for POST /api/report and GET /api/file/... Kept free of
// Worker-only imports so it can be unit-tested in plain Node; index.js injects
// `EmailMessage`.
//
// Order of checks is deliberate: cheap and anonymous-safe first (origin,
// method, rate limit, size), then validation of the text and the images, and
// only then the single-use Turnstile token, so a typo in the form doesn't burn
// the user's captcha. Images go to a private R2 "quarantine/" prefix and are
// only ever served (via signed links) after the GitHub Action has scanned and
// re-encoded them into "clean/".
import { LIMITS, IMAGE_DECLARATION_TYPES } from './schema.js';
import { FILE_LIMITS, IMAGE_TYPES, detectImageType, REPORT_ID_RE, FILE_NAME_RE, keyFor } from './files.js';
import { validateReport } from './validate.js';
import { buildReportEmail, newReportId } from './format.js';
import { buildReportHtml } from './format-html.js';
import { buildMime } from './mime.js';
import { signFile, verifyFile, LINK_TTL_SECONDS } from './sign.js';
import { intelConfig, extractIndicators, reporterMacs, findLinks, storeReport } from './intel.js';

const TURNSTILE_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...headers,
    },
  });

const allowedOrigins = (env) =>
  (env.ALLOWED_ORIGINS || 'https://report.gdbop.bg').split(',').map((s) => s.trim()).filter(Boolean);

// Reads at most `max` bytes; aborts early instead of buffering an oversized body.
// Returns a Uint8Array, or null if the body is larger than `max`.
const readLimited = async (request, max) => {
  const declared = Number(request.headers.get('Content-Length'));
  if (Number.isFinite(declared) && declared > max) return null;
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let off = 0;
  for (const c of chunks) { all.set(c, off); off += c.byteLength; }
  return all;
};

// JSON (text only) or multipart/form-data (a JSON `report` part + `files` parts).
// Returns { payload, files } or { status, error }.
const parseBody = async (request) => {
  const type = request.headers.get('Content-Type') || '';
  const lower = type.toLowerCase();
  const decode = (bytes) => new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  try {
    if (lower.startsWith('application/json')) {
      const bytes = await readLimited(request, LIMITS.bodyBytes);
      if (bytes === null) return { status: 413, error: 'too_large' };
      return { payload: JSON.parse(decode(bytes)), files: [] };
    }
    if (lower.startsWith('multipart/form-data')) {
      const bytes = await readLimited(request, FILE_LIMITS.maxBodyBytes);
      if (bytes === null) return { status: 413, error: 'too_large' };
      const form = await new Response(bytes, { headers: { 'Content-Type': type } }).formData();
      const report = form.get('report');
      const files = form.getAll('files');
      if (typeof report !== 'string' || report.length > LIMITS.bodyBytes || files.some((f) => typeof f === 'string')) {
        return { status: 400, error: 'bad_request' };
      }
      return { payload: JSON.parse(report), files };
    }
    return { status: 415, error: 'unsupported_media_type' };
  } catch {
    return { status: 400, error: 'bad_request' };
  }
};

// Returns { items: [{ bytes, kind }] } or { error: code }.
const checkFiles = async (files, env) => {
  if (files.length === 0) return { items: [] };
  if (!env.UPLOADS || !env.FILE_LINK_SECRET) return { error: 'unavailable' };
  if (files.length > FILE_LIMITS.maxFiles) return { error: 'too_many' };
  const items = [];
  for (const f of files) {
    if (f.size === 0) return { error: 'bad_type' };
    if (f.size > FILE_LIMITS.maxBytes) return { error: 'too_large' };
    const bytes = new Uint8Array(await f.arrayBuffer());
    const kind = detectImageType(bytes);
    if (!kind) return { error: 'bad_type' };
    items.push({ bytes, kind });
  }
  return { items };
};

// Hostnames a Turnstile token may have been issued on: TURNSTILE_HOSTNAMES if set
// (local dev uses Cloudflare's test keys, which report "example.com"), otherwise
// the hosts of ALLOWED_ORIGINS.
const turnstileHostnames = (env) =>
  (env.TURNSTILE_HOSTNAMES
    ? env.TURNSTILE_HOSTNAMES.split(',')
    : allowedOrigins(env).map((o) => { try { return new URL(o).hostname; } catch { return ''; } })
  ).map((h) => h.trim().toLowerCase()).filter(Boolean);

const verifyTurnstile = async (token, ip, env, fetchFn) => {
  if (typeof token !== 'string' || token.length === 0 || token.length > 2048) return 'failed';
  const form = new FormData();
  form.append('secret', env.TURNSTILE_SECRET);
  form.append('response', token);
  if (ip) form.append('remoteip', ip);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 5000);
  try {
    const res = await fetchFn(TURNSTILE_URL, { method: 'POST', body: form, signal: ctl.signal });
    const data = await res.json();
    // A valid token from a page on another hostname (same site key) is still refused.
    const host = typeof data.hostname === 'string' ? data.hostname.toLowerCase() : '';
    return data.success === true && turnstileHostnames(env).includes(host) ? 'ok' : 'failed';
  } catch {
    return 'unavailable';
  } finally {
    clearTimeout(timer);
  }
};

// Starts the scan workflow right away. Failure is not fatal: the workflow also
// runs on a schedule and will pick the files up.
const dispatchScan = async (env, fetchFn) => {
  if (!env.GITHUB_DISPATCH_TOKEN || !env.GITHUB_REPO) return;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 4000);
  try {
    const res = await fetchFn(`https://api.github.com/repos/${env.GITHUB_REPO}/actions/workflows/scan-uploads.yml/dispatches`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.GITHUB_DISPATCH_TOKEN}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'report-form',
      },
      body: JSON.stringify({ ref: env.GITHUB_REF || 'main' }),
      signal: ctl.signal,
    });
    if (!res.ok) console.error('scan dispatch failed:', res.status);
  } catch {
    console.error('scan dispatch failed');
  } finally {
    clearTimeout(timer);
  }
};

const FILE_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'private, no-store',
  'Content-Security-Policy': "default-src 'none'; sandbox",
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-Robots-Tag': 'noindex, nofollow',
};

// GET /api/file/<reportId>/<uuid.ext>?exp=<unix>&sig=<hmac>
// Serves only from clean/ (scanned + re-encoded), only with a valid signature.
const handleFile = async (request, env, url, now) => {
  if (request.method !== 'GET' && request.method !== 'HEAD') return json(405, { ok: false, error: 'method_not_allowed' }, { Allow: 'GET, HEAD' });
  const m = url.pathname.match(/^\/api\/file\/([^/]+)\/([^/]+)$/);
  if (!env.UPLOADS || !env.FILE_LINK_SECRET || !m || !REPORT_ID_RE.test(m[1]) || !FILE_NAME_RE.test(m[2])) {
    return json(404, { ok: false, error: 'not_found' });
  }
  const [, id, name] = m;
  const exp = Number(url.searchParams.get('exp'));
  const sig = url.searchParams.get('sig') || '';
  const nowSec = Math.floor(now().getTime() / 1000);
  if (!Number.isSafeInteger(exp) || exp > nowSec + LINK_TTL_SECONDS + 60) return json(403, { ok: false, error: 'bad_link' });
  if (exp < nowSec) return json(403, { ok: false, error: 'expired' });
  if (!(await verifyFile(env.FILE_LINK_SECRET, id, name, exp, sig))) return json(403, { ok: false, error: 'bad_link' });

  const obj = await env.UPLOADS.get(keyFor('clean', id, name));
  if (obj) {
    const ext = name.split('.').pop();
    return new Response(request.method === 'HEAD' ? null : obj.body, {
      status: 200,
      headers: {
        ...FILE_HEADERS,
        'Content-Type': IMAGE_TYPES[ext].mime,
        'Content-Disposition': `attachment; filename="${name}"`,
      },
    });
  }
  if (await env.UPLOADS.head(keyFor('rejected', id, name))) return json(410, { ok: false, error: 'rejected' });
  if (await env.UPLOADS.head(keyFor('quarantine', id, name))) return json(202, { ok: false, error: 'pending' }, { 'Retry-After': '120' });
  return json(404, { ok: false, error: 'not_found' });
};

export const handleRequest = async (request, env, { EmailMessage, fetchFn = fetch, now = () => new Date() } = {}) => {
  const url = new URL(request.url);

  // Signed download links are opened from an email: no Origin header, no CORS.
  if (url.pathname.startsWith('/api/file/')) return handleFile(request, env, url, now);

  const origin = request.headers.get('Origin');
  const originOk = origin !== null && allowedOrigins(env).includes(origin);
  const cors = originOk
    ? {
        'Access-Control-Allow-Origin': origin,
        Vary: 'Origin',
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Max-Age': '600',
      }
    : {};

  if (url.pathname !== '/api/report') return json(404, { ok: false, error: 'not_found' });
  if (!originOk) return json(403, { ok: false, error: 'forbidden_origin' });
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (request.method !== 'POST') return json(405, { ok: false, error: 'method_not_allowed' }, { ...cors, Allow: 'POST, OPTIONS' });

  const ip = request.headers.get('CF-Connecting-IP') || '';

  // Before the body is read: a throttled client cannot make the Worker buffer
  // and parse megabytes of multipart data.
  if (env.RATE_LIMITER) {
    const { success } = await env.RATE_LIMITER.limit({ key: ip || 'unknown' });
    if (!success) return json(429, { ok: false, error: 'rate_limited' }, { ...cors, 'Retry-After': '60' });
  }

  const parsed = await parseBody(request);
  if (parsed.error) return json(parsed.status, { ok: false, error: parsed.error }, cors);
  const { payload, files } = parsed;

  const result = validateReport(payload);
  // Honeypot filled: pretend success so the bot learns nothing, send nothing.
  if (result.value?.honeypot) return json(200, { ok: true, id: newReportId(now()) }, cors);

  const upload = await checkFiles(files, env);
  const fields = { ...result.errors };
  if (upload.error) fields.files = upload.error;
  // Images in the lines of IMAGE_DECLARATION_TYPES need an explicit declaration.
  if (files.length > 0 && IMAGE_DECLARATION_TYPES.includes(result.value?.crimeType) && payload.childrenAck !== true) {
    fields.childrenAck = 'required';
  }
  if (Object.keys(fields).length) return json(422, { ok: false, error: 'validation', fields }, cors);

  const captcha = await verifyTurnstile(payload.captchaToken, ip, env, fetchFn);
  if (captcha === 'unavailable') return json(503, { ok: false, error: 'captcha_unavailable' }, cors);
  if (captcha !== 'ok') return json(403, { ok: false, error: 'captcha_failed' }, cors);

  const received = now();
  const id = newReportId(received);

  const stored = [];
  try {
    for (const { bytes, kind } of upload.items) {
      const name = `${crypto.randomUUID()}.${IMAGE_TYPES[kind].ext}`;
      await env.UPLOADS.put(keyFor('quarantine', id, name), bytes, { httpMetadata: { contentType: IMAGE_TYPES[kind].mime } });
      stored.push({ name, kind, size: bytes.byteLength });
    }
  } catch {
    console.error('report upload failed');
    await Promise.allSettled(stored.map((s) => env.UPLOADS.delete(keyFor('quarantine', id, s.name))));
    return json(502, { ok: false, error: 'storage_failed' }, cors);
  }

  let links = [];
  if (stored.length) {
    const exp = Math.floor(received.getTime() / 1000) + LINK_TTL_SECONDS;
    const base = (env.PUBLIC_BASE_URL || allowedOrigins(env)[0]).replace(/\/$/, '');
    links = await Promise.all(
      stored.map(async (s) => ({
        mime: IMAGE_TYPES[s.kind].mime,
        size: s.size,
        url: `${base}/api/file/${id}/${s.name}?exp=${exp}&sig=${await signFile(env.FILE_LINK_SECRET, id, s.name, exp)}`,
      })),
    );
    await dispatchScan(env, fetchFn);
  }

  // Links to earlier reports (off unless INTEL_ENABLED and D1 are set up). A
  // failure only adds a note to the email; the report itself still goes out.
  const v = result.value;
  const intelCfg = intelConfig(env);
  let intel = null;
  let record = null;
  if (intelCfg) {
    try {
      const indicators = await extractIndicators([v.suspect, v.content], { exclude: { phone: v.phone, email: v.email } });
      const macs = await reporterMacs(intelCfg.hmacSecret, { name: v.fullName, phone: v.phone, email: v.email });
      record = { id, receivedAt: received, crimeType: v.crimeType, indicators, macs, reporter: { fullName: v.fullName, phone: v.phone, email: v.email } };
      intel = await findLinks(intelCfg, { indicators, macs, now: received });
    } catch {
      console.error('intel lookup failed');
      intel = { error: true };
    }
  }

  try {
    const emailData = {
      id,
      receivedAt: received,
      country: /^[A-Z]{2}$/.test(request.cf?.country || '') ? request.cf.country : '',
      files: links,
      intel,
    };
    const { subject, text } = buildReportEmail(v, emailData);
    const html = buildReportHtml(v, emailData);
    const raw = buildMime({
      from: env.REPORT_FROM,
      fromName: 'gdbop.bg reports',
      to: env.REPORT_TO,
      subject,
      text,
      html,
      messageId: id.toLowerCase(),
      date: received,
    });
    await env.SEND_EMAIL.send(new EmailMessage(env.REPORT_FROM, env.REPORT_TO, raw));
  } catch (err) {
    // Never log the payload or the error text (it could echo personal data).
    console.error('report send failed:', err instanceof Error ? err.name : 'unknown');
    return json(502, { ok: false, error: 'send_failed' }, cors);
  }

  // Recorded only once the email is out, so a failed send leaves no trace here.
  if (intelCfg && record) {
    try {
      await storeReport(intelCfg, record);
    } catch {
      console.error('intel store failed');
    }
  }

  return json(200, { ok: true, id }, cors);
};
