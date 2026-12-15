// Tags, email opt-out and consent: the same fields on pool records and leads.

function cleanTags(v) {
  const list = Array.isArray(v) ? v : String(v == null ? '' : v).split(/[,;]/);
  const seen = new Set();
  const out = [];
  for (const t of list) {
    const s = String(t || '').trim().replace(/\s+/g, ' ').slice(0, 40);
    const k = s.toLowerCase();
    if (s && !seen.has(k)) { seen.add(k); out.push(s); }
    if (out.length >= 20) break;
  }
  return out;
}

function cleanBool(v) {
  if (typeof v === 'string') return /^(1|true|yes|y)$/i.test(v.trim());
  return !!v;
}

function cleanDate(v) {
  const s = String(v == null ? '' : v).trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(new Date(s)) ? s : null;
}

// [tags, email_opt_out, consent_source, consent_date] from a request body;
// on edit, fields the body leaves out keep the existing row's values.
function contactValues(body, existing) {
  const has = (k) => body[k] !== undefined;
  return [
    has('tags') ? cleanTags(body.tags) : (existing ? existing.tags || [] : []),
    has('emailOptOut') ? cleanBool(body.emailOptOut) : (existing ? !!existing.email_opt_out : false),
    has('consentSource') ? String(body.consentSource || '').trim().slice(0, 200) : (existing ? existing.consent_source || '' : ''),
    has('consentDate') ? cleanDate(body.consentDate) : (existing ? existing.consent_date || null : null),
  ];
}

// Country: what the user typed, or, when left blank, the country of the
// phone's dialling code (country_from_phone, migration 0005: local 0...
// numbers and no phone mean Nigeria). Use COUNTRY_SQL with countryValues().
const COUNTRY_SQL = "coalesce(nullif(?, ''), country_from_phone(?))";

function cleanCountry(v) {
  return String(v == null ? '' : v).trim().replace(/\s+/g, ' ').slice(0, 60);
}

function countryValues(country, phone) {
  return [cleanCountry(country), String(phone == null ? '' : phone)];
}

module.exports = { cleanTags, cleanBool, cleanDate, contactValues, cleanCountry, COUNTRY_SQL, countryValues };
