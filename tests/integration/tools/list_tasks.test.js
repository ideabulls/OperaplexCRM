// Tool 10: list_tasks.
const TOOL = 'list_tasks';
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

test('valid call: open tasks of everyone by default (admin); deleted task hidden', async () => {
  const { data, meta } = await ok({});
  assert.equal(meta.total, 5);
  assert.equal((await ok({ state: 'any' })).meta.total, 7);
  assert.ok(!data.items.some((i) => i.id === 8));
  const t5 = data.items.find((i) => i.id === 5);
  assert.equal(t5.overdue_days, 14);
  assert.deepEqual(t5.deal, { id: 3, title: 'Clinic equipment' });
});

test('state filters: open, done, overdue, due soon', async () => {
  assert.deepEqual(await ids({ state: 'open' }), [1, 2, 3, 5, 6]);
  assert.deepEqual(await ids({ state: 'done' }), [4, 7]);
  assert.deepEqual(await ids({ state: 'overdue' }), [1, 5, 6]);
  assert.deepEqual(await ids({ state: 'due_soon', due_soon_days: 3 }), [2]);
});

test('scope mine and user', async () => {
  assert.deepEqual(await ids({ scope: 'mine' }), []);
  assert.deepEqual(await ids({ scope: 'user', user_id: 4, state: 'any' }), [1, 2, 7]);
});

test('priority, lead, deal and due date filters', async () => {
  assert.deepEqual(await ids({ priority: ['High'] }), [1, 5]);
  assert.deepEqual(await ids({ lead_id: 3, state: 'any' }), [4]);
  assert.deepEqual(await ids({ deal_id: 1 }), [2]);
  assert.deepEqual(await ids({ due_from: '2026-12-10', due_to: '2026-12-12', state: 'any' }), [1, 4]);
});

test('sorts', async () => {
  assert.equal((await ok({ sort: 'priority' })).data.items[0].priority, 'High');
  assert.equal((await ok({ sort: 'newest', state: 'any' })).data.items[0].id, 4);
});

test('invalid inputs', async () => {
  await bad({ scope: 'team' }, 'INVALID_ARGUMENT', 'scope');
  await bad({ scope: 'user' }, 'INVALID_ARGUMENT', 'user_id');
  await bad({ user_id: 2 }, 'INVALID_ARGUMENT', 'user_id');
  await bad({ state: 'late' }, 'INVALID_ARGUMENT', 'state');
  await bad({ state: 'due_soon', due_soon_days: 31 }, 'INVALID_ARGUMENT', 'due_soon_days');
  await bad({ lead_id: 0 }, 'INVALID_ARGUMENT', 'lead_id');
  await bad({ deal_id: 0 }, 'INVALID_ARGUMENT', 'deal_id');
  await bad({ priority: ['Urgent'] }, 'INVALID_ARGUMENT', 'priority');
  await bad({ due_from: '2026-12-10', due_to: '2026-12-01' }, 'INVALID_ARGUMENT', 'due_to');
  await bad({ sort: 'title' }, 'INVALID_ARGUMENT', 'sort');
});
