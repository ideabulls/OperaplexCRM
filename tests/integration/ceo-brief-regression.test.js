// A4: CEO brief regression. With today fixed at 2026-12-15 (Africa/Lagos) and
// the fixed fixture, ceo_brief must give exactly the recorded answer for each
// period. The snapshot changes only when Phase 2 tuning is approved.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('../helpers/context');
const { expectOk } = require('../helpers/mcp');
const { matchSnapshot } = require('../helpers/snapshot');
const { TEST_TODAY } = require('../helpers/server');

const FILE = 'ceo-brief-2026-12-15.json';
let app, tok;
before(async () => { app = await setup(); tok = (await app.conn('test_super')).access_token; });
after(async () => { await app.stop(); });

test('today is fixed at 2026-12-15 for this test', () => {
  assert.equal(TEST_TODAY, '2026-12-15');
  assert.equal(process.env.AI_TEST_TODAY, '2026-12-15');
});

for (const period of ['last_7_days', 'last_30_days', 'month_to_date', 'quarter_to_date']) {
  test(`ceo_brief ${period} matches the recorded answer`, async () => {
    const r = await expectOk(app.base, tok, 'ceo_brief', { period, compare: true });
    assert.equal(r.data.period.to, '2026-12-15');
    matchSnapshot(FILE, r.data, period);
  });
}

test('hand-checked numbers for last_7_days', async () => {
  const { data } = await expectOk(app.base, tok, 'ceo_brief', {});
  assert.deepEqual(data.leads, { new: 3, by_temp: { Warm: 2, Cold: 1 }, by_status: { Contacted: 1, Converted: 1, Lost: 1 }, converted: 1, lost: 1 });
  assert.deepEqual(data.deals, { new: 1, won: 1, lost: 1, stage_moves: 3 });
  assert.deepEqual(data.tasks, { open: 5, overdue: 3, done_in_period: 1 });
  assert.deepEqual(data.pool, { total: 11, added_in_period: 4, converted_in_period: 1, opted_out: 1 });
  assert.deepEqual(data.previous.deals, { new: 4, won: 1, lost: 0, stage_moves: 0 });
  assert.deepEqual(data.attention.map((a) => `${a.kind}:${a.id}:${a.days}`),
    ['stalled_deal:2:30', 'overdue_task:6:15', 'overdue_task:5:14', 'idle_hot_lead:2:10', 'overdue_task:1:5']);
});
