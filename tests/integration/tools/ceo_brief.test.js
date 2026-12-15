// Tool 1: ceo_brief. Field-by-field numbers are in ceo-brief-regression.test.js.
const TOOL = 'ceo_brief';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('../../helpers/context');
const { expectOk, expectError } = require('../../helpers/mcp');

let app, tok;
const ok = (args) => expectOk(app.base, tok, TOOL, args);
const bad = (args, code, field) => expectError(app.base, tok, TOOL, args, code, field);
before(async () => { app = await setup(); tok = (await app.conn('test_super')).access_token; });
after(async () => { await app.stop(); });

test('valid call: documented shape with today fixed at 2026-12-15', async () => {
  const { data } = await ok({});
  assert.deepEqual(data.period, { from: '2026-12-09', to: '2026-12-15', label: 'last_7_days' });
  for (const k of ['pipeline', 'cash', 'leads', 'deals', 'tasks', 'pool', 'attention', 'previous']) assert.ok(k in data, k);
  assert.deepEqual(Object.keys(data.leads).sort(), ['by_status', 'by_temp', 'converted', 'lost', 'new']);
  assert.ok(data.attention.length <= 10);
  for (const a of data.attention) assert.ok(['overdue_task', 'stalled_deal', 'idle_hot_lead'].includes(a.kind));
});

test('compare false leaves out the previous period', async () => {
  const { data } = await ok({ compare: false });
  assert.equal(data.previous, undefined);
});

test('previous period has no snapshot numbers', async () => {
  const { data } = await ok({ period: 'month_to_date' });
  assert.deepEqual(data.previous.period, { from: '2026-11-16', to: '2026-11-30' });
  assert.equal(data.previous.pipeline, null);
  assert.equal(data.previous.tasks.open, null);
  assert.equal(data.previous.pool.total, null);
});

test('attention is sorted longest first', async () => {
  const { data } = await ok({});
  const days = data.attention.map((a) => a.days);
  assert.deepEqual(days, [...days].sort((a, b) => b - a));
});

test('invalid inputs', async () => {
  await bad({ period: 'yesterday' }, 'INVALID_ARGUMENT', 'period');
  await bad({ compare: 'yes' }, 'INVALID_ARGUMENT', 'compare');
  await bad({ extra: 1 }, 'UNKNOWN_FIELD', 'extra');
});
