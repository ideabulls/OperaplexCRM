// Tool 9: pipeline_summary.
const TOOL = 'pipeline_summary';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('../../helpers/context');
const { expectOk, expectError } = require('../../helpers/mcp');

let app, tok;
const ok = (args) => expectOk(app.base, tok, TOOL, args);
const bad = (args, code, field) => expectError(app.base, tok, TOOL, args, code, field);
before(async () => { app = await setup(); tok = (await app.conn('test_super')).access_token; });
after(async () => { await app.stop(); });

test('valid call: rows per stage and currency, totals and win rate', async () => {
  const { data } = await ok({});
  assert.deepEqual(data.rows.map((r) => r.stage), ['Quoted', 'Negotiated', 'Invoiced', 'Invoice Paid', 'Lost']);
  assert.deepEqual(data.win_rate, { won: 2, lost: 1, rate: 0.667 });
  assert.deepEqual(data.totals.map((t) => t.currency), ['EUR', 'NGN', 'USD']);
});

test('totals equal a direct SQL sum over visible, non-demo deals', async () => {
  const { data } = await ok({ deal_from: '2025-12-16', deal_to: '2026-12-15' });
  const direct = await app.sql(`SELECT currency, sum(value)::numeric(14,2)::text AS v, count(*)::int AS n FROM deals
    WHERE NOT is_demo AND deal_date >= '2025-12-15T23:00:00Z' AND deal_date < '2026-12-15T23:00:00Z' GROUP BY currency ORDER BY currency`);
  assert.deepEqual(data.totals.map((t) => [t.currency, t.value, t.count]), direct.map((r) => [r.currency, r.v, r.n]));
});

test('group_by stage_month adds the month', async () => {
  const { data } = await ok({ group_by: 'stage_month' });
  assert.ok(data.rows.every((r) => /^\d{4}-\d{2}$/.test(r.month)));
  assert.equal(data.rows[0].month, '2026-10');
});

test('include_closed false leaves out Invoice Paid and Lost', async () => {
  const { data } = await ok({ include_closed: false });
  assert.ok(data.rows.every((r) => !['Invoice Paid', 'Lost'].includes(r.stage)));
  assert.equal(data.win_rate.rate, null);
});

test('owner_id narrows to deals on that owner\'s leads', async () => {
  const { data } = await ok({ owner_id: 3 });
  assert.deepEqual(data.rows.map((r) => [r.stage, r.currency]), [['Invoiced', 'EUR']]);
});

test('invalid inputs', async () => {
  await bad({ group_by: 'month' }, 'INVALID_ARGUMENT', 'group_by');
  await bad({ deal_from: 'x' }, 'INVALID_ARGUMENT', 'deal_from');
  await bad({ deal_from: '2026-12-10', deal_to: '2026-12-01' }, 'INVALID_ARGUMENT', 'deal_to');
  await bad({ include_closed: 1 }, 'INVALID_ARGUMENT', 'include_closed');
  await bad({ owner_id: 0 }, 'INVALID_ARGUMENT', 'owner_id');
});
