// Phase 2B tool: pipeline_forecast. Fixed date 2026-12-15. Open fixture deals:
// 1 (USD 5000 Quoted), 2 (NGN 2,500,000 Negotiated), 3 (EUR 12000 Invoiced,
// 4000 paid), 7 (USD 3000 Quoted); demo deal 9 (USD 7777 Negotiated).
const TOOL = 'pipeline_forecast';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup, runner } = require('../../helpers/context');
const { expectOk, expectError } = require('../../helpers/mcp');

let app, tok;
const ok = (args) => expectOk(app.base, tok, TOOL, args);
before(async () => { app = await setup(); tok = (await app.conn('test_super')).access_token; });
after(async () => { await app.stop(); });

test('fixture: no close dates yet, so everything is counted as undated', async () => {
  const { data } = await ok({});
  assert.deepEqual(data.months.map((m) => [m.month, m.partial, m.by_currency.length]), [['2026-12', true, 0], ['2027-01', false, 0], ['2027-02', false, 0]]);
  assert.deepEqual(data.no_close_date, { count: 4, by_currency: [
    { currency: 'EUR', deals: 1, open_value: '8000.00' }, { currency: 'NGN', deals: 1, open_value: '2500000.00' }, { currency: 'USD', deals: 2, open_value: '8000.00' }] });
  assert.equal(data.slipped.count, 0);
  assert.deepEqual(data.stage_probabilities, { Quoted: 20, Negotiated: 50, Invoiced: 90, 'Invoice Paid': 100, Lost: 0 });
});

test('weighted figures match a hand calculation; USD from that month or the latest earlier rate; slipped deals listed', async () => {
  await app.sql(`UPDATE deals_all SET expected_close_date = '2026-12-20' WHERE id = 1`);   // USD 5000 x 20%
  await app.sql(`UPDATE deals_all SET expected_close_date = '2027-01-31' WHERE id = 2`);   // NGN 2.5m x 50%
  await app.sql(`UPDATE deals_all SET expected_close_date = '2026-12-01' WHERE id = 3`);   // passed: slipped
  await app.sql(`UPDATE deals_all SET expected_close_date = '2027-06-30' WHERE id = 7`);   // beyond 3 months
  await app.sql(`UPDATE deals_all SET expected_close_date = '2026-12-31' WHERE id = 9`);   // demo
  await app.sql(`INSERT INTO fx_rates (month, currency, units_per_usd) VALUES ('2026-12-01', 'NGN', 1600)`);
  try {
    const { data } = await ok({});
    const [dec, jan, feb] = data.months;
    assert.deepEqual(dec.by_currency, [{ currency: 'USD', deals: 1, open_value: '5000.00', weighted_value: '1000.00',
      usd: { open_value: '5000.00', weighted_value: '1000.00', units_per_usd: 1, rate_month: null } }]);
    assert.deepEqual(dec.usd_total, { open_value: '5000.00', weighted_value: '1000.00' });
    assert.deepEqual(jan.by_currency[0], { currency: 'NGN', deals: 1, open_value: '2500000.00', weighted_value: '1250000.00',
      usd: { open_value: '1562.50', weighted_value: '781.25', units_per_usd: 1600, rate_month: '2026-12' } });
    assert.equal(feb.by_currency.length, 0);
    assert.deepEqual(data.slipped.deals.map((d) => [d.id, d.expected_close_date, d.days_late, d.open_value.amount, d.client.name]), [[3, '2026-12-01', 14, '8000.00', 'Nairobi Clinics']]);
    assert.equal(data.closing_after_window, 1);
    assert.equal(data.no_close_date.count, 0);
    const six = (await ok({ months: 6 })).data;
    assert.deepEqual([six.months[5].month, six.closing_after_window], ['2027-05', 1], 'deal 7 closes in June, after a 6-month window');
    const demo = (await ok({ include_demo: true })).data.months[0].by_currency[0];
    assert.deepEqual([demo.deals, demo.open_value, demo.weighted_value], [2, '12777.00', '4888.50']);

    // win chances come from the table the Superadmin edits
    await app.sql(`UPDATE stage_probabilities SET probability_pct = 40 WHERE stage = 'Quoted'`);
    assert.equal((await ok({})).data.months[0].by_currency[0].weighted_value, '2000.00');
  } finally {
    await app.sql(`UPDATE stage_probabilities SET probability_pct = 20 WHERE stage = 'Quoted'`);
    await app.sql(`UPDATE deals_all SET expected_close_date = NULL`);
    await app.sql(`DELETE FROM fx_rates`);
  }
});

test('a missing rate gives usd null with a note, never a guess', async () => {
  await app.sql(`UPDATE deals_all SET expected_close_date = '2026-12-20' WHERE id IN (1, 2)`);
  try {
    const dec = (await ok({ months: 1 })).data.months[0];
    assert.equal(dec.usd_total, null);
    assert.equal(dec.by_currency.find((c) => c.currency === 'NGN').usd, null);
    assert.ok(dec.by_currency.find((c) => c.currency === 'USD').usd);
    assert.match(dec.note, /No exchange rate for NGN/);
    // a later month's rate is never used for an earlier month
    await app.sql(`INSERT INTO fx_rates (month, currency, units_per_usd) VALUES ('2027-01-01', 'NGN', 1600)`);
    assert.equal((await ok({ months: 1 })).data.months[0].usd_total, null);
  } finally {
    await app.sql(`UPDATE deals_all SET expected_close_date = NULL`);
    await app.sql(`DELETE FROM fx_rates`);
  }
});

test('record access and non-admin visibility', async () => {
  await app.sql(`UPDATE deals_all SET expected_close_date = '2026-12-01' WHERE id IN (1, 3)`);
  try {
    const r = await ok({});
    const rows = await app.sql('SELECT entity, entity_id FROM ai_record_access WHERE request_id = $1 ORDER BY 1, 2', [r.meta.request_id]);
    assert.deepEqual(rows.map((x) => [x.entity, Number(x.entity_id)]), [['deal', 1], ['deal', 3], ['lead', 1], ['lead', 4]]);
    const chidi = runner(app.pool, { userId: 4 }); // owns leads 1, 2, 5
    const mine = (await chidi(TOOL, { months: 3 })).data;
    assert.deepEqual(mine.slipped.deals.map((d) => d.id), [1]);
    assert.equal(mine.no_close_date.count, 1, 'deal 2');
  } finally {
    await app.sql(`UPDATE deals_all SET expected_close_date = NULL`);
  }
});

test('invalid inputs', async () => {
  await expectError(app.base, tok, TOOL, { months: 0 }, 'INVALID_ARGUMENT', 'months');
  await expectError(app.base, tok, TOOL, { months: 7 }, 'INVALID_ARGUMENT', 'months');
  await expectError(app.base, tok, TOOL, { currency: 'USD' }, 'UNKNOWN_FIELD', 'currency');
});
