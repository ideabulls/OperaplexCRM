// Tool 4: get_pool_contact.
const TOOL = 'get_pool_contact';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('../../helpers/context');
const { expectOk, expectError } = require('../../helpers/mcp');

let app, tok;
const ok = (args) => expectOk(app.base, tok, TOOL, args);
const bad = (args, code, field) => expectError(app.base, tok, TOOL, args, code, field);
before(async () => { app = await setup(); tok = (await app.conn('test_super')).access_token; });
after(async () => { await app.stop(); });

test('valid call: full contact with notes and the converted lead', async () => {
  const { data } = await ok({ id: 8 });
  assert.equal(data.name, 'Delta Logistics Pool');
  assert.deepEqual(data.converted_lead, { id: 5, name: 'Delta Logistics', status: 'Converted', is_demo: false });
  assert.equal(typeof data.notes, 'string');
});

test('a contact not converted has converted_lead null', async () => {
  const { data } = await ok({ id: 1 });
  assert.equal(data.converted_lead, null);
  assert.equal(data.notes, 'Met at the expo.');
  assert.equal(data.consent_date, '2026-11-20');
});

test('deleted and missing contacts: NOT_FOUND', async () => {
  await bad({ id: 12 }, 'NOT_FOUND', 'id');
  await bad({ id: 99999 }, 'NOT_FOUND', 'id');
});

test('invalid inputs', async () => {
  await bad({}, 'INVALID_ARGUMENT', 'id');
  await bad({ id: 0 }, 'INVALID_ARGUMENT', 'id');
  await bad({ id: '1' }, 'INVALID_ARGUMENT', 'id');
});
