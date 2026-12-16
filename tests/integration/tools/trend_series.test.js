// Phase 2 tool: trend_series. Fixed date 2026-12-15 (a Tuesday), Lagos days,
// weeks Monday to Sunday.
const TOOL = 'trend_series';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup, runner } = require('../../helpers/context');
const { expectOk, expectError } = require('../../helpers/mcp');

let app, tok;
const ok = (args) => expectOk(app.base, tok, TOOL, args);
const vals = (data) => data.points.map((p) => p.value);
before(async () => { app = await setup(); tok = (await app.conn('test_super')).access_token; });
after(async () => { await app.stop(); });

test('weekly points: oldest first, Monday to Sunday, the current week partial', async () => {
  const { data } = await ok({ metric: 'new_leads', periods: 4 });
  assert.deepEqual(data.points.map((p) => [p.period_start, p.period_end, p.partial]), [
    ['2026-11-23', '2026-11-29', false],
    ['2026-11-30', '2026-12-06', false],
    ['2026-12-07', '2026-12-13', false],
    ['2026-12-14', '2026-12-20', true],
  ]);
  assert.equal(data.unit, 'count');
  assert.equal(data.from, '2026-11-23');
  assert.equal(data.to, '2026-12-20');
  assert.equal((await ok({ metric: 'new_leads' })).data.points.length, 8, 'default 8 weeks');
});

test('each metric matches the fixture history (demo and deleted records never count)', async () => {
  const want = {
    new_pool:        [1, 2, 3, 1], // pool 3 | 2, 11 | 1, 6, 7 | 10
    new_leads:       [0, 1, 3, 0], // lead 1 | 3, 5, 6 (8 is deleted, 9 is demo)
    leads_converted: [0, 0, 1, 0], // lead 5 on 12 Dec
    leads_lost:      [0, 0, 1, 0], // lead 6 on 13 Dec (demo lead 9 on 14 Dec does not count)
    deals_created:   [0, 3, 2, 0], // deals 1, 4, 5 | 6, 7
    deals_won:       [0, 0, 2, 0], // deal 6 created paid, deal 4 moved to paid
    deals_lost:      [0, 0, 1, 0], // deal 5
    tasks_completed: [0, 1, 1, 0], // task 7 on 4 Dec, task 4 on 13 Dec
  };
  for (const [metric, expected] of Object.entries(want)) {
    const { data } = await ok({ metric, periods: 4 });
    assert.deepEqual(vals(data), expected, metric);
    assert.equal(data.total, expected.reduce((a, b) => a + b, 0), metric + ' total');
  }
  const demo = (await ok({ metric: 'new_leads', periods: 4, include_demo: true })).data;
  assert.deepEqual(vals(demo), [0, 1, 4, 0], 'include_demo adds demo lead 9');
});

test('monthly points start on the 1st and end on the last day', async () => {
  const { data } = await ok({ metric: 'deals_created', interval: 'month', periods: 3 });
  assert.deepEqual(data.points.map((p) => [p.period_start, p.period_end, p.value, p.partial]), [
    ['2026-10-01', '2026-10-31', 1, false],
    ['2026-11-01', '2026-11-30', 1, false],
    ['2026-12-01', '2026-12-31', 5, true],
  ]);
});

test('the series is the same whatever day of the week it is asked', async () => {
  const saved = process.env.AI_TEST_TODAY;
  try {
    const seen = [];
    for (const day of ['2026-12-14', '2026-12-17', '2026-12-20']) {
      process.env.AI_TEST_TODAY = day;
      const { data } = await ok({ metric: 'deals_created', periods: 3 });
      seen.push(JSON.stringify(data.points));
    }
    assert.equal(new Set(seen).size, 1);
    process.env.AI_TEST_TODAY = '2026-12-21'; // next Monday: a new partial week
    const { data } = await ok({ metric: 'deals_created', periods: 3 });
    assert.deepEqual(data.points.map((p) => [p.period_start, p.value, p.partial]), [['2026-12-07', 2, false], ['2026-12-14', 0, false], ['2026-12-21', 0, true]]);
  } finally {
    process.env.AI_TEST_TODAY = saved;
  }
});

test('cash_collected: one series per currency from amount_paid increases', async () => {
  await app.sql(`INSERT INTO audit_log (table_name, row_id, action, before, after, at) VALUES
    ('deals_all', '3', 'update', '{"id": 3, "lead_id": 4, "currency": "EUR", "amount_paid": 0}',    '{"id": 3, "lead_id": 4, "currency": "EUR", "amount_paid": 4000}', '2026-12-12T10:00:00Z'),
    ('deals_all', '4', 'update', '{"id": 4, "lead_id": 5, "currency": "USD", "amount_paid": 0}',    '{"id": 4, "lead_id": 5, "currency": "USD", "amount_paid": 8000}', '2026-12-11T10:05:00Z'),
    ('deals_all', '6', 'insert', null,                                                              '{"id": 6, "lead_id": 1, "currency": "USD", "amount_paid": 1500}', '2026-12-07T10:00:00Z'),
    ('deals_all', '4', 'update', '{"id": 4, "lead_id": 5, "currency": "USD", "amount_paid": 8000}', '{"id": 4, "lead_id": 5, "currency": "USD", "amount_paid": 7000}', '2026-12-14T10:00:00Z'),
    ('deals_all', '4', 'update', '{"id": 4, "lead_id": 5, "currency": "USD", "amount_paid": 7000, "stage": "Invoiced"}', '{"id": 4, "lead_id": 5, "currency": "USD", "amount_paid": 7000, "stage": "Invoice Paid"}', '2026-12-14T11:00:00Z'),
    ('deals_all', '9', 'update', '{"id": 9, "lead_id": 9, "currency": "USD", "amount_paid": 0}',    '{"id": 9, "lead_id": 9, "currency": "USD", "amount_paid": 7777}', '2026-12-13T10:00:00Z')`);
  try {
    const { data } = await ok({ metric: 'cash_collected', periods: 2 });
    assert.equal(data.unit, 'money');
    assert.equal(data.points, undefined);
    assert.deepEqual(data.series.map((x) => [x.currency, x.total, x.points.map((p) => p.value)]), [
      ['EUR', '4000.00', ['4000.00', '0.00']],
      ['USD', '9500.00', ['9500.00', '0.00']], // a correction down is not money in; demo deal 9 never counts
    ]);
    const mine = runner(app.pool, { userId: 3 }); // owns lead 4 only
    const r = await mine(TOOL, { metric: 'cash_collected', periods: 2 });
    assert.deepEqual(r.data.series.map((x) => [x.currency, x.total]), [['EUR', '4000.00']]);
    const none = (await ok({ metric: 'cash_collected', periods: 1 })).data;
    assert.deepEqual(none.series, []);
    assert.match(none.note, /No payments/);
  } finally {
    await app.sql(`DELETE FROM audit_log WHERE table_name = 'deals_all'`);
  }
});

test('owner_id narrows to one person; non-admins see only their own leads', async () => {
  const { data } = await ok({ metric: 'new_leads', periods: 4, owner_id: 2 });
  assert.deepEqual(data.owner, { id: 2, full_name: 'Ada Okafor', initials: 'AO' });
  assert.deepEqual(vals(data), [0, 0, 1, 0], 'lead 6');
  assert.deepEqual(vals((await ok({ metric: 'tasks_completed', periods: 4, owner_id: 3 })).data), [0, 0, 1, 0]);
  assert.deepEqual(vals((await ok({ metric: 'new_pool', periods: 4, owner_id: 1 })).data), [1, 2, 0, 0], 'pool 3 | 2, 11');

  const run = runner(app.pool, { userId: 4 });
  const own = await run(TOOL, { metric: 'new_leads', periods: 4 });
  assert.deepEqual(vals(own.data), [0, 1, 1, 0], 'leads 1 and 5 only');
  assert.deepEqual(vals((await run(TOOL, { metric: 'new_leads', periods: 4, owner_id: 4 })).data), [0, 1, 1, 0]);
  await assert.rejects(run(TOOL, { metric: 'new_leads', owner_id: 2 }), (e) => e.code === 'FORBIDDEN');
  await assert.rejects(run(TOOL, { metric: 'new_pool' }), (e) => e.code === 'FORBIDDEN');
});

test('invalid inputs', async () => {
  await expectError(app.base, tok, TOOL, {}, 'INVALID_ARGUMENT', 'metric');
  await expectError(app.base, tok, TOOL, { metric: 'revenue' }, 'INVALID_ARGUMENT', 'metric');
  await expectError(app.base, tok, TOOL, { metric: 'new_leads', interval: 'day' }, 'INVALID_ARGUMENT', 'interval');
  await expectError(app.base, tok, TOOL, { metric: 'new_leads', periods: 27 }, 'INVALID_ARGUMENT', 'periods');
  await expectError(app.base, tok, TOOL, { metric: 'new_leads', interval: 'month', periods: 13 }, 'INVALID_ARGUMENT', 'periods');
  await expectError(app.base, tok, TOOL, { metric: 'new_leads', periods: 0 }, 'INVALID_ARGUMENT', 'periods');
  await expectError(app.base, tok, TOOL, { metric: 'new_leads', owner_id: 999 }, 'NOT_FOUND', 'owner_id');
  await expectError(app.base, tok, TOOL, { metric: 'new_leads', team: true }, 'UNKNOWN_FIELD', 'team');
});
