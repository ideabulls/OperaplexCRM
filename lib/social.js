// LinkedIn, X and Facebook profile links on pool records and leads.
// Stored as typed, trimmed, with https:// added when missing. Anything that
// isn't a plain web link (for example javascript:) is refused.

const FIELDS = [
  ['linkedinUrl', 'linkedin_url'],
  ['xUrl', 'x_url'],
  ['facebookUrl', 'facebook_url'],
];

function cleanUrl(v) {
  let s = (v == null ? '' : String(v)).trim().slice(0, 500);
  if (!s) return '';
  if (/^[a-z][a-z0-9+.-]*:/i.test(s) && !/^https?:\/\//i.test(s)) return '';
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  return s;
}

// Values for INSERT/UPDATE from a request body; existing row fills gaps on edit.
function socialValues(body, existing) {
  return FIELDS.map(([camel, col]) =>
    body[camel] !== undefined ? cleanUrl(body[camel]) : (existing ? existing[col] || '' : ''));
}

module.exports = { cleanUrl, socialValues, FIELDS };
