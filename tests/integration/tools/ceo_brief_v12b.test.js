// Phase 2 PR 8: ceo_brief blocks targets, forecast and usd. Fixed date
// 2026-12-15. Fixture: pipeline USD 8000 (Quoted, deals 1 and 7), NGN 2.5m
// (Negotiated, deal 2), EUR 12000 (Invoiced, deal 3, 4000 paid); cash
// EUR 12000 / 4000 and USD 9500 / 9500 over 30 days.
const TOOL = 'ceo_brief';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup, runner } = require('../../helpers/context');
const { expectOk } = require('../../helpers/mcp');

let app, tok;
const ok = (args) => expectOk(app.base, tok, TOOL, args);
before(async () => { app = await setup(); tok = (await app.conn('test_super')).access_token; });
after(async () => { await app.stop(); });

test('no targets or rates yet: targets say no_target; USD totals are null with a note, never a guess', async () => {
  const { data } = await ok({ period: 'last_30_days' });
  assert.equal(data.targets.month, '2026-12');
  assert.deepEqual(data.targets.metrics.map((m) => [m.metric, m.target, m.status, m.percent_reached]),
    [['revenue_usd', null, 'no_target', null], ['new_leads', null, 'no_target', null], ['conversions', null, 'no_target', null]]);
  assert.match(data.targets.note, /No targets are set for 2026-12/);
  assert.deepEqual(data.forecast.months.map((m) => [m.month, m.partial, m.weighted_usd]), [['2026-12', true, '0.00'], ['2027-01', false, '0.00'], ['2027-02', false, '0.00']]);
  assert.deepEqual([data.forecast.slipped_deals, data.forecast.no_close_date_deals], [0, 4]);
  assert.equal(data.usd.month, '2026-12');
  assert.deepEqual(data.usd.missing_rates, ['EUR', 'NGN']);
  assert.deepEqual(data.usd.pipeline.map((x) => [x.currency, x.value_usd]), [['USD', '8000.00'], ['NGN', null], ['EUR', null]]);
  assert.deepEqual(data.usd.totals, { pipeline: null, cash_invoiced: null, cash_paid: null, receivables_outstanding: null });
  assert.match(data.usd.note, /No exchange rate for EUR, NGN in or before 2026-12/);
});

test('with targets, rates and close dates: matches targets_vs_actuals and pipeline_forecast', async () => {
  await app.sql(`INSERT INTO monthly_targets (month, metric, value) VALUES ('2026-12-01', 'new_leads', 10)`);
  await app.sql(`INSERT INTO fx_rates (month, currency, units_per_usd) VALUES ('2026-12-01', 'NGN', 1600), ('2026-11-01', 'EUR', 0.8)`);
  await app.sql(`UPDATE deals_all SET expected_close_date = '2026-12-20' WHERE id = 1`);   // USD 5000 x 20% = 1000
  await app.sql(`UPDATE deals_all SET expected_close_date = '2027-01-31' WHERE id = 2`);   // NGN 2.5m x 50% / 1600 = 781.25
  await app.sql(`UPDATE deals_all SET expected_close_date = '2026-12-01' WHERE id = 3`);   // slipped
  try {
    const { data } = await ok({ period: 'last_30_days' });
    const nl = data.targets.metrics.find((m) => m.metric === 'new_leads');
    assert.deepEqual([nl.target, nl.actual, nl.percent_reached, nl.status], [10, 4, 40, 'behind']);
    const tva = (await expectOk(app.base, tok, 'targets_vs_actuals', {})).data;
    assert.deepEqual(data.targets.metrics.map((m) => m.actual), tva.metrics.map((m) => m.actual));

    assert.deepEqual(data.forecast.months.map((m) => [m.month, m.weighted_usd, m.open_usd]),
      [['2026-12', '1000.00', '5000.00'], ['2027-01', '781.25', '1562.50'], ['2027-02', '0.00', '0.00']]);
    assert.deepEqual([data.forecast.slipped_deals, data.forecast.no_close_date_deals], [1, 1]);

    assert.deepEqual(data.usd.missing_rates, []);
    assert.equal(data.usd.note, null);
    assert.deepEqual(data.usd.pipeline.map((x) => [x.currency, x.value, x.value_usd, x.rate_month]),
      [['USD', '8000.00', '8000.00', null], ['NGN', '2500000.00', '1562.50', '2026-12'], ['EUR', '12000.00', '15000.00', '2026-11']]);
    assert.deepEqual(data.usd.cash, [
      { currency: 'EUR', invoiced_usd: '15000.00', paid_usd: '5000.00', outstanding_usd: '10000.00', rate_month: '2026-11' },
      { currency: 'USD', invoiced_usd: '9500.00', paid_usd: '9500.00', outstanding_usd: '0.00', rate_month: null }]);
    assert.deepEqual(data.usd.receivables, [{ currency: 'EUR', outstanding_usd: '10000.00', over_90_days_usd: '0.00', rate_month: '2026-11' }]);
    assert.deepEqual(data.usd.totals, { pipeline: '24562.50', cash_invoiced: '24500.00', cash_paid: '14500.00', receivables_outstanding: '10000.00' });
    // the 1.1 fields are untouched: currency totals stay in their own currency
    assert.deepEqual(data.cash.map((c) => Object.keys(c)), [['currency', 'invoiced', 'paid', 'outstanding'], ['currency', 'invoiced', 'paid', 'outstanding']]);
  } finally {
    await app.sql(`DELETE FROM monthly_targets; DELETE FROM fx_rates; UPDATE deals_all SET expected_close_date = NULL`);
  }
});

test('a later month\'s rate is never used', async () => {
  await app.sql(`INSERT INTO fx_rates (month, currency, units_per_usd) VALUES ('2027-01-01', 'EUR', 0.9)`);
  try {
    const { data } = await ok({ period: 'last_30_days' });
    assert.equal(data.usd.receivables[0].outstanding_usd, null);
    assert.ok(data.usd.missing_rates.includes('EUR'));
  } finally {
    await app.sql(`DELETE FROM fx_rates`);
  }
});

test('non-admins: no targets block; forecast and USD cover only their own records', async () => {
  const run = runner(app.pool, { userId: 4 });
  const { data } = await run(TOOL, { period: 'last_7_days', compare: true });
  assert.equal(data.targets, null);
  assert.ok(Array.isArray(data.forecast.months));
  assert.deepEqual(data.usd.receivables, []);
  assert.equal(data.forecast.no_close_date_deals + data.forecast.slipped_deals <= 4, true);
});

test('demo deals never reach the forecast or USD blocks', async () => {
  await app.sql(`UPDATE deals_all SET expected_close_date = '2026-12-31' WHERE id = 9`); // demo USD 7777
  try {
    const { data } = await ok({});
    assert.equal(data.forecast.months[0].weighted_usd, '0.00');
    assert.ok(!data.usd.pipeline.some((x) => x.value === '7777.00'));
  } finally {
    await app.sql(`UPDATE deals_all SET expected_close_date = NULL`);
  }
});
