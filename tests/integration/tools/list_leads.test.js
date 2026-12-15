// Tool 5: list_leads.
const TOOL = 'list_leads';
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

test('valid call: documented item shape; deleted lead hidden', async () => {
  const { data, meta } = await ok({});
  assert.equal(meta.total, 7);
  assert.ok(!data.items.some((i) => i.id === 8));
  const l1 = data.items.find((i) => i.id === 1);
  assert.deepEqual(l1.last_action, { type: 'Call', date: '2026-12-14T09:00:00Z', next_action: 'Send quote' });
  assert.equal(l1.open_deal_count, 1);
  assert.equal(l1.open_task_count, 1);
  assert.deepEqual(l1.owners, [{ id: 4, full_name: 'Chidi Eze', initials: 'CE' }]);
});

test('filters: status, temp, source, country, owner, unowned, tag, product, dates', async () => {
  assert.deepEqual(await ids({ status: ['Converted', 'Lost'] }), [5, 6]);
  assert.deepEqual(await ids({ temp: ['Hot'] }), [1, 2, 7]);
  assert.deepEqual(await ids({ source: ['Referral'] }), [2]);
  assert.deepEqual(await ids({ country: 'KENYA' }), [4]);
  assert.deepEqual(await ids({ owner_id: 2 }), [2, 6]);
  assert.deepEqual(await ids({ unowned: true }), [3]);
  assert.equal((await ids({ unowned: false })).length, 6);
  assert.deepEqual(await ids({ tag: 'Food' }), [1]);
  assert.deepEqual(await ids({ product: 'pump' }), [2]);
  assert.deepEqual(await ids({ created_from: '2026-12-09', created_to: '2026-12-10' }), [3, 5]);
});

test('no_action_days includes leads with no action at all', async () => {
  const list = await ids({ no_action_days: 365 });
  assert.ok(list.includes(3) && list.includes(5), 'leads with no actions are included');
});

test('sorts', async () => {
  assert.equal((await ok({ sort: 'name' })).data.items[0].name, 'Abuja Pharma');
  assert.equal((await ok({ sort: 'oldest' })).data.items[0].id, 7);
  assert.equal((await ok({ sort: 'last_action' })).data.items[0].id, 1);
});

test('paging covers every lead once', async () => {
  const seen = [];
  let cursor;
  do {
    const r = await ok({ limit: 3, ...(cursor ? { cursor } : {}) });
    seen.push(...r.data.items.map((i) => i.id));
    cursor = r.meta.next_cursor;
  } while (cursor);
  assert.equal(new Set(seen).size, 7);
});

test('invalid inputs', async () => {
  await bad({ status: ['Won'] }, 'INVALID_ARGUMENT', 'status');
  await bad({ temp: ['Boiling'] }, 'INVALID_ARGUMENT', 'temp');
  await bad({ source: ['TV'] }, 'INVALID_ARGUMENT', 'source');
  await bad({ country: '' }, 'INVALID_ARGUMENT', 'country');
  await bad({ owner_id: 0 }, 'INVALID_ARGUMENT', 'owner_id');
  await bad({ owner_id: 1, unowned: true }, 'INVALID_ARGUMENT', 'unowned');
  await bad({ tag: '' }, 'INVALID_ARGUMENT', 'tag');
  await bad({ product: 'x'.repeat(101) }, 'INVALID_ARGUMENT', 'product');
  await bad({ created_from: '2026-02-30' }, 'INVALID_ARGUMENT', 'created_from');
  await bad({ created_from: '2026-05-01', created_to: '2026-04-01' }, 'INVALID_ARGUMENT', 'created_to');
  await bad({ no_action_days: 366 }, 'INVALID_ARGUMENT', 'no_action_days');
  await bad({ sort: 'value' }, 'INVALID_ARGUMENT', 'sort');
  await bad({ limit: 101 }, 'INVALID_ARGUMENT', 'limit');
  await bad({ foo: 1 }, 'UNKNOWN_FIELD', 'foo');
});
