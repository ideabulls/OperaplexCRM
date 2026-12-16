// Phase 1.1 C1: every change in audit_log says who made it and how
// (actor_user_id, actor_connection_id, actor_source app | ai | system | sql).

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('../helpers/context');
const { login } = require('../helpers/server');
const { call } = require('../helpers/mcp');
const { token, REDIRECT } = require('../helpers/oauth');

let app, sup;
before(async () => { app = await setup(); sup = await login(app.base, 'test_super'); });
after(async () => { await app.stop(); });

const lastAudit = async (table, rowId) =>
  (await app.sql('SELECT * FROM audit_log WHERE table_name = $1 AND row_id = $2 ORDER BY id DESC LIMIT 1', [table, String(rowId)]))[0];

test('a change made in the app records the signed-in user and source app', async () => {
  const r = await sup.api('PUT', '/api/leads/2', { notes: 'Called back on Tuesday' });
  assert.equal(r.status, 200);
  const a = await lastAudit('leads_all', 2);
  assert.equal(a.action, 'update');
  assert.equal(a.actor_source, 'app');
  assert.equal(a.actor_user_id, 1);
  assert.equal(a.actor_connection_id, null);
});

test('a change made straight in SQL records source sql with no user', async () => {
  await app.sql(`UPDATE leads_all SET notes = 'edited in the SQL editor' WHERE id = 3`);
  const a = await lastAudit('leads_all', 3);
  assert.equal(a.actor_source, 'sql');
  assert.equal(a.actor_user_id, null);
});

test('reads in the app write nothing to audit_log and leave no actor behind', async () => {
  const before = (await app.sql('SELECT count(*)::int AS n FROM audit_log'))[0].n;
  assert.equal((await sup.api('GET', '/api/leads')).status, 200);
  assert.equal((await app.sql('SELECT count(*)::int AS n FROM audit_log'))[0].n, before);
  // a later SQL change on a pooled connection is not blamed on the app user
  await app.sql(`UPDATE leads_all SET notes = 'second SQL edit' WHERE id = 3`);
  assert.equal((await lastAudit('leads_all', 3)).actor_source, 'sql');
});

test('a bad actor value falls back to sql', async () => {
  const rows = await app.sql(`
    WITH s AS (SELECT set_config('operaplex.actor_source', 'hacker', false))
    SELECT 1 FROM s`);
  assert.equal(rows.length, 1);
  await app.sql(`UPDATE leads_all SET notes = 'after a bad source' WHERE id = 3`);
  assert.equal((await lastAudit('leads_all', 3)).actor_source, 'sql');
  await app.sql(`SELECT set_config('operaplex.actor_source', '', false)`);
});

test('the contacts switch is audited on ai_connections, last_used_at is not', async () => {
  const c = await app.conn('test_admin_ai');
  const id = (await app.sql('SELECT id FROM ai_connections ORDER BY id DESC LIMIT 1'))[0].id;
  const count = async () => (await app.sql(`SELECT count(*)::int AS n FROM audit_log WHERE table_name = 'ai_connections' AND row_id = $1`, [String(id)]))[0].n;
  const n0 = await count();
  await call(app.base, c.access_token, 'ceo_brief', {}); // touches last_used_at
  assert.equal(await count(), n0, 'last_used_at changes are not audited');
  assert.equal((await sup.api('PATCH', '/api/ai/connections/' + id, { contactsRead: true })).status, 200);
  assert.equal(await count(), n0 + 1);
  const a = await lastAudit('ai_connections', id);
  assert.equal(a.actor_source, 'app');
  assert.equal(a.actor_user_id, 1);
  assert.equal(a.after.contacts_read, true);
});

test('roles changes are audited', async () => {
  await app.sql(`UPDATE roles SET description = coalesce(description, '') || ' (edited)' WHERE id = 1`);
  const a = (await app.sql(`SELECT * FROM audit_log WHERE table_name = 'roles' ORDER BY id DESC LIMIT 1`))[0];
  assert.equal(a.action, 'update');
  assert.equal(a.actor_source, 'sql');
});

test('a reused code revokes the connection with source system', async () => {
  const c = await app.conn('test_super');
  const conn = (await app.sql('SELECT id FROM ai_connections WHERE user_id = 1 ORDER BY id DESC LIMIT 1'))[0].id;
  const r = await token(app.base, { grant_type: 'authorization_code', code: c.code, code_verifier: c.verifier, client_id: c.client_id, redirect_uri: REDIRECT });
  assert.equal(r.status, 400);
  const a = await lastAudit('ai_connections', conn);
  assert.equal(a.actor_source, 'system');
  assert.equal(a.actor_connection_id, conn);
  assert.ok(a.after.revoked_at);
});

test('recent_activity shows actor and actor_source', async () => {
  const c = await app.conn('test_admin_ai');
  const since = new Date(Date.now() - 60 * 1000).toISOString();
  const r = await call(app.base, c.access_token, 'recent_activity', { since, entity: ['lead'] });
  const app2 = r.data.items.find((i) => i.entity_id === 2);
  assert.equal(app2.actor_source, 'app');
  assert.equal(app2.actor.full_name, 'Tess Super');
  const sql3 = r.data.items.find((i) => i.entity_id === 3);
  assert.equal(sql3.actor_source, 'sql');
});
