// A4: country. The database rule country_from_phone (migration 0005), the app
// filling a blank country from the phone on create and edit, a typed country
// winning, country filters in the AI tools, and the CSV export column.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('../helpers/context');
const { login } = require('../helpers/server');
const { expectOk, expectError } = require('../helpers/mcp');

let app, api;
before(async () => { app = await setup(); api = (await login(app.base, 'test_super')).api; });
after(async () => { await app.stop(); });

// [phone, expected country, why]
const RULE = [
  ['08031234567', 'Nigeria', 'local number starting with 0'],
  ['0803 123 4567', 'Nigeria', 'local number with spaces'],
  ['07035550000', 'Nigeria', 'local 07'],
  ['2348031234567', 'Nigeria', '234 without +'],
  ['+2348031234567', 'Nigeria', '+234'],
  ['00 234 803 123 4567', 'Nigeria', '00234'],
  ['', 'Nigeria', 'no phone'],
  [null, 'Nigeria', 'null phone'],
  ['n/a', 'Nigeria', 'no digits at all'],
  ['+233 24 111 2222', 'Ghana', '+233'],
  ['00233241112222', 'Ghana', '00233'],
  ['+254711000111', 'Kenya', '+254'],
  ['+1 212 555 0100', 'United States', '+1'],
  ['+44 20 7946 0000', 'United Kingdom', '+44'],
  ['+91 98200 00000', 'India', '+91'],
  ['+86 138 0000 0000', 'China', '+86'],
  ['+20 100 000 1111', 'Egypt', '+20'],
  ['+27 31 000 0000', 'South Africa', '+27'],
  ['+225 07 0000 0000', "Côte d'Ivoire", 'three-digit code with an apostrophe'],
  ['+971 50 000 0000', 'United Arab Emirates', '+971'],
  ['+7 495 000 0000', 'Russia', 'one-digit code'],
  ['+49-30-000000', 'Germany', 'dashes'],
  ['(+44) 7700 900000', 'United Kingdom', 'bracket before the +'],
  ['Tel: +233 20 000 0000', 'Ghana', 'text before the number'],
  ['8031234567 / +44 7700 900000', 'United Kingdom', 'no prefix, a +XX later in the field'],
  ['8031234567', 'Nigeria', 'no prefix and no later +XX'],
  ['(732) 741-4870', 'Nigeria', 'known limit: US number without +1 is read as local'],
  ['+9967036295', 'Kyrgyzstan', 'longest matching code wins (996)'],
  ['+999 123', '', 'unknown code gives blank'],
  ['+', '', 'a bare + gives blank'],
];

test('country_from_phone: the backfill rule, case by case', async () => {
  for (const [phone, want, why] of RULE) {
    const got = (await app.sql('SELECT country_from_phone($1) AS c', [phone]))[0].c;
    assert.equal(got, want, `${JSON.stringify(phone)} (${why})`);
  }
});

test('every dial code maps to one country name', async () => {
  const rows = await app.sql(`SELECT code, count(*)::int AS n FROM dial_codes GROUP BY code HAVING count(*) > 1`);
  assert.deepEqual(rows, []);
  const blank = await app.sql(`SELECT code FROM dial_codes WHERE country = '' OR code !~ '^[0-9]{1,4}$'`);
  assert.deepEqual(blank, []);
});

const leadCountry = async (id) => (await app.sql('SELECT country FROM leads_all WHERE id = $1', [id]))[0].country;
const poolCountry = async (id) => (await app.sql('SELECT country FROM db_records_all WHERE id = $1', [id]))[0].country;

test('new lead: blank country is filled from the phone', async () => {
  const r = await api('POST', '/api/leads', { name: 'Test Lead GH', phone: '+233 20 111 2222' });
  assert.equal(r.status, 200);
  assert.equal(await leadCountry(r.body.id), 'Ghana');
  const r2 = await api('POST', '/api/leads', { name: 'Test Lead NG', phone: '' });
  assert.equal(await leadCountry(r2.body.id), 'Nigeria');
});

test('new lead: a typed country wins over the phone', async () => {
  const r = await api('POST', '/api/leads', { name: 'Test Lead Typed', phone: '+233 20 111 2222', country: '  Togo ' });
  assert.equal(await leadCountry(r.body.id), 'Togo');
});

test('edited lead: keeps its country unless cleared; cleared refills from the phone', async () => {
  const id = (await api('POST', '/api/leads', { name: 'Edit Lead', phone: '08030000000' })).body.id;
  await api('PUT', `/api/leads/${id}`, { phone: '+254 700 000000' });
  assert.equal(await leadCountry(id), 'Nigeria', 'country is kept when the form leaves it out');
  await api('PUT', `/api/leads/${id}`, { phone: '+254 700 000000', country: '' });
  assert.equal(await leadCountry(id), 'Kenya');
  await api('PUT', `/api/leads/${id}`, { country: 'Uganda' });
  assert.equal(await leadCountry(id), 'Uganda');
});

test('new and edited pool record: the same rule', async () => {
  const id = (await api('POST', '/api/dbrecords', { name: 'Test Pool IN', phone: '+91 90000 00000' })).body.id;
  assert.equal(await poolCountry(id), 'India');
  await api('PUT', `/api/dbrecords/${id}`, { country: '', phone: '0805 000 0000' });
  assert.equal(await poolCountry(id), 'Nigeria');
  await api('PUT', `/api/dbrecords/${id}`, { country: 'Benin' });
  assert.equal(await poolCountry(id), 'Benin');
});

test('CSV import fills country per row', async () => {
  const r = await api('POST', '/api/dbrecords/bulk', { records: [
    { name: 'Bulk Egypt', email: 'eg@bulk.example', phone: '+20 100 222 3333' },
    { name: 'Bulk Typed', email: 'ty@bulk.example', phone: '+20 100 222 3333', country: 'Sudan' },
  ] });
  assert.equal(r.body.inserted, 2);
  const rows = await app.sql(`SELECT name, country FROM db_records WHERE name LIKE 'Bulk %' ORDER BY name`);
  assert.deepEqual(rows.map((x) => [x.name, x.country]), [['Bulk Egypt', 'Egypt'], ['Bulk Typed', 'Sudan']]);
});

test('existing records are not changed by the rule (fixture values kept)', async () => {
  assert.equal(await poolCountry(9), "Côte d'Ivoire");
  assert.equal(await leadCountry(4), 'Kenya');
});

test('AI tools filter by country, case-insensitive, and return it', async () => {
  const tok = (await app.conn('test_super')).access_token;
  const leads = await expectOk(app.base, tok, 'list_leads', { country: 'gHaNa' });
  assert.ok(leads.data.items.length >= 1 && leads.data.items.every((i) => i.country === 'Ghana'));
  const pool = await expectOk(app.base, tok, 'list_pool_contacts', { country: "côte d'ivoire" });
  assert.deepEqual(pool.data.items.map((i) => i.id), [9]);
  const s = await expectOk(app.base, tok, 'search', { query: 'Cocoa', types: ['pool'] });
  assert.match(s.data.results[0].subtitle, /Ghana/);
  await expectError(app.base, tok, 'list_leads', { country: '' }, 'INVALID_ARGUMENT', 'country');
});

// Splits one CSV line, honouring quotes.
const cells = (line) => (line.match(/("([^"]|"")*"|[^,]*)(,|$)/g) || [])
  .map((c) => c.replace(/,$/, '')).map((c) => (c.startsWith('"') ? c.slice(1, -1).replace(/""/g, '"') : c));

test('CSV export has a Country column for leads and the pool', async () => {
  for (const [panel, id, want] of [['leads', 4, 'Kenya'], ['database', 2, 'Ghana']]) {
    const r = await api('POST', '/api/export', { panel, ids: [id] });
    assert.equal(r.status, 200);
    const [head, row] = r.text.replace(/^﻿/, '').trim().split('\r\n');
    const col = cells(head).indexOf('Country');
    assert.ok(col > 0, `${panel} has a Country column`);
    assert.equal(cells(row)[col], want);
  }
});
