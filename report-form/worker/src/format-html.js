// The HTML part of the report email: the same content as the plain-text part
// (format.js), as one table per section. Built for mail clients: tables and
// inline styles only, no images, no external resources, no scripts. Every value
// is HTML-escaped; the reporter's links stay defanged, and the only <a> elements
// are the signed links to the scanned images, built by the Worker itself.
import { CRIME_TYPES, CHANNELS, CURRENCIES, EVIDENCE, IMAGE_DECLARATION_TYPES } from './schema.js';
import { scanText, defangUrl } from './validate.js';
import { KIND_LABELS } from './intel.js';
import { LINK_TTL_TEXT } from './sign.js';
import { label, FLAG_TEXT, showIndicator, REPORTER_LABELS, otherReports, sampleIds } from './format.js';

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const FONT = "'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const C = { ink: '#0f172a', muted: '#64748b', line: '#e2e8f0', soft: '#f8fafc', blue: '#1d4ed8', amber: '#92400e', red: '#b91c1c' };

const sofiaTime = (d) => {
  try {
    return new Intl.DateTimeFormat('bg-BG', {
      timeZone: 'Europe/Sofia', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).format(d);
  } catch {
    return d.toISOString();
  }
};

const heading = (title) =>
  `<tr><td style="padding:18px 24px 6px;font:700 12px ${FONT};letter-spacing:.08em;text-transform:uppercase;color:${C.blue}">${esc(title)}</td></tr>`;

// rows: [[label, valueHtml]] — labels are server text and escaped here; values must already be HTML.
const table = (rows) =>
  `<tr><td style="padding:0 24px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;border:1px solid ${C.line}">${rows
    .map(
      ([k, v], i) =>
        `<tr><td style="width:34%;padding:8px 12px;background:${C.soft};font:600 14px ${FONT};color:${C.ink};vertical-align:top;${i ? `border-top:1px solid ${C.line};` : ''}">${esc(k)}</td>` +
        `<td style="padding:8px 12px;font:14px ${FONT};color:${C.ink};vertical-align:top;word-break:break-word;${i ? `border-top:1px solid ${C.line};` : ''}">${v}</td></tr>`,
    )
    .join('')}</table></td></tr>`;

const note = (html, color = C.muted) =>
  `<tr><td style="padding:6px 24px 0;font:13px ${FONT};color:${color}">${html}</td></tr>`;

const dash = (s) => (s ? esc(s) : `<span style="color:${C.muted}">—</span>`);

export const buildReportHtml = (v, { id, receivedAt, country, files = [], intel = null }) => {
  const scan = scanText(v.content);
  const suspect = v.suspect ? scanText(v.suspect).defanged : '';
  const loss = v.lossAmount ? `${v.lossAmount.replace(',', '.')} ${label(CURRENCIES, v.lossCurrency)}` : '';
  const out = [];

  out.push(
    `<tr><td style="padding:22px 24px 4px;font:13px ${FONT};color:${C.muted}">Нов сигнал от формата на report.gdbop.bg</td></tr>`,
    `<tr><td style="padding:0 24px;font:700 22px ${FONT};color:${C.ink}">${esc(label(CRIME_TYPES, v.crimeType))}</td></tr>`,
    `<tr><td style="padding:6px 24px 0;font:14px ${FONT};color:${C.ink}">Референтен номер: <b style="font-family:Consolas,Menlo,monospace">${esc(id)}</b></td></tr>`,
    note(`Получен: ${esc(sofiaTime(receivedAt))} (София)${country ? ` · държава на подателя: ${esc(country)}` : ''}<br>Номерът е автоматичен, от системата; не е входящ номер от деловодството.`),
  );

  out.push(heading('Вид и обстоятелства'), table([
    ['Линия на работа', esc(label(CRIME_TYPES, v.crimeType))],
    ['Канал на контакт', dash(label(CHANNELS, v.channel))],
    ['Дата на събитието', dash(v.incidentDate)],
    ['Претърпени вреди', dash(loss)],
    ['Данни за извършителя', dash(suspect)],
    ['Налични доказателства', dash((v.evidence || []).map((e) => label(EVIDENCE, e)).join('; '))],
  ]));

  out.push(heading('Подаден сигнал в МВР'), table(
    v.alreadyReported === 'yes'
      ? [['Подаден ли е сигнал', '<b>Да</b>'], ['Звено / номер на сигнала', esc(v.reportedTo)]]
      : [['Подаден ли е сигнал', 'Не']],
  ));

  out.push(heading('Подател'), table([
    ['Три имена', `<b>${esc(v.fullName)}</b>`],
    ...(v.egn ? [['ЕГН', esc(v.egn)]] : []),
    ...(v.dob ? [['Дата на раждане', esc(v.dob)]] : []),
    ['Телефон', esc(v.phone)],
    ['Имейл', esc(v.email)],
  ]));

  out.push(heading('Потвърждения на подателя'), table([
    ['Случаят не е спешен', 'потвърдено (преди попълване на формата)'],
    ['Данните са верни и пълни; отговорността по закон за неверни данни е известна', 'да'],
    ['Съгласие за обработка на личните данни за разглеждане на сигнала', 'да'],
  ]));

  out.push(
    heading('Съдържание на сигнала'),
    note('Текст, въведен от подателя — непроверен. Връзките в него са обезвредени.'),
    `<tr><td style="padding:8px 24px 0"><div style="white-space:pre-wrap;word-break:break-word;padding:12px 14px;background:${C.soft};border:1px solid ${C.line};border-left:4px solid #94a3b8;font:14px/1.5 ${FONT};color:${C.ink}">${esc(scan.defanged)}</div></td></tr>`,
  );

  out.push(heading('Автоматичен анализ на връзките'));
  if (!scan.urls.length) {
    out.push(note('Не са открити връзки.', C.ink));
  } else {
    out.push(
      note('Всички връзки са обезвредени ([.] вместо . и hxxp вместо http) — не ги отваряйте директно.'),
      `<tr><td style="padding:6px 0 0"></td></tr>`,
      table(scan.urls.map((u, i) => {
        const flags = u.flags.map((f) => FLAG_TEXT[f] ?? f);
        return [`${i + 1}.`, `<span style="font-family:Consolas,Menlo,monospace">${esc(defangUrl(u.url))}</span>${flags.length ? `<br><span style="color:${C.amber}">⚠ ${esc(flags.join('; '))}</span>` : ''}`];
      })),
    );
  }

  if (intel) {
    out.push(heading('Връзки с други сигнали'));
    if (intel.error) {
      out.push(note('Проверката не беше достъпна в момента.', C.amber));
    } else {
      if (!intel.indicators.length) {
        out.push(note('В сигнала не са открити идентификатори (сайт, профил, имейл, телефон, IBAN, крипто адрес, потребителско име).', C.ink));
      } else {
        out.push(table(intel.indicators.map((ind) => [
          KIND_LABELS[ind.kind],
          `<span style="font-family:Consolas,Menlo,monospace">${esc(showIndicator(ind))}</span><br>${
            ind.total
              ? `<b style="color:${C.red}">${esc(otherReports(ind.total))}</b> (последен ${esc(ind.reports[0].at.slice(0, 10))}): ${esc(sampleIds(ind))}`
              : `<span style="color:${C.muted}">не е подаван досега</span>`
          }`,
        ])));
      }
      const matches = Object.entries(intel.reporter).filter(([, m]) => m.total);
      out.push(`<tr><td style="padding:8px 0 0"></td></tr>`);
      out.push(matches.length
        ? table(matches.map(([kind, m]) => [`Подател, ${REPORTER_LABELS[kind]}`, `<b style="color:${C.red}">${esc(otherReports(m.total))}</b>: ${esc(sampleIds(m))}`]))
        : note('Подател: няма други сигнали със същите имена, телефон или имейл.', C.ink));
    }
  }

  out.push(heading('Прикачени изображения'));
  if (!files.length) {
    out.push(note('Няма.', C.ink));
  } else {
    out.push(
      note(`Не са прикачени към писмото. Всяко се отваря от връзката, след като е проверено с антивирус и прекодирано (обикновено до няколко минути). Връзките важат ${LINK_TTL_TEXT}. Всеки, който има връзката, може да свали файла — не ги препращайте.`),
      `<tr><td style="padding:6px 0 0"></td></tr>`,
      table(files.map((f, i) => [
        `Изображение ${i + 1}`,
        `<a href="${esc(f.url)}" style="color:${C.blue};font-weight:600">Отвори</a> <span style="color:${C.muted}">· ${esc(f.mime)}, ${esc((f.size / 1024).toFixed(0))} KB</span>`,
      ])),
    );
    if (IMAGE_DECLARATION_TYPES.includes(v.crimeType)) {
      out.push(`<tr><td style="padding:12px 24px 0"><div style="padding:12px 14px;background:#fef2f2;border:1px solid #fecaca;font:14px ${FONT};color:${C.red}"><b>Линия „Трафик на хора“.</b> Подателят е декларирал, че изображенията не съдържат голота или сексуално съдържание с непълнолетни. Това не е проверено. Отваряйте ги само в изолирана среда от упълномощено лице. При съмнение за нелегално съдържание не ги изтегляйте и не ги препращайте, а действайте по вътрешната процедура.</div></td></tr>`);
    }
  }

  out.push(`<tr><td style="padding:12px 0 0"></td></tr>`);
  out.push(`<tr><td style="padding:22px 24px 22px;font:12px ${FONT};color:${C.muted};border-top:1px solid ${C.line}">Изпратено автоматично от формата на report.gdbop.bg. Съдържанието е непроверено и подадено от трето лице.</td></tr>`);

  return `<!doctype html><html lang="bg"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Сигнал ${esc(id)}</title></head>` +
    `<body style="margin:0;padding:0;background:#f1f5f9"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9"><tr><td align="center" style="padding:20px 10px">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:760px;background:#ffffff;border:1px solid ${C.line};border-radius:10px">${out.join('')}</table>` +
    `</td></tr></table></body></html>`;
};
