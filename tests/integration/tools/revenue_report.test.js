// Tool 14: revenue_report.
const TOOL = 'revenue_report';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('../../helpers/context');
const { expectOk, expectError } = require('../../helpers/mcp');

let app, tok;
const ok = (args) => expectOk(app.base, tok, TOOL, args);
const bad = (args, code, field) => expectError(app.base, tok, TOOL, args, code, field);
before(async () => { app = await setup(); tok = (await app.conn('test_super')).access_token; });
after(async () => { await app.stop(); });

const RANGE = { from: '2026-10-01', to: '2026-12-15' };

test('valid call: per month and currency, never converted', async () => {
  const { data } = await ok(RANGE);
  const dec = data.rows.find((r) => r.month === '2026-12' && r.currency === 'USD');
  assert.deepEqual([dec.deals_won, dec.won_value, dec.collected, dec.outstanding], [2, '9500.00', '9500.00', '0.00']);
  const eur = data.totals.find((t) => t.currency === 'EUR');
  assert.deepEqual(eur, { currency: 'EUR', won_value: '0.00', collected: '4000.00', outstanding: '8000.00' });
  const ngn = data.rows.find((r) => r.month === '2026-12' && r.currency === 'NGN');
  assert.deepEqual([ngn.lost_count, ngn.lost_value], [1, '900000.00']);
});

test('group by product and by owner', async () => {
  const p = await ok({ ...RANGE, group_by: ['product'] });
  assert.ok(p.data.rows.every((r) => r.month === null && typeof r.product === 'string'));
  const o = await ok({ ...RANGE, group_by: ['owner'] });
  assert.ok(o.data.rows.some((r) => r.owner && r.owner.id === 4));
  assert.ok(o.data.rows.some((r) => r.owner === null), 'deals on unowned leads are grouped under no owner');
});

test('currency filter', async () => {
  const { data } = await ok({ ...RANGE, currency: 'EUR' });
  assert.ok(data.rows.every((r) => r.currency === 'EUR'));
});

test('invalid inputs', async () => {
  await bad({ from: '2026-01-01' }, 'INVALID_ARGUMENT', 'to');
  await bad({ to: '2026-01-01' }, 'INVALID_ARGUMENT', 'from');
  await bad({ from: '2026-12-15', to: '2026-12-01' }, 'INVALID_ARGUMENT', 'to');
  await bad({ ...RANGE, group_by: ['week'] }, 'INVALID_ARGUMENT', 'group_by');
  await bad({ ...RANGE, currency: 'Naira' }, 'INVALID_ARGUMENT', 'currency');
});
