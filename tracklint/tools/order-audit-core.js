// Order audit core: compares a Shopify orders export (CSV) with a GA4 export of transaction IDs (CSV), order by order.
// Pure functions, no DOM and no network: the web tool and a future app can share it. It reads only the columns it
// needs and ignores the rest of the Shopify export (emails, names, addresses, phones). Order identifiers can still be
// personal data.
// Draft r5 (2-oct-2026) after Codex r1, r2 and r3 (cobros/codex_guia8.md, codex_guia8_r2.md, codex_guia8_r3.md) and an
// independent review (cobros/claude_revisor_guia8_r2.md). It is strict on purpose: what it can't confirm
// is reported as pending, never as matched or correct. Format assumptions to verify with real exports: ASSUMPTION.

// ---------- CSV ----------

// Splits CSV text into rows of cells (RFC 4180 quotes, CRLF, BOM). Lines starting with # before the table are returned
// as comments (GA4 exports start with them). The delimiter (, ; or tab) is taken from the first non-comment line.
// Returns {error: 'malformed_csv'} if a quoted field is never closed.
export function parseCsvText(text) {
  text = String(text ?? '').replace(/^\uFEFF/, '');
  const lines = text.split(/\r?\n/);
  const comments = [];
  let start = 0;
  while (start < lines.length && (lines[start].trim() === '' || lines[start].trim().startsWith('#'))) {
    const comment = lines[start].trim().replace(/^#\s?/, '').trim();
    if (comment) {
      comments.push(comment);
    }
    start++;
  }
  const delimiter = detectDelimiter(lines[start] || '');
  const body = lines.slice(start).join('\n');
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  let closed = false; // a quoted field just ended: only a delimiter, the end of the record or of the file may follow
  let started = false; // the current cell already has unquoted characters
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (quoted) {
      if (ch === '"' && body[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
        closed = true;
      } else {
        cell += ch;
      }
    } else if (ch === delimiter || ch === '\n') {
      row.push(cell);
      cell = '';
      closed = false;
      started = false;
      if (ch === '\n') {
        rows.push(row);
        row = [];
      }
    } else if (closed || ch === '"' && started) {
      return {error: 'malformed_csv'};
    } else if (ch === '"') {
      quoted = true;
    } else {
      cell += ch;
      started = true;
    }
  }
  if (quoted) {
    return {error: 'malformed_csv'};
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return {rows: rows.filter((r) => r.some((c) => c.trim() !== '')), comments, delimiter};
}

function detectDelimiter(line) {
  const count = (d) => line.split(d).length - 1;
  const best = [',', ';', '\t'].map((d) => [d, count(d)]).sort((a, b) => b[1] - a[1])[0];
  return best[1] > 0 ? best[0] : ',';
}

// ---------- Amounts ----------

// Amounts keep the decimal text of the file. Every operation that decides a comparison (sums, the base
// Total - Shipping - Taxes, the tolerance) is exact: the operands are converted to whole numbers of 1e-9 units (BigInt)
// before operating, never through binary floating point. No relative tolerance.
const SCALE = 9;
const UNIT = 10n ** BigInt(SCALE);
// Supported range: amounts, sums and bases below 10^15 currency units in absolute value, at most 9 decimals.
const LIMIT = 10n ** 15n * UNIT;

// A sum or a base outside the supported range: the comparison stops with numeric_overflow, without results.
class NumericOverflow extends Error {}

// Decimal text -> whole number of 1e-9 units, or null if it isn't a plain decimal with at most 9 significant decimals.
function toUnits(s) {
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(String(s ?? '').trim());
  if (!m) {
    return null;
  }
  const frac = m[3] || '';
  if (/[^0]/.test(frac.slice(SCALE))) {
    return null;
  }
  const n = BigInt(m[2]) * UNIT + BigInt(frac.slice(0, SCALE).padEnd(SCALE, '0'));
  return m[1] ? -n : n;
}

function fromUnits(n) {
  const abs = n < 0n ? -n : n;
  const frac = (abs % UNIT).toString().padStart(SCALE, '0').replace(/0+$/, '');
  return `${n < 0n ? '-' : ''}${abs / UNIT}${frac ? `.${frac}` : ''}`;
}

function checked(n) {
  if (n > LIMIT || n < -LIMIT) {
    throw new NumericOverflow();
  }
  return n;
}

// Exact sum and difference of decimal texts (null counts as zero in a sum). Outside the range: NumericOverflow.
const addAmounts = (a, b) => fromUnits(checked(toUnits(a ?? '0') + toUnits(b ?? '0')));
const subtractAmounts = (a, b) => fromUnits(checked(toUnits(a) - toUnits(b)));
const isZeroAmount = (a) => toUnits(a) === 0n;
// Purchase counts: every sum must stay a safe integer.
function addCounts(a, b) {
  const n = a + b;
  if (!Number.isSafeInteger(n)) {
    throw new NumericOverflow();
  }
  return n;
}

// Amounts as Shopify and GA4 write them in CSV: digits with an optional dot and decimals, optionally negative.
// Shopify: checked with a real export (3163.40). GA4 ASSUMPTION: same format; anything else is rejected, never guessed.
// Returns the decimal text as written (trimmed), null for an empty cell, or NaN for an invalid one or one outside the
// supported range or precision.
export function parseAmount(s) {
  const t = String(s ?? '').trim();
  if (t === '') {
    return null;
  }
  const n = toUnits(t);
  return n === null || n > LIMIT || n < -LIMIT ? NaN : t;
}

// A purchase count: a non-negative integer (GA4 may write "3" or "3.0"). NaN otherwise.
function parseCount(s) {
  const t = String(s ?? '').trim();
  if (!/^\d+(\.0+)?$/.test(t)) {
    return NaN;
  }
  const value = Number(t);
  return Number.isSafeInteger(value) ? value : NaN;
}

const norm = (s) => String(s ?? '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
// Identifiers are compared exactly: case, accents and inner spaces are kept.
const idKey = (value) => String(value ?? '');

function columnIndex(header, names) {
  const h = header.map(norm);
  for (const n of names) {
    const i = h.indexOf(norm(n));
    if (i >= 0) {
      return i;
    }
  }
  return -1;
}

// ---------- Shopify ----------

// Column names of the Shopify orders export. Checked with a real export (store/shopify/exportaciones_prueba, 1-oct-2026):
// English headers with the admin in Spanish, and "Cancelled at" (the help page spells "Canceled at"; both are read).
const SHOPIFY_COLUMNS = {
  name: ['Name'],
  id: ['Id'],
  createdAt: ['Created at'],
  currency: ['Currency'],
  subtotal: ['Subtotal'],
  shipping: ['Shipping'],
  taxes: ['Taxes'],
  total: ['Total'],
  discount: ['Discount Amount'],
  refunded: ['Refunded Amount'],
  financialStatus: ['Financial Status'],
  cancelledAt: ['Canceled at', 'Cancelled at'],
  payment: ['Payment Method'],
  source: ['Source'],
};
const AMOUNTS = ['subtotal', 'shipping', 'taxes', 'total', 'discount', 'refunded'];

// Verified fixture: native Shopify export, 1-Oct-2026; 79 columns, 15 item rows,
// 12 orders; English headers with Spanish admin, comma delimiter, no BOM and LF.
// Additional item rows repeat Name and Created at.
// Subtotal already includes the discounts in this fixture.
// Coverage: USD, zero taxes, shopify_draft_order/manual, partial and full refunds,
// and cancellation. Checkout orders, non-zero taxes and foreign-currency checkout
// are not covered by this fixture.
// Groups the export rows into orders (an order with several items takes several rows; its order-level columns are
// filled on the first one). Rows of one order whose order-level values disagree are reported as conflicts and left
// out. Returns {orders, conflicts, warnings} or {error, detail}.
export function readShopifyOrders(text) {
  const csv = parseCsvText(text);
  if (csv.error) {
    return {error: csv.error};
  }
  const {rows} = csv;
  if (!rows.length) {
    return {error: 'empty'};
  }
  const header = rows[0];
  const col = {};
  for (const [k, names] of Object.entries(SHOPIFY_COLUMNS)) {
    col[k] = columnIndex(header, names);
  }
  if (col.name < 0 || col.total < 0) {
    return {error: 'not_shopify'};
  }
  const warnings = [];
  if (col.id < 0) {
    warnings.push('no_id_column');
  }
  if (col.createdAt < 0) {
    warnings.push('no_date_column');
  }
  for (const k of ['currency', 'financialStatus', 'cancelledAt', 'refunded', 'source']) {
    if (col[k] < 0) {
      warnings.push(`no_${k}_column`);
    }
  }
  const byName = new Map();
  let withoutName = 0;
  for (let n = 1; n < rows.length; n++) {
    const r = rows[n];
    if (r.length !== header.length) {
      return {error: 'inconsistent_columns', detail: {file: 'shopify', row: n}};
    }
    const name = idKey(r[col.name]);
    if (!name.trim()) {
      withoutName++;
      continue;
    }
    let o = byName.get(name);
    if (!o) {
      o = {name, rows: 0, values: {}, ids: new Set(), conflict: false};
      byName.set(name, o);
    }
    o.rows++;
    for (const k of Object.keys(SHOPIFY_COLUMNS)) {
      if (k === 'name' || col[k] < 0) {
        continue;
      }
      const v = k === 'id' ? idKey(r[col[k]]) : (r[col[k]] || '').trim();
      if (!v.trim()) {
        continue;
      }
      if (k === 'id') {
        o.ids.add(v);
      }
      if (o.values[k] === undefined) {
        o.values[k] = v;
      } else if (o.values[k] !== v) {
        o.conflict = true;
      }
    }
  }
  if (withoutName) {
    warnings.push('rows_without_name');
  }
  const orders = [];
  const conflicts = [];
  const conflictKeys = [];
  for (const o of byName.values()) {
    if (o.conflict) {
      conflicts.push(o.name);
      conflictKeys.push({name: o.name, ids: [...o.ids]});
      continue;
    }
    const v = o.values;
    const order = {
      name: o.name,
      id: v.id || '',
      createdAt: v.createdAt || '',
      date: dateOf(v.createdAt),
      currency: (v.currency || '').toUpperCase(),
      financialStatus: (v.financialStatus || '').toLowerCase(),
      cancelled: Boolean(v.cancelledAt),
      payment: v.payment || '',
      source: (v.source || '').toLowerCase(),
      rows: o.rows,
    };
    for (const k of AMOUNTS) {
      const a = parseAmount(v[k]);
      if (Number.isNaN(a)) {
        return {error: 'invalid_amount', detail: {file: 'shopify', order: o.name, column: SHOPIFY_COLUMNS[k][0]}};
      }
      order[k] = a;
    }
    orders.push(order);
  }
  return {orders, conflicts, conflictKeys, warnings};
}

// "2026-09-30 18:22:10 -0600" -> "2026-09-30" (the date as the store wrote it, in the offset of the export).
function dateOf(s) {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(s ?? '').trim());
  return m ? m[1] : '';
}

// ---------- GA4 ----------

// Official UI names (EN and ES) and API names. Other metrics (event count, total revenue) are not accepted.
const GA4_COLUMNS = {
  id: ['Transaction ID', 'ID de transacción', 'transactionId'],
  purchases: ['Ecommerce purchases', 'Compras en comercio electrónico', 'Compras de comercio electrónico',
    'ecommercePurchases'],
  revenue: ['Purchase revenue', 'Ingresos derivados de las compras', 'Ingresos por compras', 'purchaseRevenue'],
};
// ASSUMPTION: GA4 writes a missing transaction ID as "(not set)" and aggregated values as "(other)" (compared without
// case); a totals row may be empty or labelled. A labelled totals row is set apart, never matched.
const NOT_SET = new Set(['(not set)']);
const OTHER = new Set(['(other)']);
const TOTAL_LABELS = new Set(['total', 'totals', 'grand total', 'totales', 'total general', 'suma total']);

// Accepts only the export this tool asks for: Transaction ID with Ecommerce purchases (and optionally Purchase
// revenue), one row per ID, no other dimensions or segments. Returns {transactions: Map(id -> {id, purchases,
// revenue}), notSet, aggregated, unidentifiable, range, warnings} or {error, detail}.
export function readGa4Transactions(text) {
  try {
    return readGa4(text);
  } catch (e) {
    if (e instanceof NumericOverflow) {
      return {error: 'numeric_overflow'};
    }
    throw e;
  }
}

function readGa4(text) {
  const csv = parseCsvText(text);
  if (csv.error) {
    return {error: csv.error};
  }
  const {rows, comments} = csv;
  const headerAt = rows.findIndex((r) => columnIndex(r, GA4_COLUMNS.id) >= 0);
  if (headerAt < 0) {
    return {error: 'no_transaction_id'};
  }
  const header = rows[headerAt];
  const col = {};
  for (const [k, names] of Object.entries(GA4_COLUMNS)) {
    col[k] = columnIndex(header, names);
  }
  if (col.purchases < 0) {
    return {error: 'no_purchases_column'};
  }
  const known = new Set(Object.values(col).filter((i) => i >= 0));
  if (header.some((h, i) => !known.has(i) && h.trim() !== '')) {
    return {error: 'extra_columns'};
  }
  const warnings = [];
  if (col.revenue < 0) {
    warnings.push('no_revenue_column');
  }
  const transactions = new Map();
  const bucket = () => ({purchases: 0, revenue: '0', rows: 0});
  const notSet = bucket();
  const aggregated = bucket();
  const unidentifiable = bucket();
  let totals = null;
  for (let n = headerAt + 1; n < rows.length; n++) {
    const r = rows[n];
    // Explorations write their totals as the first row under the header, without an ID and with one extra cell that
    // holds the label (",4,5619.76,Total" in a real export of 3-Oct-2026). It is set apart and used below to check
    // that no rows are missing from the export. Any other row with an extra cell is still an error.
    if (n === headerAt + 1 && r.length === header.length + 1 && r[col.id].trim() === ''
      && TOTAL_LABELS.has(r[r.length - 1].trim().toLowerCase())
      && r.slice(0, -1).every((v, i) => known.has(i) || v.trim() === '')) {
      const purchases = parseCount(r[col.purchases]);
      const revenue = col.revenue >= 0 ? parseAmount(r[col.revenue]) : null;
      if (Number.isNaN(purchases)) {
        return {error: 'invalid_purchases', detail: {file: 'ga4', row: n - headerAt}};
      }
      if (Number.isNaN(revenue) || (col.revenue >= 0 && revenue === null)) {
        return {error: 'invalid_amount', detail: {file: 'ga4', row: n - headerAt}};
      }
      totals = {purchases, revenue};
      continue;
    }
    if (r.length !== header.length) {
      return {error: 'inconsistent_columns', detail: {file: 'ga4', row: n - headerAt}};
    }
    if (r.some((v, i) => !known.has(i) && v.trim() !== '')) {
      return {error: 'extra_columns'};
    }
    const raw = idKey(r[col.id]);
    const purchases = parseCount(r[col.purchases]);
    const revenue = col.revenue >= 0 ? parseAmount(r[col.revenue]) : null;
    if (Number.isNaN(purchases)) {
      return {error: 'invalid_purchases', detail: {file: 'ga4', row: n - headerAt}};
    }
    if (Number.isNaN(revenue) || (col.revenue >= 0 && revenue === null)) {
      return {error: 'invalid_amount', detail: {file: 'ga4', row: n - headerAt}};
    }
    const add = (b) => {
      b.purchases = addCounts(b.purchases, purchases);
      b.revenue = addAmounts(b.revenue, revenue);
      b.rows++;
    };
    const marker = raw.trim().toLowerCase();
    if (marker === '' || TOTAL_LABELS.has(marker)) {
      add(unidentifiable); // a totals row or a row without an ID: never matched, never dropped silently
    } else if (NOT_SET.has(marker)) {
      add(notSet);
    } else if (OTHER.has(marker)) {
      add(aggregated);
    } else if (transactions.has(raw)) {
      return {error: 'repeated_id_rows', detail: {id: raw}};
    } else {
      transactions.set(raw, {id: raw, purchases, revenue});
    }
  }
  if (!transactions.size && !notSet.rows && !aggregated.rows) {
    warnings.push('no_ga4_transactions');
  }
  // Compare the sum of all row buckets with the declared totals.
  // A mismatch keeps the comparison pending; it does not establish the cause.
  if (totals) {
    let purchases = 0;
    let revenue = '0';
    for (const b of [...transactions.values(), notSet, aggregated, unidentifiable]) {
      purchases = addCounts(purchases, b.purchases);
      revenue = addAmounts(revenue, b.revenue);
    }
    if (purchases !== totals.purchases || (totals.revenue !== null && !isZeroAmount(subtractAmounts(revenue, totals.revenue)))) {
      warnings.push('ga4_totals_mismatch');
    }
  }
  return {transactions, notSet, aggregated, unidentifiable, totals, range: rangeOf(comments), warnings};
}

// The date range in the comment lines of a GA4 export: "20260905-20261002" on its own line, as a real exploration
// export wrote it on 3-Oct-2026 (Spanish interface), or "Start date: 20260901" / "End date: 20260930" (ASSUMPTION:
// that wording, also in Spanish). Without them the date range is unknown.
function rangeOf(comments) {
  for (const c of comments) {
    const m = /^(\d{4})(\d{2})(\d{2})-(\d{4})(\d{2})(\d{2})$/.exec(c.trim());
    if (m) {
      return {start: `${m[1]}-${m[2]}-${m[3]}`, end: `${m[4]}-${m[5]}-${m[6]}`};
    }
  }
  const find = (re) => {
    for (const c of comments) {
      const m = re.exec(c);
      if (m) {
        return `${m[1]}-${m[2]}-${m[3]}`;
      }
    }
    return null;
  };
  const start = find(/(?:start date|fecha de inicio)\s*:\s*(\d{4})-?(\d{2})-?(\d{2})/i);
  const end = find(/(?:end date|fecha de finalizaci[oó]n|fecha de fin)\s*:\s*(\d{4})-?(\d{2})-?(\d{2})/i);
  return start && end ? {start, end} : null;
}

// ---------- Matching ----------

// Exact identifier formats supported by this matcher: order name, number without "#",
// order ID and GraphQL order ID. These are candidate formats, not evidence of what a
// particular integration sends. Seen on 2-Oct-2026 in the browser requests of 5 checkout
// purchases (development store, Google & YouTube app): ep.transaction_id was the numeric
// order ID (the export's "Id"), and value was the export's Subtotal (after order
// discounts, without shipping and taxes). ASSUMPTION until the GA4 export of those
// purchases is inspected: GA4 exports the same ID. Custom prefixes or suffixes are not removed.
function idCandidates(order) {
  const out = [{key: order.name, format: 'name'}];
  if (order.name.startsWith('#') && order.name.length > 1) {
    out.push({key: order.name.slice(1), format: 'number'});
  }
  if (order.id) {
    out.push({key: order.id, format: 'id'}, {key: `gid://shopify/Order/${order.id}`, format: 'gid'});
  }
  return out;
}

// Amount bases an order can be compared on. Each needs all its fields; a missing field makes it null.
export const BASES = {
  subtotal: (o) => o.subtotal,
  total: (o) => o.total,
  total_without_shipping_tax: (o) => (o.total === null || o.shipping === null || o.taxes === null
    ? null : subtractAmounts(subtractAmounts(o.total, o.shipping), o.taxes)),
};

// Half of the currency's minor unit (ISO 4217): amounts closer than this are equal once rounded.
const DECIMALS = {BIF: 0, CLP: 0, DJF: 0, GNF: 0, ISK: 0, JPY: 0, KMF: 0, KRW: 0, PYG: 0, RWF: 0, UGX: 0, UYI: 0,
  VND: 0, VUV: 0, XAF: 0, XOF: 0, XPF: 0, BHD: 3, IQD: 3, JOD: 3, KWD: 3, LYD: 3, OMR: 3, TND: 3, CLF: 4, UYW: 4};
// As decimal text: '0.005' for USD, '0.5' for JPY, '0.0005' for KWD.
export const tolerance = (currency) => fromUnits(5n * 10n ** BigInt(SCALE - 1 - (DECIMALS[currency] ?? 2)));
// Exact: |a - b| <= tol on whole 1e-9 units, for any size within the supported range (10000000 vs 10000000.005 USD is
// within; 10000000 vs 10000000.006 USD and 1.001 vs 1.002 KWD are not). Accepts decimal texts or numbers (their
// shortest decimal text). An operand that isn't a supported decimal is never "within".
export function withinTolerance(a, b, tol) {
  const [x, y, t] = [a, b, tol].map((v) => toUnits(String(v)));
  if (x === null || y === null || t === null) {
    return false;
  }
  const d = x - y;
  return (d < 0n ? -d : d) <= t;
}

// Compares the orders with the GA4 transactions.
// options.today ("YYYY-MM-DD") enables the "recent data" warning.
// options.sources: the order sources to compare (null = all). options.excludeCancelled (default true).
// options.currency: the GA4 property's reporting currency; options.basis: a key of BASES. Amounts are compared only
// when both are given, and only for orders in that currency without refunds.
// options.scopeConfirmed: the person confirmed the period, time zones, GA4 coverage and eligible orders; without it the
// result can't be complete.
// A sum or base outside the supported range returns {error: 'numeric_overflow'} and no results.
export function auditOrders(shopify, ga4, options = {}) {
  try {
    return audit(shopify, ga4, options);
  } catch (e) {
    if (e instanceof NumericOverflow) {
      return {error: 'numeric_overflow'};
    }
    throw e;
  }
}

function audit(shopify, ga4, options) {
  const excludeCancelled = options.excludeCancelled !== false;
  const sources = options.sources ? new Set(options.sources) : null;
  const range = ga4.range;
  const excluded = [];
  const eligible = new Set();
  for (const o of shopify.orders) {
    let reason = null;
    if (sources && !sources.has(o.source)) {
      reason = 'source';
    } else if (excludeCancelled && o.cancelled) {
      reason = 'cancelled';
    } else if (range && !o.date) {
      reason = 'no_date';
    } else if (range && (o.date < range.start || o.date > range.end)) {
      reason = 'outside_range';
    }
    if (reason) {
      excluded.push({order: o, reason});
    } else {
      eligible.add(o);
    }
  }

  // Index every order (eligible or not), so an ID that matches an excluded order is not reported as unknown.
  const index = new Map();
  for (const o of shopify.orders) {
    for (const c of idCandidates(o)) {
      if (!index.has(c.key)) {
        index.set(c.key, []);
      }
      const entries = index.get(c.key);
      if (!entries.some((x) => x.order === o)) {
        entries.push({order: o, format: c.format});
      }
    }
  }
  // Keys of orders set aside because their rows disagree: a GA4 ID that points to them is not "unknown".
  // Each key keeps the set of set-aside order names; two or more distinct candidates make the ID ambiguous.
  const setAside = new Map();
  for (const c of shopify.conflictKeys || []) {
    const keys = [c.name, ...(c.name.startsWith('#') && c.name.length > 1 ? [c.name.slice(1)] : []), ...c.ids,
      ...c.ids.map((id) => `gid://shopify/Order/${id}`)];
    for (const k of keys) {
      if (!setAside.has(k)) {
        setAside.set(k, new Set());
      }
      setAside.get(k).add(c.name);
    }
  }
  const perOrder = new Map(shopify.orders.map((o) => [o, []]));
  const onlyInGa4 = [];
  const ambiguous = [];
  const zeroPurchases = [];
  const matchedExcluded = [];
  const unresolvedOrders = new Set();
  for (const t of ga4.transactions.values()) {
    const hits = index.get(t.id) || [];
    const aside = [...(setAside.get(t.id) || [])];
    const candidates = hits.length + aside.length;
    if (t.purchases === 0) {
      zeroPurchases.push({transaction: t, orders: [...hits.map((h) => h.order.name), ...aside]});
    } else if (candidates === 1 && aside.length === 1) {
      matchedExcluded.push({order: {name: aside[0]}, ids: [t.id], reason: 'conflict'});
    } else if (candidates === 0) {
      onlyInGa4.push(t);
    } else if (candidates > 1) {
      ambiguous.push({transaction: t, orders: [...hits.map((h) => h.order.name), ...aside]});
      for (const h of hits) {
        unresolvedOrders.add(h.order);
      }
    } else {
      perOrder.get(hits[0].order).push({transaction: t, format: hits[0].format});
    }
  }

  const matched = [];
  const missing = [];
  const duplicates = [];
  const unresolvedLinks = [];
  const amountDiffs = [];
  const notComparable = [];
  const formats = {};
  const observed = Object.fromEntries(Object.keys(BASES).map((k) => [k, 0]));
  let observable = 0;
  const missingColumns = (shopify.warnings || [])
    .filter((w) => /^no_(currency|financialStatus|cancelledAt|refunded|source)_column$/.test(w));
  const refundUnknown = missingColumns.includes('no_refunded_column') || missingColumns.includes('no_financialStatus_column');
  const compareAmounts = Boolean(options.currency && options.basis && BASES[options.basis]
    && !ga4.warnings.includes('no_revenue_column') && !missingColumns.includes('no_currency_column'));
  for (const o of shopify.orders) {
    const links = perOrder.get(o);
    if (!eligible.has(o)) {
      if (links.length) {
        matchedExcluded.push({order: o, ids: links.map((l) => l.transaction.id),
          reason: excluded.find((e) => e.order === o).reason});
      }
      continue;
    }
    if (unresolvedOrders.has(o)) {
      if (links.length) {
        unresolvedLinks.push({order: o, ids: links.map((l) => l.transaction.id),
          purchases: links.reduce((n, l) => addCounts(n, l.transaction.purchases), 0)});
      }
      continue;
    }
    if (!links.length) {
      missing.push(o);
      continue;
    }
    for (const l of links) {
      formats[l.format] = (formats[l.format] || 0) + 1;
    }
    const purchases = links.reduce((n, l) => addCounts(n, l.transaction.purchases), 0);
    const ids = links.map((l) => l.transaction.id);
    const revenue = links.every((l) => l.transaction.revenue === null) ? null
      : links.length === 1 ? links[0].transaction.revenue
        : links.reduce((n, l) => addAmounts(n, l.transaction.revenue), '0');
    const entry = {order: o, ids, formats: links.map((l) => l.format), purchases, revenue};
    if (purchases > 1 || links.length > 1) {
      duplicates.push({...entry, kind: links.length > 1 ? 'several_ids' : 'same_id'});
      continue;
    }
    matched.push(entry);
    if (revenue === null) {
      if (compareAmounts) {
        notComparable.push({...entry, reason: 'missing_fields'});
      }
      continue;
    }
    // Numerical fits are observations only. They do not establish the correct revenue basis.
    observable++;
    for (const [k, f] of Object.entries(BASES)) {
      const v = f(o);
      if (v !== null && withinTolerance(revenue, v, tolerance(o.currency))) {
        observed[k]++;
      }
    }
    // Amount differences require a confirmed currency, amount basis and comparable refund period.
    if (!compareAmounts) {
      continue;
    }
    const basisValue = BASES[options.basis](o);
    let reason = null;
    if (o.currency !== options.currency) {
      reason = 'currency';
    } else if (refundUnknown || o.refunded === null || !o.financialStatus || !isZeroAmount(o.refunded)
      || /refund/.test(o.financialStatus)) {
      reason = 'refund';
    } else if (basisValue === null) {
      reason = 'missing_fields';
    }
    if (reason) {
      notComparable.push({...entry, reason});
    } else if (!withinTolerance(revenue, basisValue, tolerance(options.currency))) {
      amountDiffs.push({...entry, expected: basisValue, basis: options.basis, currency: options.currency});
    }
  }

  const unresolvedEligible = [...unresolvedOrders].filter((o) => eligible.has(o)).length;
  const resolvedEligible = [...eligible].filter((o) => !unresolvedOrders.has(o));
  const counts = {
    orders: shopify.orders.length,
    eligible: eligible.size,
    excluded: excluded.length,
    conflicts: (shopify.conflicts || []).length,
    ga4Ids: ga4.transactions.size,
    matched: matched.length,
    missing: missing.length,
    duplicates: duplicates.length,
    onlyInGa4: onlyInGa4.length,
    ambiguous: ambiguous.length,
    unresolvedOrders: unresolvedEligible,
    unresolvedLinks: unresolvedLinks.length,
    zeroPurchases: zeroPurchases.length,
    matchedExcluded: matchedExcluded.length,
    amountDiffs: amountDiffs.length,
    notComparable: notComparable.length,
    notSetPurchases: ga4.notSet.purchases,
    aggregatedPurchases: ga4.aggregated.purchases,
    unidentifiableRows: ga4.unidentifiable.rows,
  };
  const recent = Boolean(options.today && range && daysBetween(range.end, options.today) < 2);
  // complete: every check could run on these files; clean: complete and nothing to review.
  const pending = !compareAmounts || counts.notComparable || counts.ambiguous || counts.zeroPurchases
    || counts.notSetPurchases || counts.aggregatedPurchases || counts.unidentifiableRows || counts.conflicts
    || !range || recent || missingColumns.length > 0 || counts.unresolvedLinks
    || ga4.notSet.rows > 0 || ga4.aggregated.rows > 0 || excluded.some((e) => e.reason === 'no_date')
    || options.scopeConfirmed !== true
    || ga4.warnings.includes('no_ga4_transactions') || ga4.warnings.includes('ga4_totals_mismatch')
    || (shopify.warnings || []).includes('rows_without_name');
  const discrepancies = counts.missing || counts.duplicates || counts.onlyInGa4 || counts.amountDiffs
    || counts.matchedExcluded;
  const status = eligible.size - unresolvedEligible <= 0 || ga4.warnings.includes('no_ga4_transactions')
    ? 'insufficient' : pending ? 'partial' : 'complete';
  const result = {
    status,
    clean: status === 'complete' && !discrepancies,
    counts,
    compareAmounts,
    matched, missing, duplicates, onlyInGa4, ambiguous, unresolvedLinks, zeroPurchases, matchedExcluded, amountDiffs,
    notComparable, missingColumns,
    excluded,
    conflicts: shopify.conflicts || [],
    ga4Buckets: {notSet: ga4.notSet, aggregated: ga4.aggregated, unidentifiable: ga4.unidentifiable},
    formats,
    observedBases: {observable, fits: observed},
    breakdown: {
      source: breakdown(resolvedEligible, missing, (o) => o.source || '(empty)'),
      payment: breakdown(resolvedEligible, missing, (o) => o.payment || '(empty)'),
      date: breakdown(resolvedEligible, missing, (o) => o.date || '(empty)'),
    },
    signals: [],
  };
  result.signals = signals(result, ga4, {recent});
  return result;
}

function breakdown(all, missing, keyOf) {
  const m = new Map();
  for (const o of all) {
    const k = keyOf(o);
    if (!m.has(k)) {
      m.set(k, {key: k, orders: 0, missing: 0});
    }
    m.get(k).orders++;
  }
  for (const o of missing) {
    m.get(keyOf(o)).missing++;
  }
  return [...m.values()].sort((a, b) => b.missing - a.missing || b.orders - a.orders);
}

// Observations worth investigating. They point to where to look; none of them proves a cause.
function signals(r, ga4, {recent}) {
  const out = [];
  const c = r.counts;
  const denominator = c.eligible - c.unresolvedOrders;
  const rate = denominator ? c.missing / denominator : 0;
  if (recent) {
    out.push({code: 'recent_data', end: ga4.range.end});
  }
  if (!ga4.range) {
    out.push({code: 'unknown_range'});
  }
  const outside = r.excluded.filter((e) => e.reason === 'outside_range').length;
  if (outside) {
    out.push({code: 'orders_outside_range', count: outside, range: ga4.range});
  }
  if (ga4.range) {
    const edge = r.missing.filter((o) => o.date === ga4.range.start || o.date === ga4.range.end);
    if (edge.length) {
      out.push({code: 'missing_at_range_edges', count: edge.length});
    }
  }
  for (const dim of ['source', 'payment']) {
    for (const g of r.breakdown[dim]) {
      // A composite payment string (several methods) can't be attributed to one method.
      if (dim === 'payment' && /[,+]/.test(g.key)) {
        continue;
      }
      const gRate = g.orders ? g.missing / g.orders : 0;
      if (g.orders >= 5 && g.missing >= 3 && gRate >= 0.5 && gRate >= 2 * rate) {
        out.push({code: `missing_by_${dim}`, key: g.key, orders: g.orders, missing: g.missing});
      }
    }
  }
  const since = missingSince(r.breakdown.date);
  if (since) {
    out.push({code: 'missing_since_date', ...since});
  }
  const several = r.duplicates.filter((d) => d.kind === 'several_ids');
  if (several.length) {
    out.push({code: 'several_ids_per_order', count: several.length, formats: [...new Set(several.flatMap((d) => d.formats))]});
  }
  const same = r.duplicates.filter((d) => d.kind === 'same_id');
  if (same.length) {
    out.push({code: 'repeated_transaction_id', count: same.length});
  }
  if (Object.keys(r.formats).length > 1) {
    out.push({code: 'mixed_id_formats', formats: r.formats});
  }
  if (c.notSetPurchases) {
    out.push({code: 'purchases_without_id', purchases: c.notSetPurchases});
  }
  if (c.aggregatedPurchases) {
    out.push({code: 'aggregated_rows', purchases: c.aggregatedPurchases});
  }
  if (c.unidentifiableRows) {
    out.push({code: 'rows_without_id', rows: c.unidentifiableRows});
  }
  if (c.ambiguous) {
    out.push({code: 'ambiguous_ids', count: c.ambiguous});
  }
  if (c.conflicts) {
    out.push({code: 'conflicting_order_rows', count: c.conflicts});
  }
  if (c.zeroPurchases) {
    out.push({code: 'ids_without_purchases', count: c.zeroPurchases});
  }
  if (c.matchedExcluded) {
    out.push({code: 'matches_excluded_orders', count: c.matchedExcluded});
  }
  if (!r.compareAmounts) {
    const fits = Object.entries(r.observedBases.fits).filter(([, n]) => n).sort((a, b) => b[1] - a[1]);
    out.push({code: 'amounts_not_compared', observable: r.observedBases.observable, fits});
  }
  if (c.notComparable) {
    out.push({code: 'amounts_not_comparable', count: c.notComparable});
  }
  const currencies = new Set([...r.matched.map((e) => e.order), ...r.missing].map((o) => o.currency).filter(Boolean));
  if (currencies.size > 1) {
    out.push({code: 'several_currencies', currencies: [...currencies]});
  }
  return out;
}

// The date that best splits "(almost) none missing before" from "(almost) all missing from then on". Needs at least
// five orders on each side; it is an observation, not a cause.
function missingSince(byDate) {
  const days = byDate.filter((d) => d.key !== '(empty)').sort((a, b) => (a.key < b.key ? -1 : 1));
  let best = null;
  for (let i = 1; i < days.length; i++) {
    const before = days.slice(0, i).reduce((s, d) => ({o: s.o + d.orders, m: s.m + d.missing}), {o: 0, m: 0});
    const after = days.slice(i).reduce((s, d) => ({o: s.o + d.orders, m: s.m + d.missing}), {o: 0, m: 0});
    const score = after.m / after.o - before.m / before.o;
    if (before.o >= 5 && after.o >= 5 && before.m / before.o <= 0.2 && after.m / after.o >= 0.8
        && (!best || score > best.score)) {
      best = {date: days[i].key, before, after, score};
    }
  }
  if (best) {
    delete best.score;
  }
  return best;
}

function daysBetween(a, b) {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
}

// ---------- Export ----------

// A cell that a spreadsheet would read as a formula gets a leading apostrophe (same rule as the panel's CSV export).
export function csvCell(v) {
  let s = String(v ?? '');
  if (/^[\t\r\n]|^\s*[=+\-@]/.test(s)) {
    s = `'${s}`;
  }
  return `"${s.replace(/"/g, '""')}"`;
}

const jsonList = (a) => (a && a.length ? JSON.stringify(a) : '');

// Every record that needs review, with its reason. labels: column names, group names and reason_* texts; sep: , or ;
// note: optional first lines (for example, that the data is fictional, the status, the settings and pending checks).
export function resultCsv(r, labels, sep = ',', note = '') {
  const cols = ['col_group', 'col_reason', 'col_order', 'col_ga4_ids', 'col_candidates', 'col_purchases', 'col_revenue',
    'col_expected', 'col_total', 'col_subtotal', 'col_currency', 'col_basis', 'col_date', 'col_source', 'col_payment'];
  const lines = [];
  for (const n of [].concat(note || [])) {
    lines.push(csvCell(n));
  }
  lines.push(cols.map((c) => csvCell(labels[c])).join(sep));
  const add = (group, f) => lines.push([labels[group], f.reason ? labels[`reason_${f.reason}`] || f.reason : '',
    f.order?.name ?? '', jsonList(f.ids), jsonList(f.candidates), f.purchases ?? '', f.revenue ?? '', f.expected ?? '',
    f.order?.total ?? '', f.order?.subtotal ?? '', f.order?.currency ?? f.currency ?? '',
    f.basis ? labels[`basis_${f.basis}`] || f.basis : '', f.order?.date ?? '', f.order?.source ?? '',
    f.order?.payment ?? ''].map(csvCell).join(sep));
  for (const o of r.missing) add('missing', {order: o});
  for (const d of r.duplicates) add('duplicates', d);
  for (const d of r.amountDiffs) add('amountDiffs', d);
  for (const d of r.notComparable) add('notComparable', d);
  for (const t of r.onlyInGa4) add('onlyInGa4', {ids: [t.id], purchases: t.purchases, revenue: t.revenue});
  for (const u of r.unresolvedLinks) add('unresolvedLinks', u);
  for (const a of r.ambiguous) {
    add('ambiguous', {ids: [a.transaction.id], candidates: a.orders, purchases: a.transaction.purchases,
      revenue: a.transaction.revenue});
  }
  for (const z of r.zeroPurchases) {
    add('zeroPurchases', {ids: [z.transaction.id], candidates: z.orders, purchases: 0, revenue: z.transaction.revenue});
  }
  for (const m of r.matchedExcluded) add('matchedExcluded', m);
  for (const name of r.conflicts) add('conflicts', {order: {name}});
  for (const [k, b] of Object.entries(r.ga4Buckets)) {
    if (b.rows) add(k, {purchases: b.purchases, revenue: b.revenue});
  }
  for (const e of r.excluded) add('excluded', e);
  return lines.join('\r\n');
}
