// Copied from extension/core/parse.js by build_tools.py: do not edit here.
// Turns captured network requests into tracking "hits" (one per GA4, Meta, TikTok, Google Ads or Microsoft Ads UET event).
// Input entry: {url, method, body, time (ms since epoch), status}. Pure functions: no DOM, no chrome.* APIs.
import {consentFromGa4} from './consent.js';
import {hasEmbedded, looseDecode} from './embedded.js';

// GA4 item fields (pr1=idSKU~nmName~pr9.99...). Custom item params use k0name~v0value pairs.
const ITEM_KEYS = {
  id: 'item_id', nm: 'item_name', af: 'affiliation', cp: 'coupon', ds: 'discount', lp: 'index', br: 'item_brand',
  ca: 'item_category', c2: 'item_category2', c3: 'item_category3', c4: 'item_category4', c5: 'item_category5',
  li: 'item_list_id', ln: 'item_list_name', va: 'item_variant', lo: 'location_id', pr: 'price', qt: 'quantity',
};
const ITEM_NUMERIC = new Set(['price', 'quantity', 'discount', 'index']);

// Request-level GA4 keys worth showing under a readable name.
const GA4_NAMED = {
  tid: 'measurement_id', cu: 'currency', dl: 'page_location', dt: 'page_title', dr: 'page_referrer',
  cid: 'client_id', sid: 'session_id', uid: 'user_id', gcs: 'gcs', gcd: 'gcd', _dbg: 'debug_mode', ul: 'language',
};

const EMPTY = Object.freeze({});

function num(v) {
  if (typeof v !== 'string' || v.trim() === '' || !/^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(v.trim())) {
    return null;
  }
  const n = Number(v);
  return Number.isFinite(n) ? n : null; // "1e999" stays as text, so it is reported instead of passing as Infinity
}

// JSON sent by the inspected page (Meta contents / content_ids) is rebuilt with limits: too deep or too big and the raw
// text is kept instead, and keys that would shadow built-in methods (toString, valueOf...) are dropped, so later code
// can turn any value into text without throwing.
const SHADOWING_KEYS = new Set(['toString', 'valueOf', 'toJSON', 'toLocaleString', 'constructor', '__proto__']);
const JSON_MAX_DEPTH = 8;
const JSON_MAX_NODES = 5000;

function tidyJson(x, depth = 0, budget = {nodes: 0}) {
  if (++budget.nodes > JSON_MAX_NODES || depth > JSON_MAX_DEPTH) {
    throw new RangeError('json too large');
  }
  if (Array.isArray(x)) {
    return x.map((y) => tidyJson(y, depth + 1, budget));
  }
  if (x && typeof x === 'object') {
    const out = {};
    for (const [k, y] of Object.entries(x)) {
      if (!SHADOWING_KEYS.has(k)) {
        out[k] = tidyJson(y, depth + 1, budget);
      }
    }
    return out;
  }
  return x;
}

function parseQuery(s) {
  const out = {};
  if (!s) {
    return out;
  }
  for (const part of s.split('&')) {
    if (!part) {
      continue;
    }
    const k = part.indexOf('=');
    const key = safeDecode(k < 0 ? part : part.slice(0, k));
    const val = k < 0 ? '' : safeDecode(part.slice(k + 1));
    out[key] = val;
  }
  return out;
}

function safeDecode(s) {
  try {
    return decodeURIComponent(s.replace(/\+/g, ' '));
  } catch {
    return s;
  }
}

export function decodeItem(s) {
  const item = {};
  const custom = {};
  for (const tok of s.split('~')) {
    if (tok.length < 2) {
      continue;
    }
    const m = /^([kv])(\d+)(.*)$/.exec(tok);
    if (m) {
      (custom[m[2]] = custom[m[2]] || {})[m[1]] = m[3];
      continue;
    }
    const key = tok.slice(0, 2);
    const val = tok.slice(2);
    const name = ITEM_KEYS[key];
    if (name) {
      item[name] = ITEM_NUMERIC.has(name) && num(val) !== null ? num(val) : val;
    }
  }
  for (const c of Object.values(custom)) {
    if (c.k) {
      item[c.k] = c.v ?? '';
    }
  }
  return item;
}

export function isGa4(url) {
  // Standard endpoints and server-side GTM on a first-party domain both use the /g/collect path.
  return url.pathname.endsWith('/g/collect');
}

export function isMeta(url) {
  return /(^|\.)facebook\.com$/.test(url.hostname) && /^\/tr\/?$/.test(url.pathname);
}

// TikTok Pixel (pixel.js 2.x) posts one JSON event to /api/v2/pixel, and the clicks it collects by itself to
// /api/v2/pixel/act. Its other requests (/inter, /monitor, the IPv6 lookup) carry no event and are not read.
export function isTikTok(url) {
  return /^analytics(?:\.[a-z0-9-]+)?\.tiktok\.com$/.test(url.hostname) && /^\/api\/v2\/pixel(?:\/act)?\/?$/.test(url.pathname);
}

// Google Ads conversions (gtag.js), as captured in the Google Ads lab with the official library: one conversion
// goes out through two transports that carry the same `random` (googleadservices.com /pagead/conversion/<id>/ and
// google.com /pagead/1p-conversion/<id>/), or, with ad storage denied, through one cookieless transport
// (pagead2.googlesyndication.com /pagead/conversion/<id>/). Only labelled requests on the supported
// transports below are decoded as conversions. viewthroughconversion, rmkt/collect and ccm/collect
// are detection-only; viewthroughconversion's purpose is not inferred.
// Only the hosts observed in the lab are accepted.
const ADS_TRANSPORTS = [
  {name: 'conversion', host: 'www.googleadservices.com', path: /^\/pagead\/conversion\/(\d{1,20})\/?$/},
  {name: '1p-conversion', host: 'www.google.com', path: /^\/pagead\/1p-conversion\/(\d{1,20})\/?$/},
  {name: 'cookieless', host: 'pagead2.googlesyndication.com', path: /^\/pagead\/conversion\/(\d{1,20})\/?$/},
];

function adsTransport(url) {
  for (const t of ADS_TRANSPORTS) {
    const m = url.hostname === t.host ? t.path.exec(url.pathname) : null;
    if (m) {
      return {name: t.name, account: m[1]};
    }
  }
  return null;
}

export function isGoogleAds(url) {
  return adsTransport(url) !== null;
}

// Microsoft Advertising UET (bat.js), as captured in prototipos/lab_uet with the official library (Chrome 157 and Edge
// 157, fictitious tag ID): page loads and events go out as GET /action/0?… (an image) with everything in the query, to
// bat.bing.com, or to bat.bing.net while UET consent mode has ad storage denied (then without the visitor and session
// identifiers). Only evt=pageLoad and evt=custom are events. The consent pings and the exits of SPA pages (POST
// /actionp/0, empty body) and the hashed customer data of uetq.push('set', {pid}) (evt=pid) are detection-only. Only
// the hosts observed in the lab are accepted. The event type is read like the parser reads the query (last value of a
// repeated parameter), so the address and the parser never disagree.
const UET_TRANSPORTS = {'bat.bing.com': 'standard', 'bat.bing.net': 'cookieless'};
const UET_EVENT_TYPES = new Set(['pageLoad', 'custom']);
const UET_TAG = /^\d{1,20}$/;
const uetHost = (url) => (Object.prototype.hasOwnProperty.call(UET_TRANSPORTS, url.hostname) ? UET_TRANSPORTS[url.hostname] : null);
const uetPath = (url) => /^\/action\/0\/?$/.test(url.pathname);
// The value of the last occurrence of one parameter, decoded as parseQuery decodes it, without building the whole query.
function lastParam(search, name) {
  let out;
  for (const part of search.slice(1).split('&')) {
    const eq = part.indexOf('=');
    if (safeDecode(eq < 0 ? part : part.slice(0, eq)) === name) {
      out = eq < 0 ? '' : safeDecode(part.slice(eq + 1));
    }
  }
  return out;
}

// Recognised by host, path and event type only: a request too large to read is still a UET request, and uetHits reports
// it as oversized (the recording says so) instead of letting it pass unnoticed (Codex, UET r1, point 2). Only https, the
// scheme observed in the lab.
export function isUet(url) {
  return url.protocol === 'https:' && uetHost(url) !== null && uetPath(url) && UET_EVENT_TYPES.has(lastParam(url.search, 'evt'));
}

// Detection only (P1, Codex): requests of Google Ads that Tracklint recognises but does not read, check or count in any
// validation or comparison. Decided from the address alone, before the request is read (devtools.js): only the platform,
// the kind, the host (one of these fixed names), how many and when are kept, nothing of the request itself. Endpoints
// observed in the Google Ads lab (Chrome 156 and Edge 156). viewthroughconversion has a kind of its own,
// its purpose not checked: in Edge 156 conversions were also sent there (counted here; the reader reads them from
// 1p-conversion), and Google's remarketing tags can carry an optional label too (Codex, lote 1).
const DETECTORS = [
  {platform: 'google_ads', kind: 'viewthroughconversion', host: 'googleads.g.doubleclick.net', path: /^\/pagead\/viewthroughconversion\/\d{1,20}\/?$/},
  {platform: 'google_ads', kind: 'remarketing', host: 'www.google.com', path: /^\/rmkt\/collect\/\d{1,20}\/?$/},
  {platform: 'google_ads', kind: 'page_measurement', host: 'www.google.com', path: /^\/ccm\/collect\/?$/},
  {platform: 'google_ads', kind: 'page_measurement', host: 'pagead2.googlesyndication.com', path: /^\/ccm\/collect\/?$/},
  {platform: 'google_ads', kind: 'page_measurement', host: 'ad.doubleclick.net', path: /^\/ccm\/s\/collect\/?$/},
  {platform: 'google_ads', kind: 'library', host: 'www.googletagmanager.com', path: /^\/gtag\/(?:js|destination)\/?$/, query: /^AW-\d{1,20}$/},
  // Microsoft Advertising UET (lab_uet, Chrome and Edge 157): the library, the tag's own configuration script, and the
  // requests of bat.js that are not events, told apart by evt alone (read like isUet reads it: last value).
  {platform: 'microsoft_ads', kind: 'library', host: 'bat.bing.com', path: /^\/bat\.js$/},
  {platform: 'microsoft_ads', kind: 'tag_config', host: 'bat.bing.com', path: /^\/p\/action\/\d{1,20}\.js$/},
  ...Object.keys(UET_TRANSPORTS).flatMap((host) => [
    // 0.5.1: evt=gtmConsent is the consent ping of the official GTM template (lab, Ronda GTM, 18-nov-2026).
    {platform: 'microsoft_ads', kind: 'consent_ping', host, path: /^\/actionp\/0\/?$/, param: 'evt', query: /^(?:consent|gtmConsent)$/},
    {platform: 'microsoft_ads', kind: 'page_exit', host, path: /^\/actionp\/0\/?$/, param: 'evt', query: /^pageHide$/},
    {platform: 'microsoft_ads', kind: 'customer_data', host, path: /^\/action\/0\/?$/, param: 'evt', query: /^pid$/},
  ]),
];

// 0.5.1: the consent a UET consent ping states. evt=consent comes from uetq.push('consent', …); evt=gtmConsent from the
// official GTM template when GTM's consent changes (lab, Ronda GTM, 18-nov-2026: gasc=G on accepting). Only that
// observed value is read: gasc=D has not been observed, so it is not read by analogy with asc (deploy audit, 19-nov-2026,
// R3). asc wins over gasc. Only evt, asc and gasc are read; nothing else of the request is kept.
const GASC_OBSERVED = 'G';
export function uetConsentSignal(u) {
  let url;
  try {
    url = new URL(u);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || uetHost(url) === null || !/^\/actionp?\/0\/?$/.test(url.pathname)) {
    return null;
  }
  const evt = lastParam(url.search, 'evt');
  if (evt !== 'consent' && evt !== 'gtmConsent') {
    return null;
  }
  const asc = lastParam(url.search, 'asc');
  const gasc = lastParam(url.search, 'gasc');
  const via = hasOwn(UET_CONSENT, asc) ? 'asc' : gasc === GASC_OBSERVED ? 'gasc' : null;
  if (!via) {
    return null;
  }
  const code = via === 'asc' ? asc : gasc;
  return {ad_storage: UET_CONSENT[code], via, code, evt};
}

export function detectRequest(u) {
  let url;
  try {
    url = new URL(u);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') {
    return null;
  }
  for (const d of DETECTORS) {
    if (url.hostname === d.host && d.path.test(url.pathname)
      && (!d.query || d.query.test((d.param ? lastParam(url.search, d.param) : url.searchParams.get('id')) || ''))) {
      return {platform: d.platform, kind: d.kind, host: d.host};
    }
  }
  return null;
}

// Cart data of a conversion: item=(price*quantity*id**)(…). The id is URL-encoded inside the parameter, but "*", "(" and
// ")" are not escaped (lab, scenario 16: the id DEMO*2(x) is sent as is). So the first two fields are the price and the
// quantity, every group ends with two empty fields and "**)", and everything in between is the id. A price or quantity
// that is not a number is kept as text (each field on its own, so the exports judge each one as GA4 item fields are
// judged). The split is only trusted when no field holds part of a structure (Codex r2): a JSON object or list inside a
// field ("SKU*{…", also encoded) must be the whole field and valid JSON, or a "**)(" or "*" inside it may have cut it.
// Anything else (another shape, a cut structure, more than ADS_ITEMS_MAX products): null, and the caller keeps the text
// only in `raw`.
export const ADS_ITEMS_MAX = 200;
export function decodeAdsItems(s) {
  if (typeof s !== 'string' || !s.startsWith('(') || !s.endsWith('**)')) {
    return null;
  }
  const groups = s.slice(1, -3).split('**)(');
  if (groups.length > ADS_ITEMS_MAX) {
    return null;
  }
  const items = [];
  for (const g of groups) {
    const f = g.split('*');
    if (f.length < 3) {
      return null;
    }
    const id = f.slice(2).join('*');
    if (hasEmbedded(g) && ![f[0], f[1], id].every((x) => !hasEmbedded(x) || wholeJson(x))) {
      return null;
    }
    items.push({id, price: num(f[0]) ?? f[0], quantity: num(f[1]) ?? f[1]});
  }
  return items;
}

// Request parameters of a conversion shown under a readable name. Everything else (the cookie identifier auid, click
// identifiers, browser details) stays only in `raw`, which is shown in the panel and never exported.
const ADS_NAMED = {oid: 'transaction_id', currency_code: 'currency', url: 'page_location', tiba: 'page_title',
  ref: 'page_referrer', mid: 'aw_merchant_id', fcntr: 'aw_feed_country', flng: 'aw_feed_language', gcs: 'gcs', gcd: 'gcd'};

const ADS_LABEL = /^[A-Za-z0-9_-]{1,100}$/;

// data=key=value;key=value… (lab: event=sign_up;method=email). Split at each ";" and at the first "=" of each pair. The
// format does not escape ";" or "=", so the reading is only trusted when every piece is a name shaped like a parameter
// (letters, digits, "_", "." and "-") with a value, and no value holds or opens a structure that is not the whole value
// and valid JSON (a ";" inside JSON would have cut it; "ref {…" with a prefix counts too, also encoded). Anything else
// is AMBIGUOUS and is not kept as parameters. More pairs than any real event: null (oversized).
const PARAM_NAME = /^[A-Za-z0-9_.-]{1,100}$/;
const AMBIGUOUS = Symbol('ambiguous');
function adsData(s) {
  const pairs = s.split(';');
  if (pairs.length > PARSE_LIMITS.params) {
    return null;
  }
  const out = {};
  for (const p of pairs) {
    const eq = p.indexOf('=');
    const k = eq < 0 ? p : p.slice(0, eq);
    const v = eq < 0 ? '' : p.slice(eq + 1);
    if (!p) {
      continue;
    }
    if (eq < 1 || !PARAM_NAME.test(k) || ((/^\s*[{[]/.test(v) || hasEmbedded(v)) && !wholeJson(v))) {
      return AMBIGUOUS;
    }
    if (!SHADOWING_KEYS.has(k)) {
      out[k] = v;
    }
  }
  return out;
}

function wholeJson(v) {
  try {
    JSON.parse(v);
    return true;
  } catch {
    return false;
  }
}

function adsHits(url, entry, transport) {
  const query = url.search.slice(1);
  const body = entry.body && !/^\s*[{[]/.test(entry.body) ? entry.body : '';
  if (countParams(query) + countParams(body) > PARSE_LIMITS.params) {
    return oversized();
  }
  const q = {...parseQuery(query), ...parseQuery(body)};
  // The label names the conversion action and becomes part of the hit's ID: only the shape of a Google Ads label is read
  // (letters, digits, "-" and "_", as every label observed), like the measurement ID of GA4. Anything else in that
  // place is not read as a conversion, so no text from the page is ever shown as an ID.
  if (typeof q.label !== 'string' || !ADS_LABEL.test(q.label)) {
    return [];
  }
  const params = {label: q.label};
  if (q.en) {
    params.event_name = q.en; // conversion, purchase (cart data), sign_up…: the conversion is the label, not this name
  }
  for (const [k, name] of Object.entries(ADS_NAMED)) {
    if (Object.prototype.hasOwnProperty.call(q, k)) {
      params[name] = q[k];
    }
  }
  if (Object.prototype.hasOwnProperty.call(q, 'value')) {
    params.value = num(q.value) ?? q.value;
  }
  if (Object.prototype.hasOwnProperty.call(q, 'dscnt')) {
    params.discount = num(q.dscnt) ?? q.dscnt;
  }
  // Products and custom parameters that cannot be read unambiguously are not kept as parameters (only in `raw`, shown
  // in the panel and never exported): their text could hide customer data that no export would recognise.
  if (Object.prototype.hasOwnProperty.call(q, 'item')) {
    const items = decodeAdsItems(q.item);
    if (items) {
      params.items = items;
    } else {
      params.items_unreadable = true;
    }
  }
  // Custom parameters of the event (event=sign_up;method=email), read one by one so that the privacy checks and the
  // exports judge each by its name (a "phone" is hidden like a GA4 parameter of that name).
  if (q.data) {
    const data = adsData(q.data);
    if (data === null) {
      return oversized();
    }
    if (data === AMBIGUOUS) {
      params.data_unreadable = true;
    } else {
      params.data = data;
    }
  }
  // What another transport of the same conversion must share: every parameter read (value, currency, page, products,
  // custom data, consent gcs/gcd…), all but the name of the transport, added next.
  const mergeContent = canonical(params);
  params.transport = transport.name;
  const status = entry.status ?? null;
  return [{
    platform: 'google_ads', id: `AW-${transport.account}/${q.label}`, event: 'conversion', params, raw: q,
    time: entry.time, page: q.url || '', requestUrl: entry.url, method: entry.method || 'GET',
    status, batch: null, consent: consentFromGa4(q.gcs, q.gcd), debug: false,
    transports: [{name: transport.name, method: entry.method || 'GET', status}],
    // The same conversion through another transport: same account, label, random, order and event name.
    mergeKey: q.random ? JSON.stringify([transport.account, q.label, q.random, q.oid ?? null, q.en ?? null]) : null,
    mergeContent,
  }];
}

// JSON with sorted keys: two transports with the same content compare equal whatever the parameter order.
function canonical(v) {
  if (Array.isArray(v)) {
    return `[${v.map(canonical).join(',')}]`;
  }
  if (v && typeof v === 'object') {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  }
  return JSON.stringify(v ?? null);
}

// The transports of one Google Ads conversion become one hit. The transports of a GROUP (same mergeKey and same content,
// mergeContent: transports that contradict each other, value 10 and 99 or consent granted and denied, are in different
// groups and stay separate observations) are paired by send time, whatever order they arrive in: in send order, each
// transport joins the earliest conversion of its group that does not have that transport yet and started at most
// MERGE_MS before it; otherwise it starts a conversion. The same transport twice is two sends. The recorder pairs again
// every time a transport of the group arrives (a late one can change the pairs: Codex r2), and parseEntries pairs once
// at the end, with this same function, so both give the same conversions. Only the first MERGE_CANDIDATES transports of
// a group are paired (a page that repeats one key thousands of times cannot make every request re-pair all the
// others); later ones are conversions of their own.
export const MERGE_MS = 30000;
export const MERGE_CANDIDATES = 50;

export function adsGroupKey(h) {
  return h.mergeKey ? JSON.stringify([h.mergeKey, h.mergeContent]) : null;
}

// What pairing needs from one transport: kept apart from the hits, which pairing rewrites.
export function observation(h) {
  return {time: h.time, transport: h.transports[0], requestUrl: h.requestUrl, method: h.method, raw: h.raw, page: h.page};
}

// Observations -> conversions (lists of observations), in order of their first send. Ties keep the arrival order.
export function pairTransports(obs) {
  const sorted = obs.map((o, i) => [o, i]).sort((a, b) => a[0].time - b[0].time || a[1] - b[1]).map(([o]) => o);
  const out = [];
  for (const o of sorted) {
    const c = out.find((x) => !x.some((y) => y.transport.name === o.transport.name) && o.time - x[0].time <= MERGE_MS);
    if (c) {
      c.push(o);
    } else {
      out.push([o]);
    }
  }
  return out;
}

// Writes one conversion onto a hit: time, request and page of its first send, every transport, and the first failed
// status if any. Returns whether the hit changed, and whether its time did (the recording is then re-sorted).
export function applyPair(hit, pair) {
  const first = pair[0];
  const transports = pair.map((o) => o.transport);
  const status = transports.find((t) => t.status >= 400)?.status ?? first.transport.status ?? null;
  const names = transports.map((t) => t.name).join(' + ');
  const changed = hit.time !== first.time || hit.params.transport !== names || hit.status !== status || hit.requestUrl !== first.requestUrl;
  const timeChanged = hit.time !== first.time;
  Object.assign(hit, {time: first.time, requestUrl: first.requestUrl, method: first.method, raw: first.raw, page: first.page,
    transports, status});
  hit.params.transport = names;
  return {changed, timeChanged};
}

// Far above any real GA4 request (gtag batches a few events of a few dozen parameters): a request beyond them is not
// parsed at all, before its parameters are copied into each event, and is reported as oversized (the recording stops).
// `chars`: the text of the request once the shared parameters are copied into each event (a long shared page address
// times 200 events would make every export huge).
export const PARSE_LIMITS = {lines: 200, params: 500, fields: 50000, chars: 1000000};
const oversized = () => Object.assign([], {oversized: true});
const countParams = (s) => (s ? s.split('&').length : 0);
// Size of a query once expanded: each parameter, plus each field of its products (pr1=id…~nm…~k0…~v0…). Names and
// values are decoded exactly as the parser will decode them, so an encoded name (%70r1) counts like pr1.
const fieldsOf = (s) => {
  let n = 0;
  for (const part of s ? s.split('&') : []) {
    const eq = part.indexOf('=');
    const name = safeDecode(eq < 0 ? part : part.slice(0, eq));
    n += 1 + (eq >= 0 && /^pr\d/i.test(name) ? safeDecode(part.slice(eq + 1)).split('~').length : 0);
  }
  return n;
};

function ga4Hits(url, entry) {
  const query = url.search.slice(1);
  // A POST body carries one event per line; each line overrides the shared URL parameters. Some senders put every
  // parameter (v, tid...) in the body, so the protocol check runs on the merged event.
  const lines = (entry.body || '').split(/\r?\n/).filter((l) => l.trim());
  if (lines.length > PARSE_LIMITS.lines || countParams(query) > PARSE_LIMITS.params
    || lines.some((l) => countParams(l) > PARSE_LIMITS.params)) {
    return oversized();
  }
  // The shared parameters are copied into every event: the budget counts the size after that expansion, in fields and
  // in characters (the recording's memory budget is charged the characters too, see Journey.addEntry).
  const chars = query.length * Math.max(1, lines.length) + lines.reduce((n, l) => n + l.length, 0);
  if (chars > PARSE_LIMITS.chars) {
    return oversized();
  }
  const sharedFields = fieldsOf(query);
  const expanded = lines.length ? lines.reduce((n, l) => n + sharedFields + fieldsOf(l), 0) : sharedFields;
  if (expanded > PARSE_LIMITS.fields) {
    return oversized();
  }
  const shared = parseQuery(query);
  const events = (lines.length ? lines.map((l) => ({...shared, ...parseQuery(l)})) : [shared])
    .filter((raw) => raw.v === '2' && /^G-[A-Z0-9]+$/i.test(raw.tid || '') && raw.en);
  const hits = events.map((raw, i) => {
    const params = {};
    // Items by their index (pr1, pr2...). A Map, not an array: "pr4294967294" must not create billions of empty slots.
    const items = new Map();
    const user = {};
    for (const [k, v] of Object.entries(raw)) {
      if (k.startsWith('ep.')) {
        params[k.slice(3)] = v;
      } else if (k.startsWith('epn.')) {
        params[k.slice(4)] = num(v) ?? v;
      } else if (k.startsWith('up.')) {
        user[k.slice(3)] = v;
      } else if (k.startsWith('upn.')) {
        user[k.slice(4)] = num(v) ?? v;
      } else if (/^pr\d+$/.test(k)) {
        const n = Number(k.slice(2));
        if (Number.isSafeInteger(n) && n >= 1) {
          items.set(n, decodeItem(v));
        }
      } else if (hasOwn(GA4_NAMED, k)) {
        params[GA4_NAMED[k]] = v;
      }
    }
    if (items.size) {
      params.items = [...items.entries()].sort((a, b) => a[0] - b[0]).map(([, item]) => item).filter(Boolean);
    }
    if (Object.keys(user).length) {
      params.user_properties = user;
    }
    return {
      platform: 'ga4', id: raw.tid, event: raw.en, params, raw,
      time: entry.time, page: raw.dl || '', requestUrl: entry.url, method: entry.method || 'GET',
      status: entry.status ?? null, batch: events.length > 1 ? {index: i, size: events.length} : null,
      consent: consentFromGa4(raw.gcs, raw.gcd), debug: raw._dbg === '1' || raw['ep.debug_mode'] === 'true',
    };
  });
  // What the recording's memory budget is charged: the characters once expanded, not only those sent.
  return Object.assign(hits, {cost: chars});
}

function metaHits(url, entry) {
  const q = {...parseQuery(url.search.slice(1)), ...(entry.body && !/^\s*[{[]/.test(entry.body) ? parseQuery(entry.body) : EMPTY)};
  if (!q.ev || !q.id) {
    return [];
  }
  const params = {};
  const userData = {};
  for (const [k, v] of Object.entries(q)) {
    let m;
    if ((m = /^cd\[(.+)\]$/.exec(k))) {
      params[m[1]] = parseMetaValue(m[1], v);
    } else if ((m = /^ud\[(.+)\]$/.exec(k))) {
      userData[m[1]] = v;
    }
  }
  if (q.eid) {
    params.event_id = q.eid;
  }
  if (q.dl) {
    params.page_location = q.dl;
  }
  if (Object.keys(userData).length) {
    params.user_data = userData;
  }
  return [{
    platform: 'meta', id: q.id, event: q.ev, params, raw: q,
    time: entry.time, page: q.dl || '', requestUrl: entry.url, method: entry.method || 'GET',
    status: entry.status ?? null, batch: null, consent: null, debug: false,
    eventTime: num(q.ts),
  }];
}

const isObject = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);

// TikTok sends the event as JSON: the properties of ttq.track (value, currency, contents...), the event_id that lets
// TikTok deduplicate repeats, the page in context.page.url and the advanced matching data in context.user. A click the
// pixel collects by itself (Enhanced Data Postback) has no event name: it becomes an automatic "Click" event with the
// collected properties (text and destination of the element), the only ones the privacy checks need. A body too big or
// too deep to be a real event is reported as oversized, like a GA4 request.
function tiktokHits(url, entry) {
  const auto = url.pathname.replace(/\/$/, '').endsWith('/act');
  let body;
  try {
    body = JSON.parse(entry.body || 'null');
  } catch {
    return [];
  }
  // Other automatic requests (page metadata on every page) are not events: skipped before their content is walked.
  if (!isObject(body) || (auto && body.action !== 'Click')) {
    return [];
  }
  try {
    body = tidyJson(body);
  } catch {
    return oversized();
  }
  if (!isObject(body.context)) {
    return [];
  }
  const ctx = body.context;
  const id = isObject(ctx.pixel) ? ctx.pixel.code : undefined;
  const event = auto ? (body.action === 'Click' ? 'Click' : null) : body.event;
  if (typeof id !== 'string' || !id || typeof event !== 'string' || !event) {
    return [];
  }
  const page = isObject(ctx.page) && typeof ctx.page.url === 'string' ? ctx.page.url : '';
  const params = auto ? {...(isObject(body.auto_collected_properties) ? body.auto_collected_properties : EMPTY)}
    : {...(isObject(body.properties) ? body.properties : EMPTY)};
  // The event's event_id is the one at the root of the body: a copy among the properties does not count as one.
  delete params.event_id;
  if (!auto && Object.prototype.hasOwnProperty.call(body, 'event_id')) {
    params.event_id = body.event_id;
  }
  if (page) {
    params.page_location = page;
  }
  if (isObject(ctx.user) && Object.keys(ctx.user).length) {
    params.user_data = ctx.user;
  }
  const eventTime = typeof body.timestamp === 'string' ? Date.parse(body.timestamp) : NaN;
  return [{
    platform: 'tiktok', id, event, params, raw: body,
    time: entry.time, page, requestUrl: entry.url, method: entry.method || 'POST',
    status: entry.status ?? null, batch: null, consent: null, debug: false, auto,
    eventTime: Number.isFinite(eventTime) ? eventTime : null,
  }];
}

// A UET page load or event. Its parameters are shown under the names of the uetq API (uetq.push('event', action,
// {event_category, revenue_value, currency…})), the names a plan uses because they are what the page pushes; bat.js
// renames them on the way out (lab_uet, INFORME_LAB_UET_01 §2). The event is the action (ea); an event without one is
// shown as "custom", the type the request itself gives. Everything else (the visitor, session and click identifiers
// sid, vid and msclkid, screen and browser details) stays only in `raw`, shown in the panel and never exported.
const UET_NAMED = {ec: 'event_category', el: 'event_label', gc: 'currency', transaction_id: 'transaction_id',
  pagetype: 'ecomm_pagetype', p: 'page_location', tl: 'page_title', r: 'page_referrer', page_path: 'page_path'};
// bat.js only sends these as numbers (a value it cannot read as one makes uetq.push throw, lab scenario 15); anything
// else here was not sent by bat.js and is kept as text, so it is reported.
const UET_NUMERIC = {ev: 'event_value', gv: 'revenue_value', ecomm_totalvalue: 'ecomm_totalvalue'};
const UET_CONSENT = {D: 'denied', G: 'granted'};
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

function uetHits(url, entry) {
  const query = url.search.slice(1);
  if (query.length > PARSE_LIMITS.chars || countParams(query) > PARSE_LIMITS.params) {
    return oversized();
  }
  const q = parseQuery(query);
  if (typeof q.ti !== 'string' || !UET_TAG.test(q.ti) || !UET_EVENT_TYPES.has(q.evt)) {
    return [];
  }
  const params = {};
  for (const [k, name] of Object.entries(UET_NAMED)) {
    if (hasOwn(q, k) && q[k] !== '') {
      params[name] = q[k];
    }
  }
  for (const [k, name] of Object.entries(UET_NUMERIC)) {
    if (hasOwn(q, k) && q[k] !== '') {
      params[name] = num(q[k]) ?? q[k];
    }
  }
  // ecomm_prodid is sent joined by commas (lab scenario 08): a product ID that holds a comma cannot be told apart, and a
  // list longer than any real cart is kept as the text sent. A value that holds a structure (JSON, also encoded) is not
  // split: its pieces would no longer be recognised as one structure and could leave identifiers in the exports (Codex,
  // UET r1, point 6). Like an ambiguous GA4 value, it stays only in `raw`, which is never exported. Nor is a value that
  // looks like an address with parameters (absolute, relative or encoded): split at its commas, a piece would lose the
  // name of the identifier it carries and reach the exports (Codex, UET r2, point 6).
  if (hasOwn(q, 'prodid') && q.prodid !== ''
      && !hasEmbedded(q.prodid)
      && !/(?:https?:\/\/|[?#][^,\s]*=)/i.test(looseDecode(q.prodid))) {
    const ids = q.prodid.split(',');
    params.ecomm_prodid = ids.length <= ADS_ITEMS_MAX ? ids : q.prodid;
  }
  // Enhanced conversions: pid=em=<sha256>&ph=<sha256>, hashed by bat.js in the browser (lab scenarios 06, 07, 13, 14).
  // Kept as user_data, like Meta's advanced matching: never exported, and checked for hashing by the privacy checks.
  if (hasOwn(q, 'pid') && q.pid !== '') {
    if (countParams(q.pid) > PARSE_LIMITS.params) {
      return oversized();
    }
    const userData = {};
    for (const [k, v] of Object.entries(parseQuery(q.pid))) {
      if (!SHADOWING_KEYS.has(k)) {
        userData[k] = v;
      }
    }
    if (Object.keys(userData).length) {
      params.user_data = userData;
    }
  }
  const transport = UET_TRANSPORTS[url.hostname];
  // 0.5.1: without asc, gasc=G (sent by the official GTM template on accepting; the only value observed) is read; asc
  // wins when both are present.
  const via = hasOwn(UET_CONSENT, q.asc) ? 'asc' : q.gasc === GASC_OBSERVED ? 'gasc' : null;
  const ad = via ? UET_CONSENT[q[via]] : null;
  return [{
    platform: 'microsoft_ads', id: q.ti, event: q.evt === 'custom' ? (q.ea || 'custom') : 'pageLoad', params, raw: q,
    time: entry.time, page: q.p || '', requestUrl: entry.url, method: entry.method || 'GET',
    status: entry.status ?? null, batch: null, debug: false,
    // UET consent mode (asc=D or G): it only has ad storage. Without it the request says nothing about consent.
    consent: ad ? {state: {ad_storage: ad}, [via]: q[via]} : null,
    uet: {transport},
  }];
}

function parseMetaValue(key, v) {
  if (key === 'content_ids' || key === 'contents') {
    try {
      return tidyJson(JSON.parse(v));
    } catch {
      return v; // not JSON, or too deep / too big to be real: kept as sent
    }
  }
  if (key === 'value' || key === 'num_items' || key === 'predicted_ltv') {
    return num(v) ?? v; // keep the raw string so "€1.299,00" can be reported as unreadable
  }
  return v;
}

export function parseEntry(entry) {
  let url;
  try {
    url = new URL(entry.url);
  } catch {
    return [];
  }
  if (isGa4(url)) {
    return ga4Hits(url, entry);
  }
  if (isMeta(url)) {
    return metaHits(url, entry);
  }
  if (isTikTok(url)) {
    return tiktokHits(url, entry);
  }
  const ads = adsTransport(url);
  if (ads) {
    return adsHits(url, entry, ads);
  }
  if (isUet(url)) {
    return uetHits(url, entry);
  }
  return [];
}

export function isTrackingUrl(u) {
  try {
    const url = new URL(u);
    return isGa4(url) || isMeta(url) || isTikTok(url) || isGoogleAds(url) || isUet(url);
  } catch {
    return false;
  }
}

// HAR entry (chrome.devtools.network) -> normalised entry.
export function fromHar(h) {
  const pd = h.request.postData;
  // HAR may give form bodies as a params list instead of text.
  const body = pd?.text || (Array.isArray(pd?.params) ? pd.params.map((p) => `${encodeURIComponent(p.name)}=${encodeURIComponent(p.value ?? '')}`).join('&') : '');
  return {
    url: String(h.request.url ?? ''),
    method: String(h.request.method ?? ''),
    body: String(body),
    time: Date.parse(h.startedDateTime),
    status: h.response?.status ?? null,
  };
}

export function parseEntries(entries) {
  const hits = [];
  // Google Ads groups in arrival order (the cap counts the first MERGE_CANDIDATES transports of each, as the recorder does).
  const groups = new Map();
  for (const e of entries) {
    for (const h of parseEntry(e)) {
      const k = adsGroupKey(h);
      const g = k && (groups.get(k) || groups.set(k, {obs: [], hits: []}).get(k));
      if (!g || g.obs.length >= MERGE_CANDIDATES) {
        hits.push(h);
      } else {
        g.obs.push(observation(h));
        g.hits.push(h);
      }
    }
  }
  for (const g of groups.values()) {
    pairTransports(g.obs).forEach((pair, i) => {
      applyPair(g.hits[i], pair);
      hits.push(g.hits[i]);
    });
  }
  hits.sort((a, b) => a.time - b.time);
  hits.forEach((h, i) => {
    h.seq = i + 1;
  });
  return hits;
}
