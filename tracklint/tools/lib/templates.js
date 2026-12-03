// Copied from extension/core/templates.js by build_tools.py: do not edit here.
// Ready-made plans, stored as CSV so users can download and edit them.
// Required parameters follow Google's GA4 e-commerce reference, Meta's standard events reference and TikTok's
// standard events. The Google Ads template follows the Google Ads lab: one row per conversion
// action, named by its send_to (AW-ID/LABEL), and the purchase action chosen for the GA4 vs Google Ads comparison.
// The Microsoft Ads template follows the UET lab (prototipos/lab_uet).
// The column names, the platforms, the counts and the rules are the language the parser reads (English); only the
// "note" column is translated. Spanish uses ";" as the separator, which is what Excel expects in Spanish locales.
const HEAD = ['platform', 'event', 'required', 'rules', 'count', 'consent', 'note'];

const NOTES = {
  en: {
    product: 'Product page',
    cart: 'Add to cart',
    checkout: 'Checkout start',
    order: 'Order confirmation',
    orderMeta: 'Order confirmation. Add event_id if you also use the Conversions API',
    everyPage: 'Every page',
    form: 'Form sent',
    formMeta: 'Form sent. Add event_id if you also use the Conversions API',
    orderTiktok: 'Order confirmation (observed with pixel.js 2.2.1: CompletePayment is sent as Purchase). Use a stable event_id for repeated copies of the same purchase',
    orderAds: 'Order confirmation: at least one send of the purchase conversion action. Repeated observations of the same transaction_id are reported separately; deduplication in Google Ads is not confirmed. Replace the ID with its send_to.',
    formAds: 'Form sent: the lead conversion action. Replace the ID with its send_to',
    replaceAds: 'Replace AW-123456789/PURCHASE-LABEL and AW-123456789/LEAD-LABEL with the send_to of your conversion actions (Google Ads > Goals > Conversions)',
    pageUet: 'Every page: the UET tag sends pageLoad by itself (in a single-page app, on each page too if the tag has enableAutoSpaTracking: true). No tag ID: add an id column to use the before/after comparison, which needs one on every row',
    orderUet: "Order confirmation: uetq.push('event', 'purchase', {revenue_value, currency, transaction_id}). Repeats of the same transaction_id are reported separately",
  },
  es: {
    product: 'Página de producto',
    cart: 'Añadir al carrito',
    checkout: 'Inicio del pago',
    order: 'Confirmación del pedido',
    orderMeta: 'Confirmación del pedido. Añade event_id si además usas la API de conversiones',
    everyPage: 'Todas las páginas',
    form: 'Formulario enviado',
    formMeta: 'Formulario enviado. Añade event_id si además usas la API de conversiones',
    orderTiktok: 'Confirmación del pedido (observado con pixel.js 2.2.1: CompletePayment se envía como Purchase). Usa un event_id estable para las copias de una misma compra',
    orderAds: 'Confirmación del pedido: al menos un envío de la acción de compra. Las repeticiones del mismo transaction_id se informan aparte; no se confirma la deduplicación en Google Ads. Sustituye el ID por su send_to.',
    formAds: 'Formulario enviado: la acción de conversión de lead. Sustituye el ID por su send_to',
    replaceAds: 'Sustituye AW-123456789/PURCHASE-LABEL y AW-123456789/LEAD-LABEL por el send_to de tus acciones de conversión (Google Ads > Objetivos > Conversiones)',
    pageUet: 'Todas las páginas: la etiqueta UET envía pageLoad por sí sola (en una aplicación de una sola página, también en cada página si la etiqueta tiene enableAutoSpaTracking: true). Sin ID de etiqueta: añade una columna id para usar la comparación antes/después, que exige uno en cada fila',
    orderUet: "Confirmación del pedido: uetq.push('event', 'purchase', {revenue_value, currency, transaction_id}). Las repeticiones del mismo transaction_id se informan aparte",
  },
};

const ITEM_RULES = 'currency is iso4217; value >= 0; each item has item_id|item_name';

const ecommerceRows = (consent, gaConsent, n) => [
  ['ga4', 'view_item', 'currency;value;items', ITEM_RULES, 'at_least_once', gaConsent, n.product],
  ['ga4', 'add_to_cart', 'currency;value;items', ITEM_RULES, 'at_least_once', gaConsent, n.cart],
  ['ga4', 'begin_checkout', 'currency;value;items', ITEM_RULES, 'at_least_once', gaConsent, n.checkout],
  ['ga4', 'purchase', 'transaction_id;currency;value;items',
    'currency is iso4217; value > 0; each item has item_id|item_name', 'once', gaConsent, n.order],
  ['meta', 'ViewContent', 'content_ids;value;currency', 'currency is iso4217; value >= 0', 'at_least_once', consent, n.product],
  ['meta', 'AddToCart', 'content_ids;value;currency', 'currency is iso4217; value >= 0', 'at_least_once', consent, n.cart],
  ['meta', 'InitiateCheckout', 'value;currency', 'currency is iso4217; value >= 0', 'at_least_once', consent, n.checkout],
  ['meta', 'Purchase', 'value;currency', 'currency is iso4217; value > 0', 'once', consent, n.orderMeta],
];

// TikTok accepts the products as contents or as a single content_id, so neither is required here.
const tiktokRows = (n) => [
  ['tiktok', 'ViewContent', 'value;currency', 'currency is iso4217; value >= 0', 'at_least_once', '', n.product],
  ['tiktok', 'AddToCart', 'value;currency', 'currency is iso4217; value >= 0', 'at_least_once', '', n.cart],
  ['tiktok', 'InitiateCheckout', 'value;currency', 'currency is iso4217; value >= 0', 'at_least_once', '', n.checkout],
  ['tiktok', 'Purchase', 'value;currency', 'currency is iso4217; value > 0', 'once', '', n.orderTiktok],
];

const leadRows = (n) => [
  ['ga4', 'generate_lead', '', 'currency is iso4217; value >= 0', 'once', '', n.form],
  ['meta', 'Lead', '', '', 'once', '', n.formMeta],
];

// Google Ads: every conversion is the event "conversion" and the action is its ID (send_to), so this template has an id
// column. The IDs are placeholders to replace (a line at the top says so); the purchase action is also named in the
// google_ads_purchase line, which chooses the conversions compared with GA4 purchases. Without replacing them the rows
// stay "not observed" and the real actions are listed among the IDs outside the plan.
const ADS_HEAD = ['platform', 'event', 'id', 'required', 'rules', 'count', 'consent', 'note'];
const ADS_PURCHASE = 'AW-123456789/PURCHASE-LABEL';
const ADS_LEAD = 'AW-123456789/LEAD-LABEL';
const googleAdsRows = (n) => [
  ['ga4', 'purchase', '', 'transaction_id;currency;value;items', 'currency is iso4217; value > 0; each item has item_id|item_name', 'once', '', n.order],
  ['google_ads', 'conversion', ADS_PURCHASE, 'transaction_id;value;currency', 'currency is iso4217; value > 0', 'at_least_once', '', n.orderAds],
  ['google_ads', 'conversion', ADS_LEAD, '', '', 'once', '', n.formAds],
];

// Microsoft Advertising UET: the event is the action pushed to uetq, its revenue revenue_value (the reader shows the
// uetq names). No ID column: any UET tag of the page counts (a plan can add one with the tag ID). The purchase is the
// action "purchase" unless a "# microsoft_ads_purchase:" line names others.
const uetRows = (n) => [
  ['ga4', 'purchase', 'transaction_id;currency;value;items', 'currency is iso4217; value > 0; each item has item_id|item_name', 'once', '', n.order],
  ['microsoft_ads', 'pageLoad', '', '', 'at_least_once', '', n.pageUet],
  ['microsoft_ads', 'purchase', 'transaction_id;revenue_value;currency', 'currency is iso4217; revenue_value > 0', 'at_least_once', '', n.orderUet],
];

// A cell is quoted only when it holds the separator, a quote or a line break, as any spreadsheet expects.
function cell(value, delim) {
  const s = String(value ?? '');
  return s.includes(delim) || s.includes('"') || /[\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function toCsv(rows, delim, header = '', head = HEAD) {
  return header + [head, ...rows].map((r) => r.map((c) => cell(c, delim)).join(delim)).join('\n') + '\n';
}

const LANGS = ['en', 'es'];
const byLang = (build) => Object.fromEntries(LANGS.map((l) => [l, build(NOTES[l], l === 'es' ? ';' : ',')]));

export const TEMPLATES = {
  ecommerce: {
    name: {en: 'E-commerce (GA4 + Meta)', es: 'E-commerce (GA4 + Meta)'},
    csv: byLang((n, d) => toCsv(ecommerceRows('', '', n), d)),
  },
  ecommerce_consent: {
    name: {en: 'E-commerce with consent banner (EU)', es: 'E-commerce con banner de cookies (UE)'},
    csv: byLang((n, d) => toCsv(
      [...ecommerceRows('ad_storage', 'analytics_storage', n), ['meta', 'PageView', '', '', 'at_least_once', 'ad_storage', n.everyPage]],
      d, '# consent_mode: advanced\n')),
  },
  tiktok: {
    name: {en: 'E-commerce (TikTok Pixel)', es: 'E-commerce (píxel de TikTok)'},
    csv: byLang((n, d) => toCsv(tiktokRows(n), d)),
  },
  leads: {
    name: {en: 'Lead generation (GA4 + Meta)', es: 'Captación de leads (GA4 + Meta)'},
    csv: byLang((n, d) => toCsv(leadRows(n), d)),
  },
  // The comment line has no ":" (the parser would read "# key: value" as a directive); the directive line follows it.
  google_ads: {
    name: {en: 'E-commerce (GA4 + Google Ads)', es: 'E-commerce (GA4 + Google Ads)'},
    csv: byLang((n, d) => toCsv(googleAdsRows(n), d, `# ${n.replaceAds}\n# google_ads_purchase: ${ADS_PURCHASE}\n`, ADS_HEAD)),
  },
  microsoft_ads: {
    name: {en: 'E-commerce (GA4 + Microsoft Ads UET)', es: 'E-commerce (GA4 + Microsoft Ads UET)'},
    csv: byLang((n, d) => toCsv(uetRows(n), d)),
  },
  // 0.5.1: GA4 alone, the four GA4 rows of the GA4 + Meta template. It is the one suggested for a shop that sends GA4
  // and no Meta, TikTok or UET (core/suggest.js). Last in the list, so the earlier templates keep their places.
  ga4: {
    name: {en: 'E-commerce (GA4)', es: 'E-commerce (GA4)'},
    csv: byLang((n, d) => toCsv(ecommerceRows('', '', n).filter((r) => r[0] === 'ga4'), d)),
  },
};

// The template as CSV in one language; English for anything else.
export function templateCsv(key, lang = 'en') {
  return TEMPLATES[key]?.csv[lang === 'es' ? 'es' : 'en'] ?? '';
}
