// Minimal RFC 5322 / MIME builder: UTF-8 plain text, optionally with an HTML
// alternative (multipart/alternative; clients that cannot show HTML show the text).
// Every header value comes from Worker configuration or server-generated
// data; nothing from the request reaches a header, which rules out header
// injection by construction. The assertion below is a second line of defence.
const assertHeaderSafe = (name, value) => {
  if (/[\r\n\u0000]/.test(value) || /[^\x20-\x7E]/.test(value)) {
    throw new Error(`unsafe header value for ${name}`);
  }
  return value;
};

const toBase64 = (text) => {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin).replace(/.{1,76}/g, '$&\r\n').trimEnd();
};

export const buildMime = ({ from, fromName, to, subject, text, html, messageId, date = new Date() }) => {
  const headers = [
    ['From', `"${assertHeaderSafe('From name', fromName).replace(/["\\]/g, '')}" <${assertHeaderSafe('From', from)}>`],
    ['To', assertHeaderSafe('To', to)],
    ['Subject', assertHeaderSafe('Subject', subject)],
    ['Date', date.toUTCString().replace('GMT', '+0000')],
    ['Message-ID', `<${assertHeaderSafe('Message-ID', messageId)}@${from.split('@')[1]}>`],
    ['MIME-Version', '1.0'],
    ['X-Auto-Response-Suppress', 'All'],
  ];
  const head = (list) => list.map(([k, v]) => `${k}: ${v}`).join('\r\n');
  if (!html) {
    return `${head([...headers, ['Content-Type', 'text/plain; charset=UTF-8'], ['Content-Transfer-Encoding', 'base64']])}\r\n\r\n${toBase64(text)}\r\n`;
  }
  // "=_" never occurs in base64, so the boundary cannot collide with a part's body.
  const boundary = `=_report_${assertHeaderSafe('Message-ID', messageId).replace(/[^A-Za-z0-9]/g, '')}`;
  const part = (type, body) => `--${boundary}\r\nContent-Type: ${type}; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${toBase64(body)}\r\n`;
  return `${head([...headers, ['Content-Type', `multipart/alternative; boundary="${boundary}"`]])}\r\n\r\n` +
    `${part('text/plain', text)}${part('text/html', html)}--${boundary}--\r\n`;
};
