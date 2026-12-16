// Contract 1.2 blocks of ceo_brief (Phase 2 PR 4): headlines, trend,
// receivables, upcoming, data_quality. Fixed date 2026-12-15.
const TOOL = 'ceo_brief';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup, runner } = require('../../helpers/context');
const { rpc, expectOk } = require('../../helpers/mcp');

let app, tok;
const ok = (args) => expectOk(app.base, tok, TOOL, args);
before(async () => { app = await setup(); tok = (await app.conn('test_super')).access_token; });
after(async () => { await app.stop(); });

test('headlines: worked out by the server, in a fixed order, with record ids, at most 5', async () => {
  const { data } = await ok({});
  assert.deepEqual(data.headlines.map((h) => h.kind), ['data_quality', 'biggest_change', 'oldest_receivable', 'hot_lead_quiet', 'overdue_tasks']);
  assert.deepEqual(data.headlines.map((h) => h.text), [
    'Data quality is poor, so treat the figures with care. 50% of the checked records have this problem: open leads with no next action (2 of 4).',
    'New leads rose from 0 to 3 compared with the previous 7 days.',
    'EUR 8,000.00 is still owed on Clinic equipment (Nairobi Clinics), 5 days after invoicing.',
    'Hot lead Lagos Agro Coop has had no action for 10 days.',
    '3 tasks are overdue; the oldest is 15 days late.',
  ]);
  assert.deepEqual(data.headlines[2].ids, [{ entity: 'deal', id: 3 }]);
  assert.deepEqual(data.headlines[4].ids.map((x) => x.id), [6, 5, 1]);
  const again = (await ok({})).data.headlines;
  assert.deepEqual(again, data.headlines, 'repeatable');
  const noCompare = (await ok({ compare: false })).data.headlines;
  assert.ok(!noCompare.some((h) => h.kind === 'biggest_change'));
});

test('trend, receivables, upcoming and data_quality blocks', async () => {
  const { data } = await ok({});
  assert.deepEqual([data.trend.interval, data.trend.weeks, data.trend.from, data.trend.to], ['week', 8, '2026-10-26', '2026-12-20']);
  assert.deepEqual(data.trend.new_leads.map((p) => p.value), [0, 0, 0, 1, 0, 1, 3, 0]); // leads 2 | 1 | 3, 5, 6
  assert.deepEqual(data.trend.deals_won.map((p) => p.value), [0, 0, 0, 0, 0, 0, 2, 0]);
  assert.equal(data.trend.new_leads[7].partial, true);
  assert.deepEqual(data.trend.cash_collected, []);
  assert.deepEqual(data.receivables, { deals_owing: 1, by_currency: [{ currency: 'EUR', outstanding: '8000.00', over_90_days: '0.00' }] });
  assert.deepEqual([data.upcoming.days, data.upcoming.until, data.upcoming.due, data.upcoming.overdue], [7, '2026-12-22', 1, 3]);
  assert.deepEqual(data.upcoming.tasks.map((t) => [t.id, t.due_date, t.assignee.id]), [[2, '2026-12-17', 4]]);
  assert.equal(data.data_quality.trust, 'poor');
  assert.equal(data.data_quality.top_problems.length, 3);
});

test('a quiet period says so instead of an empty list', async () => {
  const saved = process.env.AI_TEST_TODAY;
  process.env.AI_TEST_TODAY = '2027-06-15';
  try {
    const { data } = await ok({});
    assert.equal(data.leads.new + data.deals.new + data.deals.won + data.tasks.done_in_period, 0);
    const quiet = data.headlines.find((h) => h.kind === 'quiet_period');
    assert.match(quiet.text, /^Quiet period: no new leads, deals, wins, losses, completed tasks or new pool contacts in these 7 days\.$/);
    assert.ok(data.headlines.some((h) => h.kind === 'no_new_leads'));
    assert.match(data.headlines.find((h) => h.kind === 'no_new_leads').text, /^No new leads were added last week \(7 June to 13 June\)\.$/);
    assert.ok(data.headlines.length <= 5);
  } finally {
    process.env.AI_TEST_TODAY = saved;
  }
});

test('demo records never count; record access covers the ids the brief returns', async () => {
  const r = await ok({});
  assert.ok(!JSON.stringify(r.data.headlines).includes('Demo'));
  const rows = await app.sql('SELECT entity, entity_id FROM ai_record_access WHERE request_id = $1', [r.meta.request_id]);
  const seen = new Set(rows.map((x) => `${x.entity}:${Number(x.entity_id)}`));
  for (const h of r.data.headlines) for (const x of h.ids) assert.ok(seen.has(`${x.entity}:${x.id}`), `${x.entity}:${x.id}`);
  for (const t of r.data.upcoming.tasks) assert.ok(seen.has(`task:${t.id}`));
  assert.ok(!seen.has('lead:7'), 'data quality samples are not logged by the brief');
});

test('non-admins: no data_quality block, only their own records', async () => {
  const run = runner(app.pool, { userId: 4 });
  const { data } = await run(TOOL, { period: 'last_7_days', compare: true });
  assert.equal(data.data_quality, null);
  assert.ok(!data.headlines.some((h) => h.kind === 'data_quality'));
  assert.deepEqual(data.receivables, { deals_owing: 0, by_currency: [] });
  assert.deepEqual([data.upcoming.due, data.upcoming.overdue], [1, 1]);
});

test('server instructions: say so first when data quality is not good; contract 1.2', async () => {
  const r = await rpc(app.base, tok, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
  assert.match(r.body.result.instructions, /When ceo_brief's data_quality\.trust is not good, say so before giving any figures\./);
  const b = await ok({});
  assert.equal(b.meta.contract, '1.2');
  const list = await rpc(app.base, tok, 'tools/list', {});
  assert.match(list.body.result.tools.find((t) => t.name === TOOL).description, /first call for a weekly review/);
});
