// Copied from extension/core/embedded.js by build_tools.py: do not edit here.
// Text from the inspected page that holds a structure: percent-decoding shared by the privacy checks (validate.js), the
// Google Ads reader (parse.js) and the exports (report.js). No other imports, so parse.js does not depend on validate.js.

// Percent-escapes decoded up to three times (double encodings included), one UTF-8 character at a time: every validly
// encoded character is decoded (m%C3%B3vil, a non-breaking space %C2%A0), while a malformed escape (%ZZ) or an invalid
// byte stays as it is instead of stopping the decoding of the whole text. The expression accepts only valid UTF-8
// (no overlong forms, surrogates or code points above U+10FFFF), so decoding a match never throws: a text full of
// invalid sequences (%C0%80 repeated) is left as it is in linear time, without one exception per sequence.
const UTF8_CHAR = /%[0-7][0-9a-f]|%(?:c[2-9a-f]|d[0-9a-f])%[89ab][0-9a-f]|%e0%[ab][0-9a-f]%[89ab][0-9a-f]|%e[1-9a-ce-f](?:%[89ab][0-9a-f]){2}|%ed%[89][0-9a-f]%[89ab][0-9a-f]|%f0%[9ab][0-9a-f](?:%[89ab][0-9a-f]){2}|%f[1-3](?:%[89ab][0-9a-f]){3}|%f4%8[0-9a-f](?:%[89ab][0-9a-f]){2}/gi;
// rounds: how many decoding passes at most (three by default); the exports decode one at a time until they recognise
// a structure (report.js, decodeUntil: Codex, UET r3, point 1).
export function looseDecode(s, rounds = 3) {
  let d = s;
  for (let i = 0; i < rounds && /%[0-9a-f]{2}/i.test(d); i++) {
    d = d.replace(UTF8_CHAR, (c) => {
      try {
        return decodeURIComponent(c);
      } catch {
        return c; // an overlong form or a surrogate
      }
    });
  }
  return d;
}

// A structure inside a value from the page: a JSON object ({") or list anywhere in it, a list being one that starts
// with a string, an object, a list, a number, true, false or null ([", [{, [[, [0, [-1.5, [true, [null: Codex r3), also
// with escaped quotes, URL-encoded once, twice or partly, or with "+" for a space (Codex r2). The text is decoded
// leniently first, so %7B%09%22 counts like {". Each repetition stops at the first character that cannot continue it,
// so the search stays linear. "{{...}}" (an unresolved Tag Manager variable) and "[b]" are not structures; "[10]" is
// taken for one (a JSON list), which hides that text from the exports: the cautious side.
const EMBEDDED = /\{\s*\\*"|\[\s*(?:\\*"|\{|\[|-?\d|true\b|false\b|null\b)/;
export function hasEmbedded(s) {
  return typeof s === 'string' && EMBEDDED.test(looseDecode(s).replace(/\+/g, ' '));
}
