// Builds the plain-text email for a validated report. Only validated/normalised
// values and server-side labels reach the output; the free-text content is
// defanged so no reported URL or domain becomes clickable.
import { CRIME_TYPES, CHANNELS, CURRENCIES, EVIDENCE, IMAGE_DECLARATION_TYPES } from './schema.js';
import { REPORT_ID_PREFIX } from './files.js';
import { scanText, defangUrl } from './validate.js';
import { KIND_LABELS } from './intel.js';
import { LINK_TTL_TEXT } from './sign.js';

export const label = (list, id) => list.find((x) => x.id === id)?.bg ?? '';

const QUOTE = '│ ';

export const FLAG_TEXT = {
  'credentials-in-url': 'потребител/парола в URL',
  'ip-address-host': 'IP адрес вместо домейн',
  punycode: 'punycode (възможна имитация на домейн)',
  'url-shortener': 'скъсен линк',
  'risky-tld': 'рисков домейн от най-високо ниво',
  'non-standard-port': 'нестандартен порт',
  'executable-or-archive': 'изпълним файл или архив',
  'very-long': 'много дълъг URL',
  'many-subdomains': 'много поддомейни',
  unparseable: 'неразпознаваем URL',
};

export const newReportId = (now = new Date(), random = crypto.getRandomValues(new Uint8Array(5))) => {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O/1/I/L
  const day = now.toISOString().slice(0, 10).replace(/-/g, '');
  const suffix = Array.from(random, (b) => alphabet[b % alphabet.length]).join('');
  return `${REPORT_ID_PREFIX}-${day}-${suffix}`;
};

// Identifiers as shown in the email: anything that a mail client could turn into
// a link is defanged, like the rest of the reporter's text.
export const showIndicator = ({ kind, value }) => {
  if (kind === 'domain') return value.replace(/\./g, '[.]');
  if (kind === 'url') return value.replace(/^([^/?]+)/, (h) => h.replace(/\./g, '[.]'));
  if (kind === 'email') return value.replace(/@(.*)$/, (_, d) => `[@]${d.replace(/\./g, '[.]')}`);
  return value;
};

export const REPORTER_LABELS = { name: 'същите имена', phone: 'същия телефон', email: 'същия имейл' };

export const otherReports = (n) => (n === 1 ? 'още 1 сигнал' : `още ${n} сигнала`);
export const sampleIds = ({ total, reports }) =>
  `${reports.map((r) => r.id).join(', ')}${total > reports.length ? ', ...' : ''}`;

// `intel`: null when the feature is off (no section), { error: true } when the
// lookup failed, otherwise the result of findLinks().
const intelLines = (intel) => {
  if (!intel) return [];
  const lines = ['', '== ВРЪЗКИ С ДРУГИ СИГНАЛИ =='];
  if (intel.error) return [...lines, 'Проверката не беше достъпна в момента.'];
  if (!intel.indicators.length) {
    lines.push('В сигнала не са открити идентификатори (сайт, профил, имейл, телефон, IBAN, крипто адрес, потребителско име).');
  } else {
    lines.push(`Идентификатори в този сигнал: ${intel.indicators.length}`);
    intel.indicators.forEach((ind, i) => {
      const seen = ind.total
        ? `${otherReports(ind.total)} (последен ${ind.reports[0].at.slice(0, 10)}): ${sampleIds(ind)}`
        : 'не е подаван досега';
      lines.push(`${i + 1}. ${KIND_LABELS[ind.kind]}: ${showIndicator(ind)} - ${seen}`);
    });
  }
  const matches = Object.entries(intel.reporter).filter(([, m]) => m.total);
  if (!matches.length) {
    lines.push('Подател: няма други сигнали със същите имена, телефон или имейл.');
  } else {
    for (const [kind, m] of matches) lines.push(`Подател, ${REPORTER_LABELS[kind]}: ${otherReports(m.total)}: ${sampleIds(m)}`);
  }
  return lines;
};

export const buildReportEmail = (v, { id, receivedAt, country, files = [], intel = null }) => {
  const scan = scanText(v.content);
  const suspect = v.suspect ? scanText(v.suspect).defanged : '';
  const loss = v.lossAmount ? `${v.lossAmount.replace(',', '.')} ${label(CURRENCIES, v.lossCurrency)}` : '';

  const lines = [
    `СИГНАЛ ${id}`,
    `Получен: ${receivedAt.toISOString()}${country ? `  (държава на подателя: ${country})` : ''}`,
    '',
    '== ВИД И ОБСТОЯТЕЛСТВА ==',
    `Линия на работа: ${label(CRIME_TYPES, v.crimeType)}`,
    `Канал на контакт: ${label(CHANNELS, v.channel) || '-'}`,
    `Дата на събитието: ${v.incidentDate || '-'}`,
    `Претърпени вреди: ${loss || '-'}`,
    `Данни за извършителя: ${suspect || '-'}`,
    `Налични доказателства: ${(v.evidence || []).map((id) => label(EVIDENCE, id)).join('; ') || '-'}`,
    '',
    '== ПОДАДЕН СИГНАЛ В МВР ==',
    v.alreadyReported === 'yes' ? `ДА - звено / номер на сигнала: ${v.reportedTo}` : 'НЕ',
    '',
    '== ПОДАТЕЛ ==',
    `Три имена: ${v.fullName}`,
    `ЕГН: ${v.egn || '-'}`,
    `Дата на раждане: ${v.dob || '-'}`,
    `Телефон: ${v.phone}`,
    `Имейл: ${v.email}`,
    '',
    '== ПОТВЪРЖДЕНИЯ НА ПОДАТЕЛЯ ==',
    'Случаят не е спешен: потвърдено (преди попълване на формата).',
    'Декларация, че данните са верни и пълни и че отговорността по закон за неверни данни е известна: да.',
    'Съгласие за обработка на личните данни за разглеждане на сигнала: да.',
    '',
    '== СЪДЪРЖАНИЕ НА СИГНАЛА (текст, въведен от подателя) ==',
    // Every line is prefixed, so the reporter's text cannot pass itself off as
    // one of the email's own sections (a fake "== ПОДАТЕЛ ==" block, links, ...).
    ...scan.defanged.split('\n').map((line) => `${QUOTE}${line}`),
    '== КРАЙ НА ТЕКСТА ОТ ПОДАТЕЛЯ ==',
    '',
    '== АВТОМАТИЧЕН АНАЛИЗ НА ВРЪЗКИТЕ ==',
  ];

  if (!scan.urls.length) {
    lines.push('Не са открити връзки.');
  } else {
    lines.push(
      `Открити връзки: ${scan.urls.length}. Всички са "обезвредени" ([.] вместо . и hxxp вместо http) - не ги отваряйте директно.`,
    );
    scan.urls.forEach((u, i) => {
      const flags = u.flags.map((f) => FLAG_TEXT[f] ?? f);
      lines.push(`${i + 1}. ${defangUrl(u.url)}${flags.length ? `  ⚠ ${flags.join('; ')}` : ''}`);
    });
  }

  lines.push(...intelLines(intel));

  lines.push('', '== ПРИКАЧЕНИ ИЗОБРАЖЕНИЯ ==');
  if (!files.length) {
    lines.push('Няма.');
  } else {
    lines.push(
      `Файлове: ${files.length}. Не са прикачени към това писмо. Всеки се отваря от връзката по-долу, и то едва след като е проверен с антивирус и прекодиран (обикновено до няколко минути).`,
      `Връзките важат ${LINK_TTL_TEXT}. Всеки, който има връзката, може да свали файла - не ги препращайте.`,
    );
    files.forEach((f, i) => lines.push(`${i + 1}. ${f.mime}, ${(f.size / 1024).toFixed(0)} KB: ${f.url}`));
    if (IMAGE_DECLARATION_TYPES.includes(v.crimeType)) {
      lines.push(
        '',
        '!! ЛИНИЯ "ТРАФИК НА ХОРА" !!',
        'Подателят е декларирал, че изображенията не съдържат голота или сексуално съдържание с непълнолетни. Това не е проверено.',
        'Отваряйте ги само в изолирана среда от упълномощено лице. При съмнение за нелегално съдържание не ги изтегляйте и не ги препращайте, а действайте по вътрешната процедура.',
      );
    }
  }

  lines.push('', '--', 'Изпратено автоматично от формата на report.gdbop.bg. Съдържанието е непроверено и подадено от трето лице.');

  return {
    // ASCII-only on purpose: no RFC 2047 encoding needed, nothing user-supplied.
    subject: `[gdbop.bg] New report ${id} (${v.crimeType})`,
    text: lines.join('\n'),
  };
};
