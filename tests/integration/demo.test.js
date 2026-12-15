// Phase 1.1 Section E: demo records.
// Fixture demo rows: lead 9, deal 9 and tasks 9-10 (tagged by the inheritance
// trigger), pool 13. Every other fixture row is real.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('../helpers/context');
const { login } = require('../helpers/server');
const { expectOk, expectError } = require('../helpers/mcp');

let app, tok, since;
const ok = (name, args) => expectOk(app.base, tok, name, args);
const bad = (name, args, code, field) => expectError(app.base, tok, name, args, code, field);

before(async () => {
  app = await setup();
  tok = (await app.conn('test_super')).access_token;
  since = new Date(Date.now() - 60 * 1000).toISOString();
  await app.sql(`UPDATE leads_all SET notes = 'demo change' WHERE id = 9`);
  await app.sql(`UPDATE leads_all SET notes = 'real change' WHERE id = 2`);
});
after(async () => { await app.stop(); });

test('the fixture: deal 9 and tasks 9-10 were tagged by the inheritance trigger', async () => {
  const d = await app.sql(`SELECT id FROM deals_all WHERE is_demo ORDER BY id`);
  const t = await app.sql(`SELECT id FROM todos_all WHERE is_demo ORDER BY id`);
  assert.deepEqual(d.map((r) => Number(r.id)), [9]);
  assert.deepEqual(t.map((r) => Number(r.id)), [9, 10]);
});

const LISTS = [
  ['list_leads', {}, (d) => d.items, 9],
  ['list_deals', {}, (d) => d.items, 9],
  ['list_tasks', { state: 'any' }, (d) => d.items, 9],
  ['list_pool_contacts', {}, (d) => d.items, 13],
];

for (const [name, args, items, demoId] of LISTS) {
  test(`${name}: demo hidden by default, shown with include_demo`, async () => {
    const off = items((await ok(name, args)).data);
    assert.ok(off.every((i) => i.is_demo === false), 'no demo rows by default');
    assert.ok(!off.some((i) => i.id === demoId));
    const on = items((await ok(name, { ...args, include_demo: true })).data);
    const row = on.find((i) => i.id === demoId);
    assert.ok(row, `demo ${demoId} appears with include_demo`);
    assert.equal(row.is_demo, true);
    assert.ok(on.length > off.length);
  });
}

test('search: demo hidden by default, shown with include_demo', async () => {
  const off = (await ok('search', { query: 'Demo' })).data.results;
  assert.equal(off.length, 0);
  const on = (await ok('search', { query: 'Demo', include_demo: true })).data.results;
  assert.ok(on.length > 0 && on.every((r) => r.is_demo === true));
});

test('stalled_items: demo hidden by default, shown with include_demo', async () => {
  const args = { lead_days: 1, deal_days: 1 };
  const off = (await ok('stalled_items', args)).data;
  assert.ok([...off.leads, ...off.deals].every((i) => i.is_demo === false));
  const on = (await ok('stalled_items', { ...args, include_demo: true })).data;
  assert.ok([...on.leads, ...on.deals].some((i) => i.is_demo === true));
});

test('recent_activity: changes to demo records hidden unless include_demo', async () => {
  const rows = (d) => d.items.filter((i) => i.entity === 'lead').map((i) => i.entity_id).sort();
  const off = (await ok('recent_activity', { since })).data;
  assert.deepEqual(rows(off), [2]);
  const on = (await ok('recent_activity', { since, include_demo: true })).data;
  assert.deepEqual(rows(on), [2, 9]);
});

test('totals tools take no include_demo', async () => {
  await bad('ceo_brief', { include_demo: true }, 'UNKNOWN_FIELD', 'include_demo');
  await bad('pipeline_summary', { include_demo: true }, 'UNKNOWN_FIELD', 'include_demo');
  await bad('revenue_report', { from: '2026-01-01', to: '2026-12-15', include_demo: true }, 'UNKNOWN_FIELD', 'include_demo');
  await bad('team_overview', { include_demo: true }, 'UNKNOWN_FIELD', 'include_demo');
});

test('pipeline_summary never counts the demo deal (USD 7777)', async () => {
  const { data } = await ok('pipeline_summary', {});
  const neg = data.rows.filter((r) => r.stage === 'Negotiated');
  assert.ok(neg.every((r) => !String(r.value).includes('7777')));
});

test('get_* by id still return demo records, flagged', async () => {
  assert.equal((await ok('get_lead', { id: 9 })).data.is_demo, true);
  assert.equal((await ok('get_deal', { id: 9 })).data.is_demo, true);
  assert.equal((await ok('get_pool_contact', { id: 13 })).data.is_demo, true);
  assert.equal((await ok('get_lead', { id: 1 })).data.is_demo, false);
});

test('a cursor locks the demo mode', async () => {
  const first = await ok('list_leads', { limit: 2 });
  assert.ok(first.meta.next_cursor);
  await bad('list_leads', { limit: 2, include_demo: true, cursor: first.meta.next_cursor }, 'INVALID_CURSOR');
});

test('app responses carry isDemo', async () => {
  const { api } = await login(app.base, 'test_super');
  const leads = (await api('GET', '/api/leads')).body;
  assert.equal(leads.find((l) => l.id === 9).isDemo, true);
  assert.equal(leads.find((l) => l.id === 1).isDemo, false);
  const deals = (await api('GET', '/api/deals')).body;
  assert.equal(deals.find((d) => d.id === 9).isDemo, true);
  const todos = (await api('GET', '/api/todos?scope=all')).body;
  assert.equal(todos.find((t) => t.id === 10).isDemo, true);
  assert.equal(todos.find((t) => t.id === 1).isDemo, false);
  const pool = (await api('GET', '/api/dbrecords')).body;
  assert.equal(pool.find((r) => r.id === 13).isDemo, true);
});

test('tag endpoint: only Superadmin; bad type 400; unknown id 404', async () => {
  for (const who of ['test_admin_ai', 'test_admin', 'test_sales']) {
    const { api } = await login(app.base, who);
    assert.equal((await api('POST', '/api/demo/pool/1', { isDemo: true })).status, 403, who);
  }
  const { api } = await login(app.base, 'test_super');
  assert.equal((await api('POST', '/api/demo/user/1', { isDemo: true })).status, 400);
  assert.equal((await api('POST', '/api/demo/pool/abc', { isDemo: true })).status, 400);
  assert.equal((await api('POST', '/api/demo/pool/1', { isDemo: 'yes' })).status, 400);
  assert.equal((await api('POST', '/api/demo/pool/9999', { isDemo: true })).status, 404);
  assert.equal((await api('POST', '/api/demo/pool/12', { isDemo: true })).status, 404, 'deleted row');
  const unauth = await fetch(app.base + '/api/demo/pool/1', { method: 'POST' });
  assert.equal(unauth.status, 401);
});

test('tag endpoint: Superadmin tags and untags; the change is in audit_log', async () => {
  const { api } = await login(app.base, 'test_super');
  for (const [type, table] of [['pool', 'db_records_all'], ['task', 'todos_all'], ['deal', 'deals_all']]) {
    const r = await api('POST', `/api/demo/${type}/1`, { isDemo: true });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { type, id: 1, isDemo: true });
    const [row] = await app.sql(`SELECT is_demo FROM ${table} WHERE id = 1`);
    assert.equal(row.is_demo, 1);
    await api('POST', `/api/demo/${type}/1`, { isDemo: false });
  }
  const audit = await app.sql(`SELECT count(*)::int AS n FROM audit_log WHERE table_name = 'db_records_all' AND row_id = '1' AND action = 'update'`);
  assert.ok(audit[0].n >= 2);
});

test('lead tag follows to its deals and tasks, both ways; new children inherit', async () => {
  const { api } = await login(app.base, 'test_super');
  assert.equal((await api('POST', '/api/demo/lead/9', { isDemo: false })).status, 200);
  let d = await app.sql(`SELECT count(*)::int AS n FROM deals_all WHERE is_demo`);
  let t = await app.sql(`SELECT count(*)::int AS n FROM todos_all WHERE is_demo`);
  assert.equal(d[0].n, 0);
  assert.equal(t[0].n, 0);
  assert.equal((await api('POST', '/api/demo/lead/9', { isDemo: true })).status, 200);
  d = await app.sql(`SELECT id FROM deals_all WHERE is_demo ORDER BY id`);
  t = await app.sql(`SELECT id FROM todos_all WHERE is_demo ORDER BY id`);
  assert.deepEqual(d.map((r) => Number(r.id)), [9]);
  assert.deepEqual(t.map((r) => Number(r.id)), [9, 10]);
  const [nt] = await app.sql(`INSERT INTO todos_all (title, lead_id, user_id, created_by) VALUES ('new on demo', 9, 4, 4) RETURNING is_demo`);
  assert.equal(nt.is_demo, 1);
  const [rt] = await app.sql(`INSERT INTO todos_all (title, lead_id, user_id, created_by) VALUES ('new on real', 1, 4, 4) RETURNING is_demo`);
  assert.equal(rt.is_demo, 0);
  const [nd] = await app.sql(`INSERT INTO deals_all (lead_id, title, product, value, currency, stage, created_by) VALUES (9, 'x', 'y', 1, 'USD', 'Quoted', 4) RETURNING is_demo`);
  assert.equal(nd.is_demo, 1);
});
