// Decodes one part (text/plain by default, or text/html) of a message built by buildMime.
export const mailPart = (raw, type = 'text/plain') => {
  const m = raw.match(new RegExp(`Content-Type: ${type.replace('/', '\\/')}; charset=UTF-8\\r\\nContent-Transfer-Encoding: base64\\r\\n\\r\\n([A-Za-z0-9+/=\\r\\n]+?)\\r\\n(?:--|$)`));
  if (!m) throw new Error(`no ${type} part`);
  return Buffer.from(m[1].replace(/\r\n/g, ''), 'base64').toString('utf8');
};
