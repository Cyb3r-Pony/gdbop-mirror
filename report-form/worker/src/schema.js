// Shared between the Cloudflare Worker (server-side, authoritative) and the
// site's report form (src/report-form.jsx, bundled by esbuild). Pure data,
// no dependencies, no Worker-only APIs.

// Lines of work of ГДБОП (gdbop.bg/areas-of-work.html) that take reports here,
// plus a catch-all. `id` is what travels over the wire; labels never come from
// the client, so the email subject/body can't be influenced by request data.
// Cybercrime is not in this list: the form sends those reporters to
// report.cybercrime.bg (CYBER_LINE below), and the server refuses it.
export const CRIME_TYPES = [
  { id: 'drugs', bg: 'Наркотици', en: 'Drugs' },
  { id: 'cultural', bg: 'Трафик на културни ценности', en: 'Trafficking in cultural valuables' },
  { id: 'trafficking', bg: 'Трафик на хора', en: 'Human trafficking' },
  { id: 'migrants', bg: 'Трафик на мигранти', en: 'Migrant smuggling' },
  { id: 'terrorism', bg: 'Контратероризъм', en: 'Counter-terrorism' },
  { id: 'corruption', bg: 'Корупция', en: 'Corruption' },
  { id: 'laundering', bg: 'Изпиране на пари', en: 'Money laundering' },
  { id: 'tax', bg: 'Престъпления против данъчната и осигурителна система', en: 'Crimes against the tax and social-security system' },
  { id: 'counterfeiting', bg: 'Фалшификации', en: 'Counterfeiting' },
  { id: 'smuggling', bg: 'Контрабанда', en: 'Smuggling' },
  { id: 'other', bg: 'Друго', en: 'Other' },
];

// Shown in the drop-down only (after "Трафик на културни ценности"); choosing it
// shows a card with a link to the cybercrime form instead of this form.
export const CYBER_LINE = {
  id: 'cyber', bg: 'Киберпрестъпност', en: 'Cybercrime', after: 'cultural', url: 'https://report.cybercrime.bg',
};

// Lines where attached images need the explicit declaration (no sexual content
// involving minors) and the recipient gets a warning in the email.
export const IMAGE_DECLARATION_TYPES = ['trafficking'];

export const CHANNELS = [
  { id: 'email', bg: 'Имейл', en: 'Email' },
  { id: 'sms', bg: 'SMS съобщение', en: 'SMS' },
  { id: 'phone', bg: 'Телефонно обаждане', en: 'Phone call' },
  { id: 'messenger', bg: 'Чат приложение', en: 'Chat app' },
  { id: 'social', bg: 'Социална мрежа', en: 'Social network' },
  { id: 'website', bg: 'Уебсайт / платформа', en: 'Website / platform' },
  { id: 'marketplace', bg: 'Онлайн обява / пазар', en: 'Online marketplace' },
  { id: 'other', bg: 'Друго', en: 'Other' },
];

// "What evidence do you have?" (checkboxes). The reporter says what exists;
// images can be attached separately.
export const EVIDENCE = [
  { id: 'emails', bg: 'Копие от имейл кореспонденция', en: 'Copy of email communications' },
  { id: 'messages', bg: 'Текстови съобщения / записи на разговори', en: 'Text messages / call recordings' },
  { id: 'letters', bg: 'Писма или факсове', en: 'Letters or faxes' },
  { id: 'photos', bg: 'Снимки или снимки на екрана', en: 'Photos or screenshots' },
  { id: 'cctv', bg: 'Записи от охранителни камери', en: 'Security camera recordings' },
  { id: 'contracts', bg: 'Договори или други документи', en: 'Contracts or other legal documents' },
  { id: 'financial', bg: 'Банкови извлечения / платежни документи', en: 'Financial transaction statements' },
  { id: 'other', bg: 'Друго', en: 'Other' },
];

export const CURRENCIES = [
  { id: 'EUR', bg: 'EUR (евро)', en: 'EUR (euro)' },
  { id: 'BGN', bg: 'BGN (лева)', en: 'BGN (leva)' },
  { id: 'USD', bg: 'USD', en: 'USD' },
  { id: 'CRYPTO', bg: 'Криптовалута', en: 'Cryptocurrency' },
  { id: 'OTHER', bg: 'Друга', en: 'Other' },
];

export const LIMITS = {
  nameParts: { min: 3, max: 5 },
  namePart: { min: 2, max: 40 },
  nameTotal: 120,
  reportedTo: { min: 3, max: 200 },
  suspect: 300,
  content: { min: 30, max: 5000 },
  email: 254,
  emailLocal: 64,
  maxUrls: 20,
  // Hard cap on the raw request body, enforced before JSON parsing.
  bodyBytes: 16 * 1024,
};

export const ids = (list) => list.map((x) => x.id);
