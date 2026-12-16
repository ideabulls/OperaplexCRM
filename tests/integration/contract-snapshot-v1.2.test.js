// Phase 2 contract snapshot: the tools added by Phase 2 (spec v1.0). The 14
// tools of contract 1.1 keep their own snapshot (contract-snapshot.test.js),
// which must not change.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('../helpers/context');
const { rpc, expectOk } = require('../helpers/mcp');
const { matchSnapshot, shapeOf } = require('../helpers/snapshot');

const FILE = 'tools-v1.2.json';
const V11 = ['ceo_brief', 'search', 'list_pool_contacts', 'get_pool_contact', 'list_leads', 'get_lead', 'list_deals', 'get_deal',
  'pipeline_summary', 'list_tasks', 'team_overview', 'recent_activity', 'stalled_items', 'revenue_report'];
const SAMPLE = {
  ceo_brief: {}, // 1.1 tool with contract 1.2 additions
  whoami: {},
  data_quality_report: {},
  trend_series: { metric: 'new_leads' },
  funnel_report: { group_by: 'source' },
  receivables_ageing: {},
  upcoming_commitments: {},
  pipeline_forecast: {},
  targets_vs_actuals: {},
  sales_scorecard: {},
};
let app, tok;
before(async () => {
  app = await setup();
  tok = (await app.conn('test_super', { contacts: true })).access_token;
});
after(async () => { await app.stop(); });

test('tools/list: every tool is either a 1.1 tool or a Phase 2 tool in this snapshot', async () => {
  const r = await rpc(app.base, tok, 'tools/list', {});
  const all = r.body.result.tools;
  assert.deepEqual(all.map((t) => t.name).sort(), [...V11, ...Object.keys(SAMPLE).filter((n) => !V11.includes(n))].sort());
  const added = all.filter((t) => t.name in SAMPLE);
  for (const t of added) assert.equal(t.annotations.readOnlyHint, true, t.name);
  matchSnapshot(FILE, added, 'tools/list');
});

test('Phase 2 tools: output field names and types match the snapshot', async () => {
  const shapes = {};
  for (const name of Object.keys(SAMPLE).sort()) {
    const r = await expectOk(app.base, tok, name, SAMPLE[name]);
    const { request_id, generated_at, ...meta } = r.meta;
    shapes[name] = { data: shapeOf(r.data), meta: shapeOf(meta) };
  }
  matchSnapshot(FILE, shapes, 'outputs');
});
