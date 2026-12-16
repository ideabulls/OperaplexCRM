// Phase 2B tool: targets_vs_actuals. Fixed date 2026-12-15 (15 of 31 days).
// December fixture: new leads 1, 3, 5, 6 (2 and 9 are November / demo);
// lead 5 converted on 12 Dec.
const TOOL = 'targets_vs_actuals';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup, runner } = require('../../helpers/context');
const { expectOk, expectError } = require('../../helpers/mcp');

let app, tok;
const ok = (args) => expectOk(app.base, tok, TOOL, args);
const byKey = (d) => Object.fromEntries(d.metrics.map((m) => [m.metric, m]));
before(async () => { app = await setup(); tok = (await app.conn('test_super')).access_token; });
after(async () => { await app.stop(); });

test('with no target it says no_target and shows no percent', async () => {
  const { data } = await ok({});
  assert.deepEqual([data.month, data.days_in_month, data.share_of_month_gone_pct], ['2026-12', 31, 48.4]);
  const m = byKey(data);
  assert.deepEqual([m.new_leads.target, m.new_leads.actual, m.new_leads.status, m.new_leads.percent_reached], [null, 4, 'no_target', null]);
  assert.deepEqual([m.conversions.actual, m.revenue_usd.actual], [1, 0]);
  assert.match(data.note, /No targets are set for 2026-12/);
});

test('targets, actuals, percent and pace; revenue in USD with that month\'s rates', async () => {
  await app.sql(`INSERT INTO monthly_targets (month, metric, value) VALUES
    ('2026-12-01', 'new_leads', 10), ('2026-12-01', 'conversions', 1), ('2026-12-01', 'revenue_usd', 20000)`);
  await app.sql(`INSERT INTO audit_log (table_name, row_id, action, before, after, at) VALUES
    ('deals_all', '3', 'update', '{"id": 3, "currency": "EUR", "amount_paid": 0}', '{"id": 3, "currency": "EUR", "amount_paid": 4000}', '2026-12-12T10:00:00Z'),
    ('deals_all', '4', 'update', '{"id": 4, "currency": "USD", "amount_paid": 0}', '{"id": 4, "currency": "USD", "amount_paid": 8000}', '2026-12-11T10:00:00Z'),
    ('deals_all', '9', 'update', '{"id": 9, "currency": "USD", "amount_paid": 0}', '{"id": 9, "currency": "USD", "amount_paid": 7777}', '2026-12-13T10:00:00Z'),
    ('deals_all', '6', 'insert', null, '{"id": 6, "currency": "USD", "amount_paid": 1500}', '2026-11-07T10:00:00Z')`);
  try {
    let m = byKey((await ok({})).data);
    assert.deepEqual([m.revenue_usd.actual, m.revenue_usd.status], [null, 'no_rate'], 'no EUR rate yet');
    assert.deepEqual(m.revenue_usd.by_currency.map((c) => [c.currency, c.collected, c.usd]), [['EUR', '4000.00', null], ['USD', '8000.00', '8000.00']]);
    await app.sql(`INSERT INTO fx_rates (month, currency, units_per_usd) VALUES ('2026-11-01', 'EUR', 0.8)`);
    const data = (await ok({})).data;
    m = byKey(data);
    assert.equal(data.note, null);
    // 8000 USD + 4000 EUR / 0.8 = 13000 USD; expected by 15 Dec = 20000 x 15/31
    assert.deepEqual([m.revenue_usd.actual, m.revenue_usd.percent_reached, m.revenue_usd.expected_by_today, m.revenue_usd.on_pace, m.revenue_usd.status],
      [13000, 65, 9677.42, true, 'on_pace']);
    assert.equal(m.revenue_usd.by_currency[0].rate_month, '2026-11');
    assert.deepEqual([m.new_leads.actual, m.new_leads.percent_reached, m.new_leads.on_pace, m.new_leads.status], [4, 40, false, 'behind']);
    assert.deepEqual([m.conversions.percent_reached, m.conversions.status], [100, 'reached']);

    // a past month expects the whole target; November had no targets
    const nov = (await ok({ month: '2026-11' })).data;
    assert.equal(nov.share_of_month_gone_pct, 100);
    assert.deepEqual(byKey(nov).revenue_usd.by_currency.map((c) => [c.currency, c.collected]), [['USD', '1500.00']]);
    const jan = (await ok({ month: '2027-01' })).data;
    assert.equal(jan.share_of_month_gone_pct, 0);
  } finally {
    await app.sql(`DELETE FROM monthly_targets; DELETE FROM fx_rates; DELETE FROM audit_log WHERE table_name = 'deals_all'`);
  }
});

test('non-admins are refused; invalid inputs', async () => {
  const run = runner(app.pool, { userId: 4 });
  await assert.rejects(run(TOOL, {}), (e) => e.code === 'FORBIDDEN');
  await expectError(app.base, tok, TOOL, { month: '2026-13' }, 'INVALID_ARGUMENT', 'month');
  await expectError(app.base, tok, TOOL, { month: '2026-12-01' }, 'INVALID_ARGUMENT', 'month');
  await expectError(app.base, tok, TOOL, { include_demo: true }, 'UNKNOWN_FIELD', 'include_demo');
});
