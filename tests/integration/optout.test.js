// Phase 1.1 D4: opted-out contacts stay visible but are flagged.
// Fixture: pool 6 "Opted Out Ltd" and lead 7 "Abuja Pharma" opted out.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('../helpers/context');
const { expectOk, rpc } = require('../helpers/mcp');

let app, tok;
const ok = (tool, args) => expectOk(app.base, tok, tool, args);
before(async () => { app = await setup(); tok = (await app.conn('test_super')).access_token; });
after(async () => { await app.stop(); });

test('pool: list, get and search carry contact_flags', async () => {
  const items = (await ok('list_pool_contacts', {})).data.items;
  assert.deepEqual(items.find((i) => i.id === 6).contact_flags, ['email_opted_out']);
  assert.deepEqual(items.find((i) => i.id === 1).contact_flags, []);
  assert.deepEqual((await ok('get_pool_contact', { id: 6 })).data.contact_flags, ['email_opted_out']);
  const s = (await ok('search', { query: 'Opted Out', types: ['pool'] })).data.results.find((r) => r.id === 6);
  assert.deepEqual(s.contact_flags, ['email_opted_out']);
  assert.match(s.subtitle, / · opted out of email$/);
  const other = (await ok('search', { query: 'Ikeja', types: ['pool'] })).data.results[0];
  assert.deepEqual(other.contact_flags, []);
  assert.ok(!other.subtitle.includes('opted out'));
});

test('leads: list, get, search and stalled_items carry contact_flags', async () => {
  const items = (await ok('list_leads', {})).data.items;
  assert.deepEqual(items.find((i) => i.id === 7).contact_flags, ['email_opted_out']);
  assert.deepEqual(items.find((i) => i.id === 1).contact_flags, []);
  assert.deepEqual((await ok('get_lead', { id: 7 })).data.contact_flags, ['email_opted_out']);
  const s = (await ok('search', { query: 'Abuja', types: ['lead'] })).data.results.find((r) => r.id === 7);
  assert.deepEqual(s.contact_flags, ['email_opted_out']);
  assert.match(s.subtitle, / · opted out of email$/);
  // lead 7 is Disqualified, so make a stalled opted-out lead for this check
  await app.sql(`UPDATE leads_all SET email_opt_out = true WHERE id = 2`);
  const st = (await ok('stalled_items', { lead_days: 1 })).data.leads;
  assert.deepEqual(st.find((l) => l.id === 2).contact_flags, ['email_opted_out']);
  assert.deepEqual(st.find((l) => l.id === 1).contact_flags, []);
});

test('the server instructions contain the opt-out rule', async () => {
  const r = await rpc(app.base, tok, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
  assert.match(r.body.result.instructions, /Never propose emailing a contact whose contact_flags include email_opted_out/);
});
