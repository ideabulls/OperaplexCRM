// A4: country clean-up in the app code (lib/contact.js). The database rule
// itself (country_from_phone) is tested in tests/integration/country.test.js.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { cleanCountry, countryValues, COUNTRY_SQL } = require('../../lib/contact');

test('cleanCountry trims and squeezes spaces', () => {
  assert.equal(cleanCountry('  South   Africa '), 'South Africa');
  assert.equal(cleanCountry('Ghana'), 'Ghana');
});

test('cleanCountry turns blank, null and undefined into an empty string', () => {
  assert.equal(cleanCountry(''), '');
  assert.equal(cleanCountry('   '), '');
  assert.equal(cleanCountry(null), '');
  assert.equal(cleanCountry(undefined), '');
});

test('cleanCountry cuts at 60 characters', () => {
  assert.equal(cleanCountry('x'.repeat(80)).length, 60);
});

test('cleanCountry accepts non-English letters unchanged', () => {
  assert.equal(cleanCountry("Côte d'Ivoire"), "Côte d'Ivoire");
  assert.equal(cleanCountry('São Tomé and Príncipe'), 'São Tomé and Príncipe');
});

test('countryValues gives [typed country, phone] for COUNTRY_SQL', () => {
  assert.deepEqual(countryValues(' Kenya ', '+254 711'), ['Kenya', '+254 711']);
  assert.deepEqual(countryValues('', '0803'), ['', '0803']);
  assert.deepEqual(countryValues(null, null), ['', '']);
  assert.deepEqual(countryValues(undefined, 2348), ['', '2348']);
});

test('COUNTRY_SQL prefers the typed country and falls back to the phone rule', () => {
  assert.equal(COUNTRY_SQL, "coalesce(nullif(?, ''), country_from_phone(?))");
  assert.equal((COUNTRY_SQL.match(/\?/g) || []).length, countryValues('', '').length);
});
