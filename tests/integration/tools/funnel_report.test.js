// Phase 2 tool: funnel_report. Fixed date 2026-12-15; last_30_days is
// 16 November to 15 December.
const TOOL = 'funnel_report';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup, runner } = require('../../helpers/context');
const { expectOk, expectError } = require('../../helpers/mcp');

let app, tok;
const ok = (args) => expectOk(app.base, tok, TOOL, args);
const STEPS = ['pool_added', 'pool_converted', 'leads_created', 'leads_with_deal', 'deals_won'];
before(async () => { app = await setup(); tok = (await app.conn('test_super')).access_token; });
after(async () => { await app.stop(); });

test('counts and rates match the fixture', async () => {
  const { data } = await ok({});
  assert.deepEqual(data.period, { from: '2026-11-16', to: '2026-12-15', label: 'last_30_days' });
  assert.deepEqual(data.steps, STEPS);
  // pool 1, 2, 3, 6, 7, 9, 10, 11 added; pool 8 converted; leads 1, 3, 5, 6, 2;
  // deals for leads 1, 5, 6, 3; deals 4 and 6 won.
  assert.deepEqual(data.totals.counts, { pool_added: 8, pool_converted: 1, leads_created: 5, leads_with_deal: 4, deals_won: 2 });
  assert.deepEqual(data.totals.rates.map((r) => [r.from, r.to, r.pct]), [
    ['pool_added', 'pool_converted', 12.5],
    ['pool_converted', 'leads_created', 500],
    ['leads_created', 'leads_with_deal', 80],
    ['leads_with_deal', 'deals_won', 50],
  ]);
  assert.equal(data.groups, null);
  assert.match(data.note, /Activity based/);
});

test('every grouping adds up to the ungrouped totals, and rates round to 1 decimal', async () => {
  const flat = (await ok({ period: 'last_90_days' })).data.totals.counts;
  for (const group_by of ['source', 'country', 'owner']) {
    const { data } = await ok({ period: 'last_90_days', group_by });
    assert.deepEqual(data.totals.counts, flat, group_by);
    for (const st of STEPS) assert.equal(data.groups.reduce((s, g) => s + g.counts[st], 0), flat[st], `${group_by} ${st}`);
    for (const g of data.groups) for (const r of g.rates) assert.ok(r.pct === null || Math.round(r.pct * 10) === r.pct * 10);
  }
  const country = (await ok({ group_by: 'country' })).data.groups.find((g) => g.key === 'Nigeria');
  assert.equal(country.rates.find((r) => r.to === 'deals_won').pct, 66.7, '2 of 3');
});

test('groups: pool steps under Database Conversion; one owner per lead; no owner shown', async () => {
  const src = (await ok({ group_by: 'source' })).data.groups;
  const dc = src.find((g) => g.key === 'Database Conversion');
  assert.deepEqual([dc.counts.pool_added, dc.counts.pool_converted, dc.counts.leads_created], [8, 1, 1]);
  const ref = src.find((g) => g.key === 'Referral');
  assert.equal(ref.rates.find((r) => r.to === 'deals_won').pct, null, 'nothing to divide by');

  const own = (await ok({ group_by: 'owner' })).data.groups;
  const ada = own.find((g) => g.key === 2);
  assert.equal(ada.label, 'Ada Okafor');
  assert.equal(ada.counts.leads_created, 2, 'lead 2 (owners 2 and 4) counts under the lowest id, plus lead 6');
  assert.equal(own.find((g) => g.key === 4).counts.leads_created, 2);
  const none = own.find((g) => g.key === null);
  assert.deepEqual([none.label, none.counts.leads_created], ['No owner', 1]);
});

test('periods, demo records and non-admin visibility', async () => {
  const wk = (await ok({ period: 'last_7_days' })).data;
  assert.deepEqual(wk.period, { from: '2026-12-09', to: '2026-12-15', label: 'last_7_days' });
  assert.equal(wk.totals.counts.leads_created, 3);
  const demo = (await ok({ include_demo: true })).data.totals.counts;
  assert.deepEqual(demo, { pool_added: 9, pool_converted: 2, leads_created: 6, leads_with_deal: 5, deals_won: 3 });

  const run = runner(app.pool, { userId: 4 });
  const r = await run(TOOL, {});
  assert.deepEqual(r.data.totals.counts, { pool_added: null, pool_converted: null, leads_created: 3, leads_with_deal: 2, deals_won: 2 });
  assert.equal(r.data.totals.rates[0].pct, null);
  await assert.rejects(run(TOOL, { group_by: 'owner' }), (e) => e.code === 'FORBIDDEN');
});

test('invalid inputs', async () => {
  await expectError(app.base, tok, TOOL, { period: 'last_year' }, 'INVALID_ARGUMENT', 'period');
  await expectError(app.base, tok, TOOL, { group_by: 'industry' }, 'INVALID_ARGUMENT', 'group_by');
  await expectError(app.base, tok, TOOL, { from: '2026-01-01' }, 'UNKNOWN_FIELD', 'from');
});
