// Who may use the AI tools, and which rows each user sees.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup, runner } = require('../helpers/context');
const { call, rpc } = require('../helpers/mcp');

let app;
before(async () => { app = await setup(); });
after(async () => { await app.stop(); });

const ids = (r) => r.data.items.map((i) => i.id).sort((a, b) => a - b);

test('Superadmin and Admin+AI Assistant connections can use every tool, team_overview included', async () => {
  for (const who of ['test_super', 'test_admin_ai']) {
    const c = await app.conn(who);
    const r = await call(app.base, c.access_token, 'team_overview', {});
    assert.ok(r.ok, who);
  }
});

test('removing the AI Assistant role stops a connected Admin at the next call', async () => {
  const c = await app.conn('test_admin_ai');
  await app.sql(`DELETE FROM user_roles WHERE user_id = 2 AND role_id = (SELECT id FROM roles WHERE name = 'AI Assistant')`);
  try {
    const r = await call(app.base, c.access_token, 'ceo_brief', {});
    assert.equal(r.error.code, 'FORBIDDEN');
  } finally {
    await app.sql(`INSERT INTO user_roles (user_id, role_id) SELECT 2, id FROM roles WHERE name = 'AI Assistant'`);
  }
  assert.ok((await call(app.base, c.access_token, 'ceo_brief', {})).ok, 'works again once the role is back');
});

test('inactive user: FORBIDDEN', async () => {
  const c = await app.conn('test_super');
  await app.sql('UPDATE users SET is_active = false WHERE id = 1');
  try {
    const r = await call(app.base, c.access_token, 'ceo_brief', {});
    assert.equal(r.error.code, 'FORBIDDEN');
    assert.equal(r.error.retryable, false);
  } finally {
    await app.sql('UPDATE users SET is_active = true WHERE id = 1');
  }
});

test('revoked connection: 401', async () => {
  const c = await app.conn('test_admin_ai');
  await app.sql('UPDATE ai_connections SET revoked_at = now() WHERE user_id = 2');
  const r = await rpc(app.base, c.access_token, 'tools/list', {});
  assert.equal(r.status, 401);
});

// Non-admin users never get past the sign-in page, but the tools still hide
// rows they do not own, in case roles change. These run the tools directly.
test('non-admin: leads only the ones they own', async () => {
  const run = runner(app.pool, { userId: 4 });
  assert.deepEqual(ids(await run('list_leads', {})), [1, 2, 5]);
  await assert.rejects(run('get_lead', { id: 4 }), (e) => e.code === 'NOT_FOUND');
  assert.equal((await run('get_lead', { id: 1 })).data.id, 1);
});

test('non-admin: deals only on leads they own', async () => {
  const run = runner(app.pool, { userId: 4 });
  assert.deepEqual(ids(await run('list_deals', {})), [1, 2, 4, 6]);
  await assert.rejects(run('get_deal', { id: 3 }), (e) => e.code === 'NOT_FOUND');
});

test('non-admin: only their own tasks; other scopes FORBIDDEN', async () => {
  const run = runner(app.pool, { userId: 4 });
  assert.deepEqual(ids(await run('list_tasks', { state: 'any' })), [1, 2, 7]);
  await assert.rejects(run('list_tasks', { scope: 'all' }), (e) => e.code === 'FORBIDDEN');
  await assert.rejects(run('list_tasks', { scope: 'user', user_id: 2 }), (e) => e.code === 'FORBIDDEN');
  const lead2 = await run('get_lead', { id: 2 });
  assert.deepEqual(lead2.data.tasks, [], 'tasks of others on a shared lead stay hidden');
});

test('non-admin: search, pipeline, brief and stalled items stay within their rows', async () => {
  const run = runner(app.pool, { userId: 4 });
  const s = await run('search', { query: 'Nairobi', types: ['lead'] });
  assert.equal(s.data.results.length, 0);
  const p = await run('pipeline_summary', {});
  assert.ok(!p.data.totals.some((t) => t.currency === 'EUR'), 'deal 3 (EUR) belongs to another owner');
  const other = await run('pipeline_summary', { owner_id: 2 });
  assert.deepEqual(other.data.rows, []);
  const b = await run('ceo_brief', {});
  assert.deepEqual(b.data.pipeline.map((x) => x.currency).sort(), ['NGN', 'USD']);
  assert.ok(!b.data.attention.some((a) => a.kind === 'overdue_task' && a.id !== 1));
  const st = await run('stalled_items', { lead_days: 1, deal_days: 1 });
  assert.ok(st.data.deals.every((d) => [1, 2].includes(d.id)));
});

test('non-admin: revenue by owner is refused; activity only on their rows', async () => {
  const run = runner(app.pool, { userId: 4 });
  await assert.rejects(run('revenue_report', { from: '2026-10-01', to: '2026-12-15', group_by: ['owner'] }), (e) => e.code === 'FORBIDDEN');
  const since = new Date(Date.now() - 60000).toISOString();
  await app.sql(`UPDATE leads_all SET temp = 'Warm' WHERE id = 4`);
  await app.sql(`UPDATE leads_all SET temp = 'Warm' WHERE id = 1`);
  await app.sql(`UPDATE todos_all SET priority = 'Low' WHERE id IN (2, 3)`);
  const act = await run('recent_activity', { since });
  const seen = act.data.items.map((i) => `${i.entity}:${i.entity_id}`).sort();
  assert.deepEqual(seen, ['lead:1', 'task:2']);
});

test('user with no leads sees no leads, deals or tasks', async () => {
  const run = runner(app.pool, { userId: 6 });
  assert.equal((await run('list_leads', {})).meta.total, 0);
  assert.equal((await run('list_deals', {})).meta.total, 0);
  assert.equal((await run('list_tasks', {})).meta.total, 0);
  const pool = await run('get_pool_contact', { id: 8 });
  assert.equal(pool.data.converted_lead, null, 'the converted lead is not theirs');
});
