// Tool 7: list_deals.
const TOOL = 'list_deals';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('../../helpers/context');
const { expectOk, expectError } = require('../../helpers/mcp');

let app, tok;
const ok = (args) => expectOk(app.base, tok, TOOL, args);
const bad = (args, code, field) => expectError(app.base, tok, TOOL, args, code, field);
before(async () => { app = await setup(); tok = (await app.conn('test_super')).access_token; });
after(async () => { await app.stop(); });

const ids = async (args) => (await ok(args)).data.items.map((i) => i.id).sort((a, b) => a - b);

test('valid call: documented item shape; deleted deal hidden', async () => {
  const { data, meta } = await ok({});
  assert.equal(meta.total, 7);
  assert.ok(!data.items.some((i) => i.id === 8));
  const d3 = data.items.find((i) => i.id === 3);
  assert.deepEqual(d3.value, { amount: '12000.00', currency: 'EUR' });
  assert.deepEqual(d3.outstanding, { amount: '8000.00', currency: 'EUR' });
  assert.equal(d3.stage_since, '2026-12-10T10:00:00Z');
  assert.equal(d3.days_in_stage, 5);
  const d1 = data.items.find((i) => i.id === 1);
  assert.equal(d1.outstanding.amount, '0.00', 'not invoiced: nothing outstanding');
});

test('filters: stage, payment status, currency, lead, product, value range, dates', async () => {
  assert.deepEqual(await ids({ stage: ['Invoice Paid'] }), [4, 6]);
  assert.deepEqual(await ids({ payment_status: ['Partially Paid'] }), [3]);
  assert.deepEqual(await ids({ currency: 'NGN' }), [2, 5]);
  assert.deepEqual(await ids({ lead_id: 1 }), [1, 6]);
  assert.deepEqual(await ids({ product: 'solar' }), [1, 6]);
  assert.deepEqual(await ids({ min_value: 5000, max_value: 12000 }), [1, 3, 4]);
  assert.deepEqual(await ids({ deal_from: '2026-12-05', deal_to: '2026-12-06' }), [4, 5]);
});

test('stage_older_than_days uses the stage change date', async () => {
  await app.sql(`UPDATE deal_events SET created_at = now() - interval '40 days' WHERE id = 3`);
  await app.sql(`UPDATE deal_events SET created_at = now() - interval '2 days' WHERE id = 13`);
  const list = await ids({ stage_older_than_days: 20 });
  assert.ok(list.includes(2), 'stuck deal included');
  assert.ok(!list.includes(7), 'recently moved deal not included');
});

test('sorts', async () => {
  assert.equal((await ok({ sort: 'value_desc' })).data.items[0].id, 2);
  assert.equal((await ok({ sort: 'oldest' })).data.items[0].id, 3);
  assert.ok((await ok({ sort: 'stage_age' })).data.items.length === 7);
});

test('invalid inputs', async () => {
  await bad({ stage: ['Won'] }, 'INVALID_ARGUMENT', 'stage');
  await bad({ payment_status: ['Paid'] }, 'INVALID_ARGUMENT', 'payment_status');
  await bad({ currency: 'usd' }, 'INVALID_ARGUMENT', 'currency');
  await bad({ lead_id: 0 }, 'INVALID_ARGUMENT', 'lead_id');
  await bad({ product: '' }, 'INVALID_ARGUMENT', 'product');
  await bad({ min_value: -1 }, 'INVALID_ARGUMENT', 'min_value');
  await bad({ max_value: 'big' }, 'INVALID_ARGUMENT', 'max_value');
  await bad({ min_value: 10, max_value: 5 }, 'INVALID_ARGUMENT', 'max_value');
  await bad({ deal_from: '2026-13-01' }, 'INVALID_ARGUMENT', 'deal_from');
  await bad({ deal_from: '2025-01-01', deal_to: '2026-12-15' }, 'INVALID_ARGUMENT', 'deal_to');
  await bad({ stage_older_than_days: 0 }, 'INVALID_ARGUMENT', 'stage_older_than_days');
  await bad({ sort: 'name' }, 'INVALID_ARGUMENT', 'sort');
});
