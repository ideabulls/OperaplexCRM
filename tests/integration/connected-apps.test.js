// The "Connected AI apps" page API: /api/ai/*.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('../helpers/context');
const { login } = require('../helpers/server');
const { rpc } = require('../helpers/mcp');

let app, sa, ad, sales;
before(async () => {
  app = await setup();
  await app.conn('test_super');
  await app.conn('test_admin_ai');
  sa = (await login(app.base, 'test_super')).api;
  ad = (await login(app.base, 'test_admin_ai')).api;
  sales = (await login(app.base, 'test_sales')).api;
});
after(async () => { await app.stop(); });

test('signed-out requests get 401', async () => {
  const r = await fetch(app.base + '/api/ai/info');
  assert.equal(r.status, 401);
});

test('info: MCP address and whether this user may connect', async () => {
  const s = (await sa('GET', '/api/ai/info')).body;
  assert.equal(s.mcpUrl, app.base + '/mcp');
  assert.equal(s.canConnect, true);
  assert.equal(s.isSuperadmin, true);
  assert.equal((await ad('GET', '/api/ai/info')).body.canConnect, true);
  const x = (await sales('GET', '/api/ai/info')).body;
  assert.equal(x.canConnect, false);
  assert.equal(x.isSuperadmin, false);
});

test('connections: Superadmin sees everyone\'s, others only their own', async () => {
  const all = (await sa('GET', '/api/ai/connections')).body;
  assert.deepEqual([...new Set(all.map((c) => c.user.id))].sort(), [1, 2]);
  const mine = (await ad('GET', '/api/ai/connections')).body;
  assert.ok(mine.length && mine.every((c) => c.user.id === 2));
  assert.deepEqual((await sales('GET', '/api/ai/connections')).body, []);
  const c = all[0];
  for (const k of ['id', 'name', 'clientName', 'user', 'contactsRead', 'createdAt', 'lastUsedAt', 'revokedAt', 'calls7d']) assert.ok(k in c, k);
});

test('contact-details switch: Superadmin only', async () => {
  const id = (await ad('GET', '/api/ai/connections')).body[0].id;
  assert.equal((await ad('PATCH', `/api/ai/connections/${id}`, { contactsRead: true })).status, 403);
  assert.equal((await sa('PATCH', `/api/ai/connections/${id}`, { contactsRead: true })).status, 200);
  assert.equal((await app.sql('SELECT contacts_read FROM ai_connections WHERE id = $1', [id]))[0].contacts_read, 1);
  assert.equal((await sa('PATCH', '/api/ai/connections/99999', { contactsRead: true })).status, 404);
});

test('request log: Superadmin only', async () => {
  const c = await app.conn('test_super');
  await rpc(app.base, c.access_token, 'tools/call', { name: 'ceo_brief', arguments: {} });
  const log = await sa('GET', '/api/ai/requests');
  assert.equal(log.status, 200);
  assert.ok(log.body.some((l) => l.tool === 'ceo_brief' && l.outcome === 'ok'));
  for (const k of ['requestId', 'at', 'tool', 'arguments', 'outcome', 'rows', 'masked', 'ms', 'connection', 'user']) assert.ok(k in log.body[0], k);
  assert.equal((await ad('GET', '/api/ai/requests')).status, 403);
});

test('revoke: not someone else\'s (404), own works, and the token stops', async () => {
  const saConn = (await sa('GET', '/api/ai/connections')).body.find((c) => c.user.id === 1 && !c.revokedAt);
  assert.equal((await ad('POST', `/api/ai/connections/${saConn.id}/revoke`)).status, 404);
  const own = (await ad('GET', '/api/ai/connections')).body.find((c) => !c.revokedAt);
  assert.equal((await ad('POST', `/api/ai/connections/${own.id}/revoke`)).status, 200);
  const tok = (await app.conn('test_admin_ai')).access_token;
  assert.equal((await rpc(app.base, tok, 'tools/list', {})).status, 401);
});

test('revoke: Superadmin can disconnect anyone; revoked ones list last', async () => {
  const c = await app.conn('test_super');
  const saConn = (await sa('GET', '/api/ai/connections')).body.find((x) => x.user.id === 1 && !x.revokedAt);
  assert.equal((await sa('POST', `/api/ai/connections/${saConn.id}/revoke`)).status, 200);
  assert.equal((await rpc(app.base, c.access_token, 'tools/list', {})).status, 401);
  const list = (await sa('GET', '/api/ai/connections')).body;
  assert.ok(list.every((x) => x.revokedAt));
  assert.equal((await sa('POST', '/api/ai/connections/99999/revoke')).status, 404);
});
