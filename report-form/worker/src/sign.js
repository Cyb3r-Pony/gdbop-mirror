// HMAC-signed, expiring download links for scanned files. The link is a bearer
// secret: whoever has it can fetch that one file until it expires.
const enc = new TextEncoder();

const b64url = (buf) =>
  btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64url = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

const key = (secret) => crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
const message = (id, name, exp) => enc.encode(`${id}/${name}.${exp}`);

// Keep the R2 lifecycle rule on clean/ longer than this (now 32 days), or a link
// outlives its file. There is no login in front of these links.
export const LINK_TTL_DAYS = 31.4;
export const LINK_TTL_SECONDS = Math.round(LINK_TTL_DAYS * 24 * 3600);
export const LINK_TTL_TEXT = `${String(LINK_TTL_DAYS).replace('.', ',')} дни`;

export const signFile = async (secret, id, name, exp) =>
  b64url(await crypto.subtle.sign('HMAC', await key(secret), message(id, name, exp)));

export const verifyFile = async (secret, id, name, exp, sig) => {
  try {
    return await crypto.subtle.verify('HMAC', await key(secret), fromB64url(sig), message(id, name, exp));
  } catch {
    return false;
  }
};
