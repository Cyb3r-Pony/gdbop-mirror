import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mailPart } from './mail.mjs';
import { handleRequest } from '../src/handler.js';
import { detectImageType, FILE_LIMITS } from '../src/files.js';
import { signFile, verifyFile } from '../src/sign.js';

const ORIGIN = 'https://report.gdbop.bg';
const egn = (() => {
  const base = '900512123';
  const w = [2, 4, 8, 5, 10, 9, 7, 3, 6];
  return base + ((w.reduce((a, wi, i) => a + wi * Number(base[i]), 0) % 11) % 10);
})();

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82]);
const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1]);
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50]);
const GIF = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0, 0, 0, 0, 0, 0]);
const EXE = new Uint8Array([0x4d, 0x5a, 0x90, 0, 3, 0, 0, 0, 4, 0, 0, 0]);

const report = (over = {}) => ({
  crimeType: 'smuggling',
  alreadyReported: 'no',
  fullName: 'Иван Петров Георгиев',
  egn,
  phone: '0888123456',
  email: 'ivan@example.com',
  content: 'Получих SMS с линк към фалшив сайт на банка и въведох данните си там.',
  consent: true,
  notEmergency: true,
  truthDeclaration: true,
  captchaToken: 'tok',
  ...over,
});

const multipart = (rep, files = []) => {
  const fd = new FormData();
  fd.append('report', JSON.stringify(rep));
  for (const f of files) fd.append('files', new Blob([f]), 'whatever.png');
  return new Request('https://report.gdbop.bg/api/report', {
    method: 'POST',
    headers: { Origin: ORIGIN, 'CF-Connecting-IP': '203.0.113.9' },
    body: fd,
  });
};

const makeR2 = () => {
  const m = new Map();
  return {
    m,
    put: async (k, body, opts) => { m.set(k, { body, opts }); },
    get: async (k) => (m.has(k) ? { body: m.get(k).body } : null),
    head: async (k) => (m.has(k) ? {} : null),
    delete: async (k) => { m.delete(k); },
  };
};

const setup = ({ github = 204, uploads = makeR2(), noBinding = false } = {}) => {
  const sent = [];
  const calls = [];
  const env = {
    ALLOWED_ORIGINS: ORIGIN,
    PUBLIC_BASE_URL: ORIGIN,
    REPORT_FROM: 'reports@gdbop.bg',
    REPORT_TO: 'inbox@example.org',
    TURNSTILE_SECRET: 's',
    FILE_LINK_SECRET: 'link-secret',
    GITHUB_REPO: 'owner/repo',
    GITHUB_DISPATCH_TOKEN: 'ghp_test',
    SEND_EMAIL: { send: async (msg) => { sent.push(msg); } },
    ...(noBinding ? {} : { UPLOADS: uploads }),
  };
  const deps = {
    EmailMessage: class { constructor(from, to, raw) { Object.assign(this, { from, to, raw }); } },
    fetchFn: async (url, init) => {
      calls.push({ url: String(url), init });
      if (String(url).includes('github.com')) return new Response(null, { status: github });
      return new Response(JSON.stringify({ success: true, hostname: 'report.gdbop.bg' }));
    },
    now: () => new Date('2026-10-25T12:00:00Z'),
  };
  return { env, deps, sent, calls, uploads };
};

const emailText = (raw) => mailPart(raw);
const linksIn = (text) => [...text.matchAll(/https:\/\/report\.gdbop\.bg\/api\/file\/\S+/g)].map((m) => m[0]);

test('detectImageType uses the bytes, not the name', () => {
  assert.equal(detectImageType(PNG), 'png');
  assert.equal(detectImageType(JPG), 'jpg');
  assert.equal(detectImageType(WEBP), 'webp');
  for (const bad of [GIF, EXE, new Uint8Array(3), new TextEncoder().encode('<svg xmlns=...></svg>')]) assert.equal(detectImageType(bad), '');
});

test('sign / verify round trip rejects tampering', async () => {
  const sig = await signFile('k', 'MVR-GDBOP-20261025-ABCDE', 'a.png', 123);
  assert.equal(await verifyFile('k', 'MVR-GDBOP-20261025-ABCDE', 'a.png', 123, sig), true);
  assert.equal(await verifyFile('k', 'MVR-GDBOP-20261025-ABCDE', 'a.png', 124, sig), false);
  assert.equal(await verifyFile('k', 'MVR-GDBOP-20261025-ABCDE', 'b.png', 123, sig), false);
  assert.equal(await verifyFile('other', 'MVR-GDBOP-20261025-ABCDE', 'a.png', 123, sig), false);
  assert.equal(await verifyFile('k', 'MVR-GDBOP-20261025-ABCDE', 'a.png', 123, '%%%'), false);
});

test('report with images: stored in quarantine, scan dispatched, email has signed links but no attachment', async () => {
  const { env, deps, sent, calls, uploads } = setup();
  const res = await handleRequest(multipart(report(), [PNG, JPG, WEBP]), env, deps);
  assert.equal(res.status, 200);
  const { id } = await res.json();

  const keys = [...uploads.m.keys()];
  assert.equal(keys.length, 3);
  for (const k of keys) assert.match(k, new RegExp(`^quarantine/${id}/[0-9a-f-]{36}\\.(png|jpg|webp)$`));
  assert.deepEqual(keys.map((k) => uploads.m.get(k).opts.httpMetadata.contentType).sort(), ['image/jpeg', 'image/png', 'image/webp']);

  const gh = calls.find((c) => c.url.includes('api.github.com'));
  assert.equal(gh.url, 'https://api.github.com/repos/owner/repo/actions/workflows/scan-uploads.yml/dispatches');
  assert.equal(gh.init.headers.Authorization, 'Bearer ghp_test');
  assert.deepEqual(JSON.parse(gh.init.body), { ref: 'main' });

  const raw = sent[0].raw;
  // text + HTML alternatives only: nothing attached
  assert.doesNotMatch(raw, /Content-Disposition|multipart\/mixed|Content-Type: image\//i);
  const text = emailText(raw);
  const links = linksIn(text);
  assert.equal(links.length, 3);
  const hrefs = [...mailPart(raw, 'text/html').matchAll(/<a href="([^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, '&'));
  assert.deepEqual(hrefs, links);
  assert.match(text, /Файлове: 3/);
  assert.doesNotMatch(text, /whatever/); // client filenames are never used
});

test('report without images behaves as before and does not touch R2 or GitHub', async () => {
  const { env, deps, sent, calls, uploads } = setup();
  const res = await handleRequest(multipart(report(), []), env, deps);
  assert.equal(res.status, 200);
  assert.equal(uploads.m.size, 0);
  assert.equal(calls.some((c) => c.url.includes('github.com')), false);
  assert.match(emailText(sent[0].raw), /== ПРИКАЧЕНИ ИЗОБРАЖЕНИЯ ==\nНяма\./);
});

test('invalid files are rejected before the captcha is spent', async () => {
  const cases = [
    [[GIF], 'bad_type'],
    [[EXE], 'bad_type'],
    [[new Uint8Array(0)], 'bad_type'],
    [[PNG, PNG, PNG, PNG, PNG, PNG], 'too_many'],
    [[new Uint8Array(FILE_LIMITS.maxBytes + 1).fill(0).map((_, i) => (i < PNG.length ? PNG[i] : 0))], 'too_large'],
  ];
  for (const [files, code] of cases) {
    const { env, deps, sent, calls, uploads } = setup();
    const res = await handleRequest(multipart(report(), files), env, deps);
    assert.equal(res.status, 422, code);
    assert.equal((await res.json()).fields.files, code);
    assert.equal(calls.length + sent.length + uploads.m.size, 0, code);
  }
});

test('"trafficking" line: images need the declaration, then pass with a warning for the recipient', async () => {
  // no declaration -> refused before the captcha is spent, nothing stored
  let s = setup();
  let res = await handleRequest(multipart(report({ crimeType: 'trafficking' }), [PNG]), s.env, s.deps);
  assert.equal(res.status, 422);
  assert.equal((await res.json()).fields.childrenAck, 'required');
  assert.equal(s.calls.length + s.sent.length + s.uploads.m.size, 0);

  // anything but literal true is not a declaration
  for (const childrenAck of ['true', 1, 'yes', false, null]) {
    res = await handleRequest(multipart(report({ crimeType: 'trafficking', childrenAck }), [PNG]), s.env, s.deps);
    assert.equal(res.status, 422, String(childrenAck));
    assert.equal((await res.json()).fields.childrenAck, 'required');
  }

  // with the declaration -> stored in quarantine, email carries the warning
  res = await handleRequest(multipart(report({ crimeType: 'trafficking', childrenAck: true }), [PNG, JPG]), s.env, s.deps);
  assert.equal(res.status, 200);
  assert.equal(s.uploads.m.size, 2);
  const text = emailText(s.sent[0].raw);
  assert.match(text, /ЛИНИЯ "ТРАФИК НА ХОРА"/);
  assert.match(text, /изолирана среда/);
  assert.equal(linksIn(text).length, 2);

  // text-only report in that category needs no declaration
  s = setup();
  res = await handleRequest(multipart(report({ crimeType: 'trafficking' }), []), s.env, s.deps);
  assert.equal(res.status, 200);
  assert.doesNotMatch(emailText(s.sent[0].raw), /ТРАФИК НА ХОРА"/);

  // other categories never get the warning
  s = setup();
  await handleRequest(multipart(report(), [PNG]), s.env, s.deps);
  assert.doesNotMatch(emailText(s.sent[0].raw), /ТРАФИК НА ХОРА"/);
});

test('images are refused when storage is not configured', async () => {
  const s = setup({ noBinding: true });
  const res = await handleRequest(multipart(report(), [PNG]), s.env, s.deps);
  assert.equal(res.status, 422);
  assert.equal((await res.json()).fields.files, 'unavailable');
});

test('text errors and file errors are reported together', async () => {
  const { env, deps } = setup();
  const res = await handleRequest(multipart(report({ egn: '1' }), [GIF]), env, deps);
  const { fields } = await res.json();
  assert.equal(fields.egn, 'invalid');
  assert.equal(fields.files, 'bad_type');
});

test('oversized multipart body is cut off with 413', async () => {
  const { env, deps, uploads } = setup();
  const huge = new Uint8Array(FILE_LIMITS.maxBodyBytes + 1024);
  // no Content-Length: the streaming cap has to stop it
  const probe = new Response((() => { const fd = new FormData(); fd.append('report', JSON.stringify(report())); fd.append('files', new Blob([huge])); return fd; })());
  const type = probe.headers.get('content-type');
  const body = new Uint8Array(await probe.arrayBuffer());
  const res = await handleRequest(new Request('https://x/api/report', { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': type }, body }), env, deps);
  assert.equal(res.status, 413);
  assert.equal(uploads.m.size, 0);
  // and with a truthful Content-Length it is refused without reading
  const declared = new Request('https://x/api/report', { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': type, 'Content-Length': String(body.length) }, body });
  assert.equal((await handleRequest(declared, env, deps)).status, 413);
});

test('multipart with a non-JSON report part or string "files" is a bad request', async () => {
  const { env, deps } = setup();
  const fd = new FormData();
  fd.append('report', '{nope');
  let res = await handleRequest(new Request('https://x/api/report', { method: 'POST', headers: { Origin: ORIGIN }, body: fd }), env, deps);
  assert.equal(res.status, 400);
  const fd2 = new FormData();
  fd2.append('report', JSON.stringify(report()));
  fd2.append('files', 'not a file');
  res = await handleRequest(new Request('https://x/api/report', { method: 'POST', headers: { Origin: ORIGIN }, body: fd2 }), env, deps);
  assert.equal(res.status, 400);
});

test('a failed GitHub dispatch does not fail the report', async () => {
  const { env, deps, sent } = setup({ github: 500 });
  const res = await handleRequest(multipart(report(), [PNG]), env, deps);
  assert.equal(res.status, 200);
  assert.equal(sent.length, 1);
});

test('storage failure: 502, partial uploads removed, nothing emailed', async () => {
  const uploads = makeR2();
  let n = 0;
  const put = uploads.put;
  uploads.put = async (...a) => { if (++n === 2) throw new Error('boom'); return put(...a); };
  const { env, deps, sent } = setup({ uploads });
  const res = await handleRequest(multipart(report(), [PNG, JPG]), env, deps);
  assert.equal(res.status, 502);
  assert.equal(uploads.m.size, 0);
  assert.equal(sent.length, 0);
});

test('download links: pending → clean → served; rejected; tampering; expiry', async () => {
  const { env, deps, sent, uploads } = setup();
  await handleRequest(multipart(report(), [PNG]), env, deps);
  const [link] = linksIn(emailText(sent[0].raw));
  const get = (u, method = 'GET', now) => handleRequest(new Request(u, { method }), env, now ? { ...deps, now } : deps);

  // still in quarantine
  let res = await get(link);
  assert.equal(res.status, 202);
  assert.equal((await res.json()).error, 'pending');

  // Action released it
  const u = new URL(link);
  const [, , , id, name] = u.pathname.split('/');
  uploads.m.set(`clean/${id}/${name}`, { body: new Uint8Array([1, 2, 3]) });
  uploads.m.delete(`quarantine/${id}/${name}`);
  res = await get(link);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('Content-Type'), 'image/png');
  assert.equal(res.headers.get('Content-Disposition'), `attachment; filename="${name}"`);
  assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.match(res.headers.get('Content-Security-Policy'), /sandbox/);
  assert.equal(res.headers.get('Cache-Control'), 'private, no-store');
  assert.deepEqual([...new Uint8Array(await res.arrayBuffer())], [1, 2, 3]);
  assert.equal((await get(link, 'HEAD')).status, 200);
  assert.equal((await get(link, 'POST')).status, 405);

  // tampering
  const bad = new URL(link);
  bad.searchParams.set('sig', `${bad.searchParams.get('sig').slice(0, -2)}AA`);
  assert.equal((await get(bad.toString())).status, 403);
  const later = new URL(link);
  later.searchParams.set('exp', String(Number(later.searchParams.get('exp')) + 1000));
  assert.equal((await get(later.toString())).status, 403);
  const other = new URL(link);
  other.pathname = other.pathname.replace(/[0-9a-f]{8}-/, '00000000-');
  assert.equal((await get(other.toString())).status, 403);
  assert.equal((await get(`${link.split('?')[0]}`)).status, 403); // no signature at all
  assert.equal((await get('https://report.gdbop.bg/api/file/..%2f..%2fx/y?exp=1&sig=a')).status, 404);

  // expired
  res = await get(link, 'GET', () => new Date('2026-11-26T12:00:00Z'));
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error, 'expired');

  // rejected by the scan
  uploads.m.delete(`clean/${id}/${name}`);
  uploads.m.set(`rejected/${id}/${name}`, { body: 'infected' });
  res = await get(link);
  assert.equal(res.status, 410);

  // gone altogether
  uploads.m.delete(`rejected/${id}/${name}`);
  assert.equal((await get(link)).status, 404);
});

test('links last 31.4 days, and the email says so', async () => {
  const s = setup();
  const send = await handleRequest(multipart(report(), [PNG]), s.env, s.deps);
  assert.equal(send.status, 200);
  const raw = s.sent[0].raw;
  assert.match(emailText(raw), /Връзките важат 31,4 дни\./);
  assert.match(mailPart(raw, 'text/html'), /Връзките важат 31,4 дни\./);
  assert.doesNotMatch(mailPart(raw, 'text/html'), /вход с код/);
  const [link] = linksIn(emailText(raw));
  const exp = Number(new URL(link).searchParams.get('exp'));
  assert.equal(exp, Math.floor(new Date('2026-10-25T12:00:00Z').getTime() / 1000) + 2712960);

  const key = [...s.uploads.m.keys()][0];
  s.uploads.m.set(key.replace('quarantine/', 'clean/'), { body: PNG });
  const at = (iso) => handleRequest(new Request(link), s.env, { ...s.deps, now: () => new Date(iso) });
  const open = await at('2026-11-25T21:00:00Z'); // 31 days and 9 hours later
  assert.equal(open.status, 200);
  assert.equal(open.headers.get('X-Robots-Tag'), 'noindex, nofollow');
  assert.equal((await at('2026-11-25T22:00:00Z')).status, 403); // 31 days and 10 hours later
});
