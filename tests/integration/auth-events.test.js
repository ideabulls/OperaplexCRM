// Phase 1.1 C3: ai_auth_events, the sign-in and connection log. Never holds a
// password, code, token or a username that does not belong to a real user.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { setup } = require('../helpers/context');
const { login } = require('../helpers/server');
const o = require('../helpers/oauth');

let app, sup, adm;
const secrets = [];
before(async () => {
  app = await setup();
  sup = await login(app.base, 'test_super');
  adm = await login(app.base, 'test_admin');
});
after(async () => { await app.stop(); });

const events = async (event) => app.sql('SELECT * FROM ai_auth_events WHERE event = $1 ORDER BY id', [event]);
const fp = (t) => crypto.createHash('sha256').update(t).digest('hex').slice(0, 8);

test('a full connection writes registered, login, consent and token events', async () => {
  const c = await app.conn('test_admin_ai');
  secrets.push(c.access_token, c.refresh_token, c.code, c.verifier, 'testpass');
  for (const e of ['client_registered', 'login_ok', 'consent_shown', 'consent_allowed', 'token_issued']) {
    const rows = (await events(e)).filter((r) => r.client_id === c.client_id);
    assert.ok(rows.length >= 1, e);
  }
  const issued = (await events('token_issued')).find((r) => r.client_id === c.client_id);
  assert.equal(issued.token_fingerprint, fp(c.access_token));
  assert.equal(issued.user_id, 2);
  assert.match(issued.ip_hash, /^[0-9a-f]{64}$/);
  const allowed = (await events('consent_allowed')).find((r) => r.client_id === c.client_id);
  assert.equal(allowed.detail.contacts_read, false);
});

test('a wrong password keeps the username only when it is a real user', async () => {
  const reg = (await o.register(app.base)).body;
  const qs = o.authorizeQuery(reg.client_id, o.pkce().challenge);
  await o.signIn(app.base, qs, 'test_sales', 'wrong-password-1');
  await o.signIn(app.base, qs, 'nobody.typed.this@mail.example', 'wrong-password-2');
  secrets.push('wrong-password-1', 'wrong-password-2', 'nobody.typed.this');
  const rows = (await events('login_failed')).filter((r) => r.client_id === reg.client_id);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].username_key, 'test_sales');
  assert.equal(rows[0].user_id, 4);
  assert.equal(rows[1].username_key, null);
  assert.equal(rows[1].user_id, null);
});

test('denying consent is logged', async () => {
  const reg = (await o.register(app.base)).body;
  const qs = o.authorizeQuery(reg.client_id, o.pkce().challenge);
  const { cookie } = await o.signIn(app.base, qs, 'test_super');
  const page = await o.consentPage(app.base, qs, cookie);
  await o.allow(app.base, qs, cookie, page.html, { decision: 'deny' });
  assert.equal((await events('consent_denied')).filter((r) => r.client_id === reg.client_id).length, 1);
});

test('a rejected registration is logged', async () => {
  const r = await o.register(app.base, { redirect_uris: ['http://evil.example/cb'] });
  assert.equal(r.status, 400);
  assert.ok((await events('client_rejected')).length >= 1);
});

test('refresh is logged, and refresh reuse is detected', async () => {
  const c = await app.conn('test_super');
  const r1 = await o.token(app.base, { grant_type: 'refresh_token', refresh_token: c.refresh_token, client_id: c.client_id });
  assert.equal(r1.status, 200);
  secrets.push(r1.body.access_token, r1.body.refresh_token);
  assert.ok((await events('token_refreshed')).some((r) => r.token_fingerprint === fp(r1.body.access_token)));
  const r2 = await o.token(app.base, { grant_type: 'refresh_token', refresh_token: c.refresh_token, client_id: c.client_id });
  assert.equal(r2.status, 400);
  assert.ok((await events('refresh_reuse_detected')).some((r) => r.token_fingerprint === fp(c.refresh_token)));
});

test('code reuse is logged with the revoke', async () => {
  const c = await app.conn('test_super', { contacts: true });
  await o.token(app.base, { grant_type: 'authorization_code', code: c.code, code_verifier: c.verifier, client_id: c.client_id, redirect_uri: o.REDIRECT });
  assert.ok((await events('code_reuse_detected')).some((r) => r.client_id === c.client_id));
  assert.ok((await events('connection_revoked')).some((r) => r.client_id === c.client_id));
});

test('a bad bearer token is logged once a minute per token', async () => {
  const bad = 'not-a-real-token-' + Date.now();
  secrets.push(bad);
  for (let i = 0; i < 3; i++) {
    const r = await fetch(app.base + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + bad }, body: '{}' });
    assert.equal(r.status, 401);
  }
  assert.equal((await events('token_rejected')).filter((r) => r.token_fingerprint === fp(bad)).length, 1);
});

test('initialize and tools/list are logged with the client name', async () => {
  const c = await app.conn('test_admin_ai');
  const post = (body) => fetch(app.base + '/mcp', {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + c.access_token }, body: JSON.stringify(body),
  }).then((r) => r.text());
  await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', clientInfo: { name: 'Claude', version: '1.0' }, capabilities: {} } });
  await post({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
  const init = (await events('mcp_initialize')).pop();
  assert.equal(init.detail.client_name, 'Claude');
  assert.equal((await events('tools_listed')).pop().user_id, 2);
});

test('the contacts switch and a revoke from the app are logged', async () => {
  await app.conn('test_admin_ai');
  const id = (await app.sql('SELECT id FROM ai_connections WHERE user_id = 2 AND revoked_at IS NULL ORDER BY id DESC LIMIT 1'))[0].id;
  await sup.api('PATCH', '/api/ai/connections/' + id, { contactsRead: true });
  const ch = (await events('contacts_setting_changed')).pop();
  assert.equal(ch.connection_id, id);
  assert.equal(ch.user_id, 1);
  assert.equal(ch.detail.contacts_read, true);
  await sup.api('POST', `/api/ai/connections/${id}/revoke`);
  const rv = (await events('connection_revoked')).pop();
  assert.equal(rv.connection_id, id);
  assert.equal(rv.detail.by, 'user');
});

test('the Superadmin can list and filter security events; others cannot', async () => {
  const all = await sup.api('GET', '/api/ai/auth-events');
  assert.equal(all.status, 200);
  assert.ok(all.body.length > 5);
  assert.ok(new Date(all.body[0].at) >= new Date(all.body[all.body.length - 1].at), 'newest first');
  const only = await sup.api('GET', '/api/ai/auth-events?event=login_failed&limit=1');
  assert.equal(only.body.length, 1);
  assert.equal(only.body[0].event, 'login_failed');
  assert.equal((await sup.api('GET', '/api/ai/auth-events?event=nope')).status, 400);
  assert.equal((await adm.api('GET', '/api/ai/auth-events')).status, 403);
});

test('secret scan: no password, code, verifier, token or unknown username anywhere in the log', async () => {
  const dump = JSON.stringify(await app.sql('SELECT * FROM ai_auth_events'));
  for (const s of secrets) if (s) assert.ok(!dump.includes(s), 'leaked: ' + s.slice(0, 6) + '…');
});
