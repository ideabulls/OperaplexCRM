// A4: contract snapshot. Fails when any tool's published input schema, or the
// field names and types of its output, change without the snapshot being
// updated on purpose. Such a change must also raise the contract version.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('../helpers/context');
const { rpc, expectOk } = require('../helpers/mcp');
const { matchSnapshot, shapeOf } = require('../helpers/snapshot');

const FILE = 'tools-v1.1.json';
// Contract 1.2 only adds to ceo_brief: a sentence at the end of its description
// and five output blocks. Taken off here, the 1.1 snapshot must still match.
const { BRIEF_V12_KEYS, BRIEF_V12_NOTE } = require('../../lib/ai/tools');
let app, tok;
before(async () => {
  app = await setup();
  tok = (await app.conn('test_super', { contacts: true })).access_token;
});
after(async () => { await app.stop(); });

const SAMPLE = {
  ceo_brief: {},
  search: { query: 'solar' },
  list_pool_contacts: {},
  get_pool_contact: { id: 8 },
  list_leads: {},
  get_lead: { id: 1 },
  list_deals: {},
  get_deal: { id: 3 },
  pipeline_summary: { group_by: 'stage_month' },
  list_tasks: { state: 'any' },
  team_overview: {},
  recent_activity: null, // set in the test: needs a recent change
  stalled_items: {},
  revenue_report: { from: '2026-10-01', to: '2026-12-15', group_by: ['month', 'product', 'owner'] },
};

test('tools/list matches the snapshot (names, descriptions, input schemas, annotations)', async () => {
  const r = await rpc(app.base, tok, 'tools/list', {});
  // The 14 tools of contract 1.1. Phase 2 tools are in contract-snapshot-v1.2.test.js.
  const tools = r.body.result.tools.filter((t) => t.name in SAMPLE);
  const brief = tools.find((t) => t.name === 'ceo_brief');
  assert.ok(brief.description.endsWith(BRIEF_V12_NOTE));
  brief.description = brief.description.slice(0, -BRIEF_V12_NOTE.length);
  assert.deepEqual(tools.map((t) => t.name).sort(), Object.keys(SAMPLE).sort());
  matchSnapshot(FILE, tools, 'tools/list');
});

test('each tool\'s output field names and types match the snapshot', async () => {
  const since = new Date(Date.now() - 60000).toISOString();
  await app.sql(`UPDATE leads_all SET status = 'Quoted' WHERE id = 1`);
  await app.sql(`INSERT INTO deal_events (deal_id, event_type, detail, done_by) VALUES (1, 'Value', 'Value updated: USD 6,000', 4)`);
  const shapes = {};
  for (const name of Object.keys(SAMPLE).sort()) {
    const args = name === 'recent_activity' ? { since } : SAMPLE[name];
    const r = await expectOk(app.base, tok, name, args);
    const { request_id, generated_at, ...meta } = r.meta;
    assert.ok(request_id && generated_at);
    if (name === 'ceo_brief') for (const k of BRIEF_V12_KEYS) { assert.ok(k in r.data, k); delete r.data[k]; }
    shapes[name] = { data: shapeOf(r.data), meta: shapeOf(meta) };
  }
  matchSnapshot(FILE, shapes, 'outputs');
});

test('the contract version in every answer is 1.2 (1.1 plus additions)', async () => {
  const r = await expectOk(app.base, tok, 'ceo_brief', {});
  assert.equal(r.meta.contract, '1.2');
});
