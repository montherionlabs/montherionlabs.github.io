// Copied from extension/core/plan.js by build_tools.py: do not edit here.
// Measurement plan: CSV (comma, semicolon or tab; Excel in Spanish/European locales exports ";") -> rows + rules.
import {TYPES} from './consent.js';

const HEADERS = {
  platform: ['platform', 'plataforma'],
  event: ['event', 'evento', 'event_name', 'event name', 'nombre del evento'],
  id: ['id', 'measurement_id', 'pixel_id', 'measurement id', 'pixel id'],
  required: ['required', 'required_params', 'required params', 'obligatorios', 'parametros obligatorios', 'parámetros obligatorios', 'requeridos'],
  rules: ['rules', 'reglas'],
  count: ['count', 'veces', 'frecuencia'],
  url: ['url', 'page', 'pagina', 'página'],
  consent: ['consent', 'consentimiento'],
  note: ['note', 'nota', 'notes', 'notas', 'description', 'descripcion', 'descripción'],
};
const PLATFORMS = {ga4: 'ga4', 'google analytics 4': 'ga4', 'google analytics': 'ga4', ga: 'ga4', meta: 'meta', 'meta pixel': 'meta', facebook: 'meta', fb: 'meta', 'facebook pixel': 'meta',
  tiktok: 'tiktok', 'tiktok pixel': 'tiktok', 'tik tok': 'tiktok',
  google_ads: 'google_ads', 'google ads': 'google_ads', googleads: 'google_ads', adwords: 'google_ads', 'google adwords': 'google_ads',
  microsoft_ads: 'microsoft_ads', 'microsoft ads': 'microsoft_ads', 'microsoft advertising': 'microsoft_ads', microsoftads: 'microsoft_ads',
  uet: 'microsoft_ads', 'microsoft uet': 'microsoft_ads', bing: 'microsoft_ads', 'bing ads': 'microsoft_ads', bingads: 'microsoft_ads'};
const ADS_PURCHASE_KEYS = new Set(['google_ads_purchase', 'google_ads_purchases', 'compras_google_ads', 'compra_google_ads']);
const ADS_ACTION = /^AW-\d{1,20}\/[A-Za-z0-9_-]{1,100}$/;
// The UET actions that are purchases, for the GA4 vs Microsoft Ads comparison: the event action pushed to uetq (purchase).
const UET_PURCHASE_KEYS = new Set(['microsoft_ads_purchase', 'microsoft_ads_purchases', 'uet_purchase', 'compras_microsoft_ads', 'compra_microsoft_ads']);
// Lookups in these tables use own keys only: "constructor" is not a platform or a count.
const own = (table, key) => (Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined);
const COUNTS = {
  '': 'at_least_once', at_least_once: 'at_least_once', 'at least once': 'at_least_once', 'al menos una': 'at_least_once', 'al menos una vez': 'at_least_once',
  once: 'once', 'exactly once': 'once', '1': 'once', 'una vez': 'once', 'exactamente una vez': 'once',
  any: 'any', optional: 'any', opcional: 'any',
  never: 'never', '0': 'never', nunca: 'never',
};

export function parseCsv(text) {
  text = text.replace(/^\uFEFF/, '');
  const firstLine = text.split(/\r?\n/).find((l) => l.trim() && !l.trim().startsWith('#')) || '';
  const delim = detectDelimiter(firstLine);
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  let line = 1;
  let rowLine = 1;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
      } else {
        if (ch === '\n') {
          line++;
        }
        cell += ch;
      }
    } else if (ch === '"' && cell === '') {
      quoted = true;
    } else if (ch === delim) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') {
        i++;
      }
      row.push(cell);
      rows.push({cells: row, line: rowLine});
      row = [];
      cell = '';
      line++;
      rowLine = line;
    } else {
      cell += ch;
    }
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push({cells: row, line: rowLine});
  }
  return {rows, delim, unclosedAt: quoted ? rowLine : null};
}

// Plans do not accept regular expressions: even "safe-looking" ones such as a*a*a*b take tens of seconds on a long
// value and would freeze the panel. Patterns use * as a wildcard instead, matched in O(pattern x text) time.
export function globMatch(pattern, text) {
  let p = 0;
  let t = 0;
  let star = -1;
  let mark = 0;
  while (t < text.length) {
    if (p < pattern.length && pattern[p] !== '*' && pattern[p] === text[t]) {
      p++;
      t++;
    } else if (p < pattern.length && pattern[p] === '*') {
      star = p++;
      mark = t;
    } else if (star !== -1) {
      p = star + 1;
      t = ++mark;
    } else {
      return false;
    }
  }
  while (p < pattern.length && pattern[p] === '*') {
    p++;
  }
  return p === pattern.length;
}

function detectDelimiter(line) {
  const count = (c) => line.split(c).length - 1;
  const [best, n] = Object.entries({',': count(','), ';': count(';'), '\t': count('\t')}).sort((a, b) => b[1] - a[1])[0];
  return n > 0 ? best : ',';
}

const norm = (s) => String(s ?? '').trim().toLowerCase();

// A directive line: "# key: value". Read by splitting at the first ":" instead of with one pattern: a pattern whose key
// and spaces overlap (/^#\s*([\w ]+?)\s*:\s*(.+)$/, used up to 0.3.0) took time growing faster than the square of a
// run of spaces (2 048 spaces: 1.6 s), and the panel parses the plan synchronously. Same result as that pattern on any
// line (checked against it on random lines in tests/regresiones_031.mjs): the key is made of letters, digits, "_" and
// spaces, with any whitespace around it; the value is the rest after the ":" and any whitespace, must not be empty and
// must not contain a line break. When only whitespace follows the ":", the old pattern kept its last character as the
// value (parsePlan trims the line first, so this never reaches a plan). Every check here is linear.
const LINE_BREAK = new RegExp(`[${String.fromCharCode(10, 13, 0x2028, 0x2029)}]`);
export function parseDirective(line) {
  if (line[0] !== '#') {
    return null;
  }
  const colon = line.indexOf(':');
  if (colon < 0) {
    return null;
  }
  // A key made only of whitespace that includes an ASCII space was captured by the old pattern as " " (parsePlan then
  // ignored it); kept so that both give the same result on every line.
  const rawKey = line.slice(1, colon);
  const key = rawKey.trim() || (rawKey.includes(' ') ? ' ' : '');
  if (!key || !/^[\w ]+$/.test(key)) {
    return null;
  }
  const rest = line.slice(colon + 1);
  const value = rest.replace(/^\s+/, '') || rest.slice(-1);
  if (!value || LINE_BREAK.test(value)) {
    return null;
  }
  return {key, value};
}

export function parsePlan(text, name = '') {
  const errors = [];
  const settings = {consentMode: null, name};
  const {rows, unclosedAt} = parseCsv(text);
  if (unclosedAt) {
    errors.push({line: unclosedAt, code: 'unclosed_quote', detail: ''});
  }
  let header = null;
  let headerLen = 0;
  const out = [];
  for (const {cells, line} of rows) {
    const first = (cells[0] || '').trim();
    if (!cells.some((c) => c.trim())) {
      continue;
    }
    if (first.startsWith('#')) {
      const d = parseDirective(cells.join(',').trim());
      if (d && norm(d.key) === 'consent_mode') {
        const v = norm(d.value);
        if (v === 'basic' || v === 'advanced' || v === 'básico' || v === 'basico' || v === 'avanzado') {
          settings.consentMode = v.startsWith('b') ? 'basic' : 'advanced';
        } else {
          errors.push({line, code: 'bad_directive', detail: d.value});
        }
      } else if (d && norm(d.key) === 'name') {
        settings.name = d.value.trim();
      } else if (d && ADS_PURCHASE_KEYS.has(norm(d.key))) {
        // The Google Ads conversion actions that are purchases, for the GA4 vs Google Ads comparison: AW-ID/LABEL, as in
        // send_to. Only these are compared (a lead that carries an order ID is not a purchase).
        const ids = d.value.split(/[\s,;|]+/).filter(Boolean);
        const bad = ids.filter((x) => !ADS_ACTION.test(x));
        if (bad.length || !ids.length) {
          errors.push({line, code: 'bad_ads_purchase', detail: bad.join(', ') || d.value});
        } else {
          settings.adsPurchase = [...new Set([...(settings.adsPurchase || []), ...ids])];
        }
      } else if (d && UET_PURCHASE_KEYS.has(norm(d.key))) {
        // UET event actions (free text, as pushed to uetq: "order completed" is one action), separated by ",", ";" or
        // "|" (never by spaces, unlike the Google Ads list); pageLoad is not an action (Codex, UET r1, point 5).
        const actions = d.value.split(/[,;|]+/).map((x) => x.trim()).filter(Boolean);
        const bad = actions.filter((x) => x.length > 100 || x === 'pageLoad');
        if (bad.length || !actions.length) {
          errors.push({line, code: 'bad_uet_purchase', detail: bad.join(', ') || d.value});
        } else {
          settings.uetPurchase = [...new Set([...(settings.uetPurchase || []), ...actions])];
        }
      }
      continue;
    }
    if (!header) {
      header = {};
      // A column named twice (also through its aliases: rules and reglas) would keep only the last cell, and the rules
      // or parameters of the first would vanish without an error: the plan is rejected instead.
      const repeated = [];
      cells.forEach((c, i) => {
        const key = Object.keys(HEADERS).find((k) => HEADERS[k].includes(norm(c)));
        if (key && header[key] !== undefined) {
          repeated.push(c.trim());
        } else if (key) {
          header[key] = i;
        }
      });
      if (repeated.length) {
        errors.push({line, code: 'duplicate_header', detail: repeated.join(', ')});
        return {rows: [], settings, errors};
      }
      if (header.platform === undefined || header.event === undefined) {
        errors.push({line, code: 'missing_header', detail: 'platform, event'});
        return {rows: [], settings, errors};
      }
      headerLen = cells.reduce((n, c, i) => (c.trim() ? i + 1 : n), 0);
      continue;
    }
    // A cell beyond the last header column belongs to no column, usually a list written without quotes
    // (method,user_id): dropping it silently would make a requirement disappear, so the row is reported instead.
    const extra = cells.slice(headerLen).map((c) => c.trim()).filter(Boolean);
    if (extra.length) {
      errors.push({line, code: 'extra_cells', detail: extra.join(', ')});
      continue;
    }
    const get = (k) => (header[k] === undefined ? '' : (cells[header[k]] ?? '').trim());
    const platform = own(PLATFORMS, norm(get('platform')));
    if (!platform) {
      errors.push({line, code: 'bad_platform', detail: get('platform')});
      continue;
    }
    const event = get('event');
    if (!event) {
      errors.push({line, code: 'missing_event', detail: ''});
      continue;
    }
    const count = own(COUNTS, norm(get('count')));
    if (!count) {
      errors.push({line, code: 'bad_count', detail: get('count')});
      continue;
    }
    const consent = get('consent') ? get('consent').split(/[;,|\s]+/).filter(Boolean).map(norm) : [];
    const badConsent = consent.filter((t) => !TYPES.includes(t));
    if (badConsent.length) {
      errors.push({line, code: 'bad_consent', detail: badConsent.join(', ')});
      continue;
    }
    const rules = [];
    let ruleError = false;
    for (const r of get('rules').split(';').map((x) => x.trim()).filter(Boolean)) {
      const parsed = parseRule(r);
      if (parsed.error) {
        errors.push({line, code: 'bad_rule', detail: r});
        ruleError = true;
      } else {
        rules.push(parsed);
      }
    }
    if (ruleError) {
      continue;
    }
    let url = null;
    const u = get('url');
    if (u) {
      // Without *: the page URL must contain the text. With *: the whole URL must match (* = anything).
      url = u.includes('*') ? {glob: u, text: u} : {contains: u, text: u};
    }
    out.push({
      line, platform, event, id: get('id') || null,
      required: get('required').split(/[;,\s]+/).map((x) => x.trim()).filter(Boolean),
      rules, count, url, consent, note: get('note'),
    });
  }
  if (!header) {
    errors.push({line: 1, code: 'missing_header', detail: 'platform, event'});
  }
  return {rows: out, settings, errors};
}

const PATH = String.raw`[A-Za-z_][\w.]*`;

export function parseRule(text) {
  let m;
  const t = text.trim();
  if ((m = new RegExp(`^each item has (.+)$`, 'i').exec(t)) || (m = /^cada producto tiene (.+)$/i.exec(t))) {
    return {type: 'each_item', fields: m[1].split(/[|,]/).map((x) => x.trim()).filter(Boolean), text: t};
  }
  if ((m = new RegExp(`^(${PATH})\\s+(present|absent|is number|presente|ausente|es número|es numero|is iso4217|es iso4217)$`, 'i').exec(t))) {
    const op = norm(m[2]);
    const kind = op.startsWith('pres') ? 'present' : op.startsWith('abs') || op.startsWith('aus') ? 'absent' : op.endsWith('iso4217') ? 'iso4217' : 'number';
    return {type: kind, path: m[1], text: t};
  }
  if ((m = new RegExp(`^(${PATH})\\s+(starts with|ends with|contains|like|empieza por|termina en|contiene|como)\\s+(.+)$`, 'i').exec(t))) {
    const op = {'starts with': 'starts', 'empieza por': 'starts', 'ends with': 'ends', 'termina en': 'ends', contains: 'contains', contiene: 'contains', like: 'like', como: 'like'}[norm(m[2])];
    return {type: op, path: m[1], value: unquote(m[3].trim()), text: t};
  }
  if ((m = new RegExp(`^(${PATH})\\s+(not in|in|no en|en)\\s+(.+)$`, 'i').exec(t))) {
    const neg = /^(not in|no en)$/i.test(m[2]);
    return {type: neg ? 'not_in' : 'in', path: m[1], values: m[3].split(/[|,]/).map((x) => unquote(x.trim())).filter((x) => x !== ''), text: t};
  }
  if ((m = new RegExp(`^(${PATH})\\s*(>=|<=|!=|=|>|<)\\s*(.+)$`).exec(t))) {
    const raw = unquote(m[3].trim());
    // A quoted literal is text (transaction_id = "123" compares with the string "123"), whatever it looks like.
    const quoted = raw !== m[3].trim();
    const n = !quoted && /^-?\d+(\.\d+)?$/.test(raw) ? Number(raw) : null;
    if (n === null && m[2] !== '=' && m[2] !== '!=') {
      return {error: true}; // "<", ">" only make sense with a number
    }
    return {type: 'compare', path: m[1], op: m[2], value: n ?? raw, numeric: n !== null, text: t};
  }
  return {error: true};
}

function unquote(s) {
  return s.replace(/^(["'])(.*)\1$/, '$2');
}
