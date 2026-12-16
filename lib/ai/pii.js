// Phase 1.1 Section D2: the one PII detector, used for free-text masking (D1),
// log masking (D3) and error messages. Migration 0008_privacy.sql carries an
// SQL copy for the one-off clean-up of old log rows; a test keeps the two equal
// (tests/fixtures/pii-cases.json).
//
// Rules (frozen spec v1.1, D2):
//   - Social and chat links (linkedin.com, x.com, twitter.com, facebook.com,
//     fb.com, instagram.com, tiktok.com, wa.me) -> "[social link hidden]"
//   - Emails -> first character, ***, @domain           ada.obi@kanu.ng -> a***@kanu.ng
//   - 9 or more digits, optionally after + or 00, with spaces, dots, dashes or
//     brackets between them -> ******* + last 3 digits  +234 803 123 4567 -> *******567
//     (a run longer than 15 digits is masked too: the rule errs toward privacy)
//   - Never masked: dates and times, money (after a currency code or symbol, or
//     written with thousands separators), runs shorter than 9 digits.
// Masking is idempotent: masking a masked text changes nothing.

const SOCIAL_RE = /(?<![A-Za-z0-9_.@-])(?:https?:\/\/)?(?:www\.|m\.|mobile\.)?(?:linkedin\.com|x\.com|twitter\.com|facebook\.com|fb\.com|instagram\.com|tiktok\.com|wa\.me)(?![A-Za-z0-9-])(?:\/[^\s<>"'()[\]{}]*)?/gi;
const SOCIAL_MASK = '[social link hidden]';

const EMAIL_RE = /(?<![A-Za-z0-9_.+-])([A-Za-z0-9_.+-])[A-Za-z0-9_.+-]*@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)/g;

// Dates, times and money: set aside before looking for phone numbers.
const PROTECT_RE = new RegExp([
  String.raw`\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?`,
  String.raw`\d{1,2}\/\d{1,2}\/\d{2,4}(?:,? \d{1,2}:\d{2}(?::\d{2})?)?`,
  String.raw`\d{1,2}:\d{2}(?::\d{2})?`,
  String.raw`(?:USD|NGN|EUR|GBP|INR|\$|₦|€|£) ?\d[\d,]*(?:\.\d+)?`,
  String.raw`(?<![\d,.])\d{1,3}(?:,\d{3})+(?:\.\d+)?`,
].join('|'), 'g');

const PHONE_RE = /(?<![A-Za-z0-9_])(?:\+|00)?\(?\d(?:[\s.()-]*\d){8,}/g;

const HOLD = '\u0001';
const holdKey = (i) => HOLD + String(i).replace(/[0-9]/g, (d) => 'abcdefghij'[d]) + HOLD;

function maskText(input) {
  if (input == null) return { text: input, matches: 0 };
  let s = String(input);
  if (!s) return { text: s, matches: 0 };
  let matches = 0;
  s = s.replace(SOCIAL_RE, () => { matches++; return SOCIAL_MASK; });
  s = s.replace(EMAIL_RE, (_, first, domain) => { matches++; return first + '***@' + domain; });
  const held = [];
  s = s.replace(PROTECT_RE, (m) => { held.push(m); return holdKey(held.length - 1); });
  s = s.replace(PHONE_RE, (m) => {
    const digits = m.replace(/\D/g, '');
    const lead = m.startsWith('00') ? 2 : 0;
    if (digits.length - lead < 9) return m;
    matches++;
    return '*******' + digits.slice(-3);
  });
  if (held.length) s = s.replace(/\u0001([a-j]+)\u0001/g, (_, k) => held[Number(k.replace(/[a-j]/g, (c) => 'abcdefghij'.indexOf(c)))]);
  return { text: s, matches };
}

// Masks every string inside a JSON-like value (objects, arrays, nested).
function maskValue(v) {
  let matches = 0;
  const walk = (x) => {
    if (typeof x === 'string') { const r = maskText(x); matches += r.matches; return r.text; }
    if (Array.isArray(x)) return x.map(walk);
    if (x && typeof x === 'object') return Object.fromEntries(Object.entries(x).map(([k, val]) => [k, walk(val)]));
    return x;
  };
  return { value: walk(v), matches };
}

const mask = (s) => maskText(s).text;

// D3: server error logs from the AI module carry the error code and a masked
// message only: never a request body, a stack trace or an unmasked value.
function logError(label, err) {
  const code = err && err.code ? String(err.code) : '';
  const msg = mask(err && err.message ? err.message : String(err));
  console.error(label, code ? `[${code}]` : '', msg);
}

module.exports = { maskText, maskValue, mask, logError, SOCIAL_MASK };
