// Tracking plan CSV checker: reads a plan with the same parser as the Tracklint panel (lib/, copied from the extension
// by build_tools.py) and shows what Tracklint understood and what it could not read. Everything runs in the browser:
// the file is never uploaded.
import {parsePlan, parseCsv} from './lib/plan.js';
import {HEADERS, norm} from './lib/plan_headers.js';
import {setLang, describePlanError} from './lib/i18n.js';
import {TEMPLATES, templateCsv} from './lib/templates.js';

const L = document.documentElement.lang === 'es' ? 'es' : 'en';
setLang(L);

const UI = {
  en: {
    empty: 'Paste a plan, open a CSV file or load a template to see the result here.',
    ok: (n) => `Rows read: ${n}. No parse errors reported. Review the interpreted fields below.`,
    some: (n, e) => `Rows read: ${n}. Problems reported: ${e}. Review the details before using this plan.`,
    limits: 'Unrecognized columns are ignored. A recognized column cannot appear twice, not even through an alias (rules and reglas, for example): the plan is then not checked. This check does not verify that your plan contains every requirement you intended.',
    tooBig: 'This file exceeds Tracklint’s 1 MiB import limit.',
    readError: 'The file could not be read. Select it again.',
    ignored: (cols) => `Not recognized, so ignored: ${cols}.`,
    repeated: (field, cols) => `Several columns map to “${field}”: ${cols}. Keep only one: the plan was not checked.`,
    column: (n, name) => `column ${n} (“${name}”)`,
    blankColumn: (n) => `column ${n} (empty header)`,
    headerNotice: (n, w) => `Rows read: ${n}. Header warnings: ${w}. Review them before using this plan.`,
    none: 'No row could be read.',
    problems: 'Problems',
    rows: 'What Tracklint understood',
    head: ['Platform', 'Event', 'ID', 'Required parameters', 'Rules', 'How many times', 'Consent', 'Page', 'Note'],
    counts: {once: 'exactly once', at_least_once: 'at least once', any: 'optional', never: 'never'},
    consentMode: (m) => `Consent mode declared: ${m}.`,
    adsPurchase: (a) => `Google Ads purchase actions declared in this plan for comparison with GA4: ${a}.`,
    uetPurchase: (a) => `Microsoft Ads purchase events declared in this plan for comparison with GA4: ${a}.`,
    download: 'Download this template (CSV)',
  },
  es: {
    empty: 'Pega un plan, abre un archivo CSV o carga una plantilla para ver aquí el resultado.',
    ok: (n) => `Filas leídas: ${n}. El parser no ha comunicado errores. Revisa abajo los campos interpretados.`,
    some: (n, e) => `Filas leídas: ${n}. Problemas detectados: ${e}. Revisa los detalles antes de usar este plan.`,
    limits: 'Las columnas no reconocidas se ignoran. Una columna reconocida no puede repetirse, tampoco mediante un alias (rules y reglas, por ejemplo): en ese caso el plan no se comprueba. Esta comprobación no verifica que el plan contenga todos los requisitos que querías incluir.',
    tooBig: 'Este archivo supera el límite de importación de Tracklint de 1 MiB.',
    readError: 'No se pudo leer el archivo. Vuelve a seleccionarlo.',
    ignored: (cols) => `No reconocidas, así que se ignoran: ${cols}.`,
    repeated: (field, cols) => `Varias columnas corresponden a «${field}»: ${cols}. Deja solo una: el plan no se comprobó.`,
    column: (n, name) => `columna ${n} («${name}»)`,
    blankColumn: (n) => `columna ${n} (cabecera vacía)`,
    headerNotice: (n, w) => `Filas leídas: ${n}. Avisos de cabecera: ${w}. Revísalos antes de usar este plan.`,
    none: 'No se ha podido leer ninguna fila.',
    problems: 'Problemas',
    rows: 'Lo que ha entendido Tracklint',
    head: ['Plataforma', 'Evento', 'ID', 'Parámetros obligatorios', 'Reglas', 'Cuántas veces', 'Consentimiento', 'Página', 'Nota'],
    counts: {once: 'exactamente una vez', at_least_once: 'al menos una vez', any: 'opcional', never: 'nunca'},
    consentMode: (m) => `Modo de consentimiento declarado: ${m}.`,
    adsPurchase: (a) => `Acciones de compra de Google Ads declaradas en este plan para la comparación con GA4: ${a}.`,
    uetPurchase: (a) => `Eventos de compra de Microsoft Ads declarados en este plan para la comparación con GA4: ${a}.`,
    download: 'Descargar esta plantilla (CSV)',
  },
}[L];

const $ = (id) => document.getElementById(id);
const el = (tag, text, cls) => {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (cls) e.className = cls;
  return e;
};
const input = $('plan');
const out = $('result');
let fileName = '';
let templateKey = '';
let downloadUrl = '';
let readSeq = 0; // a slow file read must not overwrite a newer entry
const MAX_BYTES = 1024 * 1024; // same import limit as the extension panel

// Which header cells the panel ignores and which fields get more than one column. Reads the header row the way
// parsePlan does (same CSV parser, first row that is not blank or a # line) with the panel's own column names.
const FIELD_LABEL = {platform: 0, event: 1, id: 2, required: 3, rules: 4, count: 5, consent: 6, url: 7, note: 8};
function headerWarnings(text) {
  const header = parseCsv(text).rows.find(({cells}) => cells.some((c) => c.trim()) && !(cells[0] || '').trim().startsWith('#'));
  if (!header) {
    return [];
  }
  const ignored = [];
  const byField = {};
  const headerLen = header.cells.reduce(
    (n, c, i) => (c.trim() ? i + 1 : n), 0
  );
  header.cells.forEach((c, i) => {
    if (i >= headerLen) {
      return;
    }
    const key = Object.keys(HEADERS).find((k) => HEADERS[k].includes(norm(c)));
    const where = c.trim()
      ? UI.column(i + 1, c.trim())
      : UI.blankColumn(i + 1);
    if (key) {
      (byField[key] ||= []).push(where);
    } else {
      ignored.push(where);
    }
  });
  const out = [];
  if (ignored.length) {
    out.push(UI.ignored(ignored.join(', ')));
  }
  for (const [key, cols] of Object.entries(byField)) {
    if (cols.length > 1) {
      out.push(UI.repeated(UI.head[FIELD_LABEL[key]], cols.join(', ')));
    }
  }
  return out;
}

function render() {
  if (downloadUrl) {
    URL.revokeObjectURL(downloadUrl);
    downloadUrl = '';
  }
  out.replaceChildren();
  const text = input.value;
  if (!text.trim()) {
    out.append(el('p', UI.empty, 'note'));
    return;
  }
  const {rows, settings, errors} = parsePlan(text, fileName);
  const warnings = headerWarnings(text);
  const summaryText = !rows.length ? UI.none
    : errors.length ? UI.some(rows.length, errors.length)
    : warnings.length ? UI.headerNotice(rows.length, warnings.length)
    : UI.ok(rows.length);
  const summaryState = errors.length || !rows.length ? 'bad'
    : warnings.length ? 'warn' : 'good';

  out.append(el('p', summaryText, `summary ${summaryState}`));
  for (const warning of warnings) {
    out.append(el('p', warning, 'warn'));
  }
  out.append(el('p', UI.limits, 'note'));
  if (settings.consentMode) {
    out.append(el('p', UI.consentMode(settings.consentMode), 'note'));
  }
  if (settings.adsPurchase?.length) {
    out.append(el('p', UI.adsPurchase(settings.adsPurchase.join(', ')), 'note'));
  }
  if (settings.uetPurchase?.length) {
    out.append(el('p', UI.uetPurchase(settings.uetPurchase.join(', ')), 'note'));
  }
  if (errors.length) {
    out.append(el('h2', UI.problems));
    const ul = el('ul', undefined, 'problems');
    for (const e of errors) ul.append(el('li', describePlanError(e)));
    out.append(ul);
  }
  if (rows.length) {
    out.append(el('h2', UI.rows));
    const wrap = el('div', undefined, 'table');
    const table = el('table');
    const tr = el('tr');
    for (const h of UI.head) tr.append(el('th', h));
    table.append(tr);
    for (const r of rows) {
      const row = el('tr');
      const platform = el('td');
      platform.append(el('span', {ga4: 'GA4', meta: 'Meta', tiktok: 'TikTok', google_ads: 'Google Ads', microsoft_ads: 'Microsoft Ads'}[r.platform] || r.platform, `chip ${r.platform}`));
      row.append(platform, el('td', r.event, 'mono nowrap'), el('td', r.id || '—', 'mono'), el('td', r.required.join(', '), 'mono'),
        el('td', r.rules.map((x) => x.text).join('; '), 'mono rules'), el('td', UI.counts[r.count] || r.count),
        el('td', r.consent.join(', '), 'mono'), el('td', r.url ? r.url.text : '', 'mono'), el('td', r.note));
      table.append(row);
    }
    wrap.append(table);
    out.append(wrap);
  }
  if (templateKey && text === templateCsv(templateKey, L)) {
    const a = el('a', UI.download, 'button ghost');
    downloadUrl = URL.createObjectURL(
      new Blob(['\uFEFF', text], {type: 'text/csv;charset=utf-8'})
    );
    a.href = downloadUrl;
    a.download = `tracklint-${templateKey}-${L}.csv`;
    out.append(a);
  }
}

function fileProblem(text) {
  if (downloadUrl) {
    URL.revokeObjectURL(downloadUrl);
    downloadUrl = '';
  }
  out.replaceChildren(el('p', text, 'summary bad'));
}

input.addEventListener('input', () => { readSeq++; fileName = ''; templateKey = ''; render(); });
$('file').addEventListener('change', async (ev) => {
  const f = ev.target.files[0];
  ev.target.value = ''; // selecting the same file again must fire change
  if (!f) return;
  const seq = ++readSeq;
  if (f.size > MAX_BYTES) {
    fileProblem(UI.tooBig);
    return;
  }
  let text;
  try {
    text = await f.text();
  } catch {
    if (seq === readSeq) fileProblem(UI.readError);
    return;
  }
  if (seq !== readSeq) return;
  input.value = text;
  fileName = f.name;
  templateKey = '';
  render();
});
for (const b of document.querySelectorAll('[data-template]')) {
  b.textContent = TEMPLATES[b.dataset.template].name[L];
  b.addEventListener('click', () => {
    readSeq++;
    templateKey = b.dataset.template;
    input.value = templateCsv(templateKey, L);
    fileName = TEMPLATES[templateKey].name[L];
    render();
  });
}
render();
