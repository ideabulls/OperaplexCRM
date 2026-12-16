// Phase 2 tool: receivables_ageing. Fixed date 2026-12-15.
const TOOL = 'receivables_ageing';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup, runner } = require('../../helpers/context');
const { expectOk, expectError } = require('../../helpers/mcp');

let app, tok;
const ok = (args) => expectOk(app.base, tok, TOOL, args);
before(async () => { app = await setup(); tok = (await app.conn('test_super')).access_token; });
after(async () => { await app.stop(); });

test('fixture: only the part-paid clinic invoice is owed, dated from its move to Invoiced', async () => {
  const { data } = await ok({});
  assert.equal(data.today, '2026-12-15');
  assert.deepEqual(data.totals, [{ currency: 'EUR', outstanding: '8000.00', deals: 1, buckets: { days_0_30: '8000.00', days_31_60: '0.00', days_61_90: '0.00', days_over_90: '0.00' } }]);
  assert.equal(data.largest.length, 1);
  const d = data.largest[0];
  assert.deepEqual([d.id, d.client.id, d.client.name, d.invoice_date, d.invoice_date_source, d.days, d.bucket], [3, 4, 'Nairobi Clinics', '2026-12-10', 'deal_history', 5, 'days_0_30']);
  assert.deepEqual(d.outstanding, { amount: '8000.00', currency: 'EUR' });
  assert.deepEqual(d.amount_paid, { amount: '4000.00', currency: 'EUR' });
  assert.deepEqual(d.client.contact_flags, []);
});

test('buckets add up, partial payments and the deal date fallback; Lost and paid deals never count', async () => {
  await app.sql(`INSERT INTO deals_all (id, lead_id, title, value, currency, stage, payment_status, amount_paid, deal_date) OVERRIDING SYSTEM VALUE VALUES
    (201, 1, 'Old kits',     1000, 'USD', 'Invoiced',     'Partially Paid', 250, '2026-09-01T10:00:00Z'),
    (202, 2, 'Pumps part 2', 50000, 'NGN', 'Invoiced',    'Unpaid',         0,   '2026-10-20T10:00:00Z'),
    (203, 1, 'Spares',       400, 'USD', 'Invoice Paid',  'Partially Paid', 100, '2026-11-10T10:00:00Z'),
    (204, 1, 'Lost invoice', 700, 'USD', 'Lost',          'Unpaid',         0,   '2026-09-01T10:00:00Z'),
    (205, 1, 'Quote only',   900, 'USD', 'Quoted',        'Unpaid',         0,   '2026-09-01T10:00:00Z'),
    (206, 1, 'Overpaid',     500, 'USD', 'Invoiced',      'Fully Paid',     600, '2026-09-01T10:00:00Z')`);
  try {
    const { data } = await ok({});
    const usd = data.totals.find((t) => t.currency === 'USD');
    // 201: 750 owed, 105 days; 203: 300 owed, 35 days
    assert.deepEqual(usd, { currency: 'USD', outstanding: '1050.00', deals: 2, buckets: { days_0_30: '0.00', days_31_60: '300.00', days_61_90: '0.00', days_over_90: '750.00' } });
    const ngn = data.totals.find((t) => t.currency === 'NGN');
    assert.deepEqual([ngn.outstanding, ngn.buckets.days_31_60], ['50000.00', '50000.00'], '56 days');
    for (const t of data.totals) {
      const sum = Object.values(t.buckets).reduce((s, v) => s + Number(v), 0);
      assert.equal(sum.toFixed(2), t.outstanding, t.currency);
    }
    assert.equal(data.deals_owing, 4);
    assert.ok(!data.largest.some((d) => [204, 205, 206].includes(d.id)));
    const old = data.largest.find((d) => d.id === 201);
    assert.deepEqual([old.invoice_date, old.invoice_date_source, old.days, old.bucket], ['2026-09-01', 'deal_date', 105, 'days_over_90']);
    // the largest of each currency first: EUR 8000, NGN 50000, USD 750, then USD 300
    assert.deepEqual(data.largest.map((d) => d.id), [3, 202, 201, 203]);

    assert.deepEqual((await ok({ currency: 'USD' })).data.largest.map((d) => d.id), [201, 203]);
    assert.deepEqual((await ok({ min_amount: 750 })).data.largest.map((d) => d.id), [3, 202, 201]);
    assert.equal((await ok({ min_amount: 1e9 })).data.totals.length, 0);
    assert.match((await ok({ currency: 'GBP' })).data.note, /Nobody owes/);
  } finally {
    await app.sql(`DELETE FROM deals_all WHERE id > 200`);
  }
});

test('demo records, record access and non-admin visibility', async () => {
  await app.sql(`UPDATE deals_all SET stage = 'Invoiced', amount_paid = 0 WHERE id = 9`);
  try {
    assert.equal((await ok({})).data.deals_owing, 1, 'demo deal 9 left out');
    const demo = (await ok({ include_demo: true })).data;
    assert.deepEqual(demo.largest.map((d) => [d.id, d.is_demo]), [[3, false], [9, true]]);
  } finally {
    await app.sql(`UPDATE deals_all SET stage = 'Negotiated' WHERE id = 9`);
  }
  const r = await ok({});
  const rows = await app.sql('SELECT entity, entity_id FROM ai_record_access WHERE request_id = $1 ORDER BY 1, 2', [r.meta.request_id]);
  assert.deepEqual(rows.map((x) => [x.entity, Number(x.entity_id)]), [['deal', 3], ['lead', 4]]);

  const chidi = runner(app.pool, { userId: 4 }); // does not own lead 4
  assert.equal((await chidi(TOOL, {})).data.deals_owing, 0);
  const bola = runner(app.pool, { userId: 3 }); // owns lead 4
  assert.equal((await bola(TOOL, {})).data.deals_owing, 1);
});

test('invalid inputs', async () => {
  await expectError(app.base, tok, TOOL, { currency: 'usd' }, 'INVALID_ARGUMENT', 'currency');
  await expectError(app.base, tok, TOOL, { min_amount: -1 }, 'INVALID_ARGUMENT', 'min_amount');
  await expectError(app.base, tok, TOOL, { min_amount: 'lots' }, 'INVALID_ARGUMENT', 'min_amount');
  await expectError(app.base, tok, TOOL, { stage: 'Invoiced' }, 'UNKNOWN_FIELD', 'stage');
});
