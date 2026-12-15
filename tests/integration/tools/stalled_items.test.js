// Tool 13: stalled_items.
const TOOL = 'stalled_items';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('../../helpers/context');
const { expectOk, expectError } = require('../../helpers/mcp');

let app, tok;
const ok = (args) => expectOk(app.base, tok, TOOL, args);
const bad = (args, code, field) => expectError(app.base, tok, TOOL, args, code, field);
before(async () => { app = await setup(); tok = (await app.conn('test_super')).access_token; });
after(async () => { await app.stop(); });

test('valid call: idle Hot/Warm leads and stuck deals with the defaults', async () => {
  const { data } = await ok({});
  assert.deepEqual(data.leads.map((l) => [l.id, l.days_idle]), [[2, 10]]);
  assert.equal(data.leads[0].last_next_action, 'Price check');
  assert.deepEqual(data.deals.map((d) => [d.id, d.days_in_stage]), [[2, 30]]);
});

test('lower thresholds include more, longest first', async () => {
  const { data } = await ok({ lead_days: 1, deal_days: 3 });
  assert.deepEqual(data.leads.map((l) => l.id), [2, 3, 1]);
  assert.deepEqual(data.deals.map((d) => d.id), [2, 1, 3, 7]);
});

test('temps and limit', async () => {
  const { data } = await ok({ lead_days: 1, temps: ['Warm'], limit: 1 });
  assert.deepEqual(data.leads.map((l) => l.id), [3]);
  assert.equal(data.deals.length, 1);
});

test('invalid inputs', async () => {
  await bad({ lead_days: 0 }, 'INVALID_ARGUMENT', 'lead_days');
  await bad({ deal_days: 366 }, 'INVALID_ARGUMENT', 'deal_days');
  await bad({ temps: ['Hot', 'Hot'] }, 'INVALID_ARGUMENT', 'temps');
  await bad({ limit: 101 }, 'INVALID_ARGUMENT', 'limit');
});
