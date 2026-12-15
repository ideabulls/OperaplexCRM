// Tool 8: get_deal.
const TOOL = 'get_deal';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('../../helpers/context');
const { expectOk, expectError } = require('../../helpers/mcp');

let app, tok;
const ok = (args) => expectOk(app.base, tok, TOOL, args);
const bad = (args, code, field) => expectError(app.base, tok, TOOL, args, code, field);
before(async () => { app = await setup(); tok = (await app.conn('test_super')).access_token; });
after(async () => { await app.stop(); });

test('valid call: deal with timeline (newest first) and tasks', async () => {
  const { data } = await ok({ id: 3 });
  assert.equal(data.title, 'Clinic equipment');
  assert.deepEqual(data.events.map((e) => e.id), [6, 5, 15, 4]);
  assert.equal(data.events[0].done_by.full_name, 'Bola Ade');
  assert.deepEqual(data.tasks.map((t) => t.id), [5]);
  assert.equal(data.payment_status, 'Partially Paid');
});

test('deleted and missing deals: NOT_FOUND', async () => {
  await bad({ id: 8 }, 'NOT_FOUND', 'id');
  await bad({ id: 99999 }, 'NOT_FOUND', 'id');
});

test('invalid inputs', async () => {
  await bad({}, 'INVALID_ARGUMENT', 'id');
  await bad({ id: 0 }, 'INVALID_ARGUMENT', 'id');
  await bad({ id: 1.5 }, 'INVALID_ARGUMENT', 'id');
});
