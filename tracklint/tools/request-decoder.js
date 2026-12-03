// GA4 and Meta Pixel request decoder: decodes one request with the same parser as the Tracklint panel (lib/, copied
// from the extension by build_tools.py). Everything runs in the browser: nothing is uploaded.
import {parseEntry} from './lib/parse.js';

const L = document.documentElement.lang === 'es' ? 'es' : 'en';

const UI = {
  en: {
    empty: 'Paste a request URL (and its payload, if it was a POST) or load an example to see it decoded here.',
    notTracking: 'This is not a GA4 request to a /g/collect path or a Meta Pixel request to facebook.com/tr.',
    badUrl: 'This is not a valid URL. Copy the full request URL from the Network tab (right click > Copy > Copy URL).',
    noGa4: 'No GA4 event found: the parser needs v=2, a G- measurement ID (tid) and an event name (en).',
    noMeta: 'No Meta Pixel event found: the request needs an event name (ev) and a Pixel ID (id).',
    tooBig: 'This request is larger than Tracklint decodes (it would also stop a recording in the panel).',
    tooLong: 'The text is too long to be one request.',
    found: (n) => (n === 1 ? 'Decoded 1 event from this request.' : `Decoded ${n} events from this request.`),
    batch: (i, n) => `Event ${i} of ${n} in this batch`,
    param: 'Parameter', value: 'Value',
    items: 'Items', user: 'User properties', userData: 'Advanced matching fields (ud[...])',
    userDataNote: 'These fields may contain personal data or identifiers, including hashed values. Review them before sharing a screenshot.',
    consent: 'Consent (from gcs/gcd)', raw: 'Decoded parameters',
    rawNote: 'The URL and payload are merged for this event. If a parameter name repeats, only its last value is shown.',
    states: {granted: 'granted', denied: 'denied', not_set: 'not set'},
    page: 'Page',
    note: 'The request is decoded in your browser and is not sent anywhere. It shows what this request contains, not '
      + 'whether GA4 or Meta received, processed or counted it.',
  },
  es: {
    empty: 'Pega la URL de una petición (y su contenido, si era un POST) o carga un ejemplo para verla decodificada aquí.',
    notTracking: 'No es una petición de GA4 a una ruta /g/collect ni del píxel de Meta a facebook.com/tr.',
    badUrl: 'No es una URL válida. Copia la URL completa de la petición en la pestaña Network (clic derecho > Copy > Copy URL).',
    noGa4: 'No hay ningún evento de GA4: el analizador necesita v=2, un ID de medición G- (tid) y un nombre de evento (en).',
    noMeta: 'No hay ningún evento del píxel de Meta: la petición necesita un nombre de evento (ev) y un ID de píxel (id).',
    tooBig: 'Esta petición es más grande de lo que decodifica Tracklint (también detendría una grabación en el panel).',
    tooLong: 'El texto es demasiado largo para ser una sola petición.',
    found: (n) => (n === 1 ? 'Se ha decodificado 1 evento de esta petición.' : `Se han decodificado ${n} eventos de esta petición.`),
    batch: (i, n) => `Evento ${i} de ${n} de este lote`,
    param: 'Parámetro', value: 'Valor',
    items: 'Artículos', user: 'Propiedades de usuario', userData: 'Campos de coincidencia avanzada (ud[...])',
    userDataNote: 'Estos campos pueden contener datos personales o identificadores, incluidos valores convertidos en hash. Revísalos antes de compartir una captura.',
    consent: 'Consentimiento (de gcs/gcd)', raw: 'Parámetros decodificados',
    rawNote: 'La URL y el contenido se combinan para este evento. Si se repite un nombre de parámetro, solo se muestra su último valor.',
    states: {granted: 'concedido', denied: 'denegado', not_set: 'sin definir'},
    page: 'Página',
    note: 'La petición se decodifica en tu navegador y no se envía a ningún sitio. Muestra lo que contiene esta petición, '
      + 'no si GA4 o Meta la recibieron, procesaron o contabilizaron.',
  },
}[L];

// Fictional values only (reserved .example domain, made-up IDs), like the demo shop.
const EXAMPLES = {
  ga4: {
    url: 'https://region1.google-analytics.com/g/collect?v=2&tid=G-DEMO000000&cid=111111111.1700000000&sid=1700000000'
      + '&gcs=G111&en=purchase&cu=USD&ep.transaction_id=SS-1042&epn.value=59.9'
      + '&pr1=idSKU-1~nmCanvas%20bag~pr59.9~qt1&dl=https%3A%2F%2Fshop.example%2Fthank-you',
    body: '',
  },
  meta: {
    url: 'https://www.facebook.com/tr/?id=1234567890123456&ev=Purchase&eid=ord-1042'
      + '&dl=https%3A%2F%2Fshop.example%2Fthank-you&cd%5Bvalue%5D=59.90&cd%5Bcurrency%5D=USD'
      + '&cd%5Bcontent_ids%5D=%5B%22SKU-1%22%5D&cd%5Bcontent_type%5D=product',
    body: '',
  },
};
const MAX_CHARS = 1000000;

const $ = (id) => document.getElementById(id);
const el = (tag, text, cls) => {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (cls) e.className = cls;
  return e;
};
const urlBox = $('req-url');
const bodyBox = $('req-body');
const out = $('result');

const show = (v) => (v !== null && typeof v === 'object' ? JSON.stringify(v) : String(v));

function table(rows, head) {
  const wrap = el('div', undefined, 'table');
  const t = el('table', undefined, 'kv');
  const tr = el('tr');
  for (const h of head) tr.append(el('th', h));
  t.append(tr);
  for (const r of rows) {
    const row = el('tr');
    r.forEach((c, i) => row.append(el('td', c, i === 0 ? 'mono nowrap' : 'mono')));
    t.append(row);
  }
  wrap.append(t);
  return wrap;
}

function itemsTable(items) {
  const keys = [];
  for (const it of items) for (const k of Object.keys(it)) if (!keys.includes(k)) keys.push(k);
  return table(items.map((it) => keys.map((k) => (k in it ? show(it[k]) : ''))), keys);
}

function hitCard(h) {
  const card = el('section', undefined, 'hit');
  const title = el('h2');
  title.append(el('span', h.platform === 'ga4' ? 'GA4' : 'Meta', `chip ${h.platform}`), ` ${h.event} `, el('span', h.id, 'muted mono'));
  card.append(title);
  if (h.batch) card.append(el('p', UI.batch(h.batch.index + 1, h.batch.size), 'note'));
  if (h.page) card.append(el('p', `${UI.page}: ${h.page}`, 'note mono'));
  // A text value under items/user_properties/user_data stays in the main table instead of breaking the card.
  const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const rest = {...h.params};
  const items = Array.isArray(rest.items) ? rest.items : null;
  const user = isRecord(rest.user_properties) ? rest.user_properties : null;
  const userData = isRecord(rest.user_data) ? rest.user_data : null;
  if (items) delete rest.items;
  if (user) delete rest.user_properties;
  if (userData) delete rest.user_data;
  const rows = Object.entries(rest).map(([k, v]) => [k, show(v)]);
  if (rows.length) card.append(table(rows, [UI.param, UI.value]));
  if (items?.length) {
    card.append(el('h3', UI.items));
    card.append(itemsTable(items));
  }
  if (user) {
    card.append(el('h3', UI.user));
    card.append(table(Object.entries(user).map(([k, v]) => [k, show(v)]), [UI.param, UI.value]));
  }
  if (userData) {
    card.append(el('h3', UI.userData));
    card.append(el('p', UI.userDataNote, 'warn'));
    card.append(table(Object.entries(userData).map(([k, v]) => [k, show(v)]), [UI.param, UI.value]));
  }
  if (h.consent) {
    card.append(el('h3', UI.consent));
    const c = Object.entries(h.consent.state).map(([k, v]) => [k, UI.states[v] || v]);
    if (h.consent.gcs) c.push(['gcs', h.consent.gcs]);
    if (h.consent.gcd) c.push(['gcd', h.consent.gcd]);
    card.append(table(c, [UI.param, UI.value]));
  }
  const raw = el('details');
  raw.append(el('summary', UI.raw));
  raw.append(el('p', UI.rawNote, 'note'));
  raw.append(table(Object.entries(h.raw).map(([k, v]) => [k, show(v)]), [UI.param, UI.value]));
  card.append(raw);
  return card;
}

function render() {
  out.replaceChildren();
  let text = urlBox.value.trim();
  const body = bodyBox.value;
  if (!text) {
    out.append(el('p', UI.empty, 'note'));
    return;
  }
  if (text.length + body.length > MAX_CHARS) {
    out.append(el('p', UI.tooLong, 'summary bad'));
    return;
  }
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = 'https://' + text;
  let url;
  try {
    url = new URL(text);
  } catch {
    out.append(el('p', UI.badUrl, 'summary bad'));
    return;
  }
  const ga4 = url.pathname.endsWith('/g/collect');
  const meta = /(^|\.)facebook\.com$/.test(url.hostname) && /^\/tr\/?$/.test(url.pathname);
  if (!ga4 && !meta) {
    out.append(el('p', UI.notTracking, 'summary bad'));
    return;
  }
  const hits = parseEntry({url: text, body, method: body.trim() ? 'POST' : 'GET', time: 0, status: null});
  if (hits.oversized) {
    out.append(el('p', UI.tooBig, 'summary bad'));
    return;
  }
  if (!hits.length) {
    out.append(el('p', ga4 ? UI.noGa4 : UI.noMeta, 'summary bad'));
    return;
  }
  out.append(el('p', UI.found(hits.length), 'summary good'));
  for (const h of hits) out.append(hitCard(h));
  out.append(el('p', UI.note, 'note'));
}

urlBox.addEventListener('input', render);
bodyBox.addEventListener('input', render);
for (const b of document.querySelectorAll('[data-example]')) {
  b.addEventListener('click', () => {
    const ex = EXAMPLES[b.dataset.example];
    urlBox.value = ex.url;
    bodyBox.value = ex.body;
    render();
  });
}
render();
