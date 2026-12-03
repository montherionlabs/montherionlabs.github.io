// Copied from extension/core/consent.js by build_tools.py: do not edit here.
// Consent Mode decoding (gcs / gcd on GA4 requests) and a consent timeline built from the page.
// gcd letters (default command x update command), per Gianluca Campo's reverse engineering, checked against real
// gtag.js captures in tests/fixtures: default denied + update granted is sent as "r".
const GCD = {
  l: {state: 'not_set', how: 'no default, no update'},
  m: {state: 'denied', how: 'no default, update denied'},
  n: {state: 'granted', how: 'no default, update granted'},
  p: {state: 'denied', how: 'default denied, no update'},
  q: {state: 'denied', how: 'default denied, update denied'},
  r: {state: 'granted', how: 'default denied, update granted'},
  t: {state: 'granted', how: 'default granted, no update'},
  u: {state: 'denied', how: 'default granted, update denied'},
  v: {state: 'granted', how: 'default granted, update granted'},
};
export const TYPES = ['ad_storage', 'analytics_storage', 'ad_user_data', 'ad_personalization'];

export function decodeGcd(gcd) {
  if (typeof gcd !== 'string' || gcd.length < 9) {
    return null;
  }
  const out = {};
  TYPES.forEach((t, i) => {
    const ch = gcd[2 + 2 * i];
    out[t] = GCD[ch] ? {...GCD[ch], code: ch} : {state: 'unknown', how: `unknown code "${ch}"`, code: ch};
  });
  return out;
}

export function decodeGcs(gcs) {
  const m = /^G1([01])([01])$/.exec(gcs || '');
  if (!m) {
    return null;
  }
  return {ad_storage: m[1] === '1' ? 'granted' : 'denied', analytics_storage: m[2] === '1' ? 'granted' : 'denied'};
}

// Consent state carried by a GA4 hit. gcs is authoritative for the two storage types; gcd adds the v2 signals.
export function consentFromGa4(gcs, gcd) {
  const d = decodeGcd(gcd);
  const s = decodeGcs(gcs);
  if (!d && !s) {
    return null;
  }
  const state = {};
  for (const t of TYPES) {
    state[t] = s?.[t] || d?.[t]?.state || 'not_set';
  }
  return {state, gcs: gcs || null, gcd: gcd || null, detail: d};
}

// Page-side consent timeline. Each change: {time, state: {type: 'granted'|'denied'}, source, exact, ...}.
//  - exact: false when we only know the change happened at or before `time` (seen by polling, not by the hook).
//  - pageStart + seenAt: a default command already in the dataLayer at the first check of a page is dated to the page
//    start (Google requires defaults before any tag), but it was only confirmed at `seenAt`.
//  - region: a default limited to some regions. Which region applies depends on the visitor, so it is shown but not
//    applied; the effective state comes from Google's tag (source 'google_tag') when available.
//  - reset: a new document started; consent from the previous page no longer applies.
export class ConsentTimeline {
  constructor() {
    this.changes = [];
  }

  add(change) {
    this.addMany([change]);
  }

  // One sort per batch, not per change: a page that reports many changes at once cannot make this quadratic.
  addMany(list) {
    if (!list.length) {
      return;
    }
    this.changes.push(...list);
    // Same millisecond: a page reset first, then the order in which the page's changes were seen (a revocation right
    // after a grant must stay after it).
    this.changes.sort((a, b) => a.time - b.time || (b.reset ? 1 : 0) - (a.reset ? 1 : 0) || (a.order ?? 0) - (b.order ?? 0));
    this.index = null;
  }

  get known() {
    return this.built().known;
  }

  // Built once per batch of changes, not once per request: the state (and which change set each type) after every
  // change, in time order. Thousands of requests against thousands of changes then cost a binary search each.
  built() {
    if (this.index) {
      return this.index;
    }
    const list = this.changes.filter((c) => !c.region);
    const states = [];
    const froms = [];
    let state = null;
    let from = {};
    for (const c of list) {
      if (c.reset) {
        state = null;
      } else {
        state = {...(state || {}), ...c.state};
        from = {...from};
        for (const k of Object.keys(c.state)) {
          from[k] = c;
        }
      }
      states.push(state);
      froms.push(from);
    }
    this.index = {list, states, froms, known: list.some((c) => !c.reset)};
    return this.index;
  }

  // State in force when a request was sent at `time`: {state, near, assumed}.
  // `near`: changes seen by polling shortly after the request; they may have happened before it.
  // `assumed`: consent types whose value comes from a page-start default not yet confirmed at `time`.
  stateAt(time, pollWindowMs = 0) {
    const {list, states, froms} = this.built();
    // The changes are in time order: those at or before `time` are the first `n`.
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (list[mid].time <= time) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    const n = lo;
    const state = n && states[n - 1] ? {...states[n - 1]} : null;
    const from = n ? froms[n - 1] : {};
    const near = [];
    for (let i = n; i < list.length; i++) {
      const c = list[i];
      // A reset starts the next page (its changes cannot have applied to this request); past the window, so are all
      // the later ones.
      if (c.reset || !(c.time - time <= pollWindowMs)) {
        break;
      }
      if (!c.exact) {
        near.push(c);
      }
    }
    const assumed = new Set(Object.keys(state || {}).filter((k) => from[k]?.pageStart && from[k].seenAt > time));
    return {state, near, assumed};
  }
}

// dataLayer consent commands look like Arguments objects: {0: 'consent', 1: 'default'|'update', 2: {...}}.
export function consentCommand(entry) {
  if (!entry || typeof entry !== 'object') {
    return null;
  }
  if (entry[0] === 'consent' && (entry[1] === 'default' || entry[1] === 'update') && entry[2] && typeof entry[2] === 'object') {
    const state = {};
    for (const t of TYPES) {
      if (entry[2][t] === 'granted' || entry[2][t] === 'denied') {
        state[t] = entry[2][t];
      }
    }
    return Object.keys(state).length ? {kind: entry[1], state} : null;
  }
  return null;
}
