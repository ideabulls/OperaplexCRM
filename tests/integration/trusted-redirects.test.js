// Phase 1.1 B1: only AI apps returning to a trusted address can register or
// sign in. The Superadmin manages the list; changes are audited and logged.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('../helpers/context');
const { login } = require('../helpers/server');
const o = require('../helpers/oauth');

const MSG = "This app's address is not approved. Ask the OperaplexCRM Superadmin to approve it.";
let app, sup, adm;
before(async () => { app = await setup(); sup = await login(app.base, 'test_super'); adm = await login(app.base, 'test_admin'); });
after(async () => { await app.stop(); });

test('the migration trusts exactly Claude\'s two callback addresses', async () => {
  const rows = await app.sql(`SELECT redirect_uri FROM ai_trusted_redirects WHERE label = 'Claude' AND removed_at IS NULL ORDER BY 1`);
  assert.deepEqual(rows.map((r) => r.redirect_uri), ['https://claude.ai/api/mcp/auth_callback', 'https://claude.com/api/mcp/auth_callback']);
});

test('registering with a Claude callback succeeds and the app is marked trusted', async () => {
  const r = await o.register(app.base, { client_name: 'Claude', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] });
  assert.equal(r.status, 201);
  assert.equal((await app.sql('SELECT trusted FROM ai_clients WHERE id = $1', [r.body.client_id]))[0].trusted, 1);
});

test('any other address is refused with 400 and the message', async () => {
  for (const uris of [['https://evil.example/cb'], ['https://claude.ai/api/mcp/auth_callback', 'https://evil.example/cb'], ['https://claude.ai/api/mcp/auth_callback?x=1']]) {
    const r = await o.register(app.base, { redirect_uris: uris });
    assert.equal(r.status, 400, uris.join());
    assert.equal(r.body.error, 'invalid_redirect_uri');
    assert.equal(r.body.error_description, MSG);
  }
  const ev = (await app.sql(`SELECT * FROM ai_auth_events WHERE event = 'client_rejected' AND outcome = 'untrusted_redirect_uri'`));
  assert.ok(ev.length >= 3);
});

test('localhost is refused outside test mode', async () => {
  const { allTrusted } = require('../../lib/ai/trusted');
  assert.equal(await allTrusted(['http://localhost:3118/callback']), true, 'test mode');
  process.env.NODE_ENV = 'production';
  try { assert.equal(await allTrusted(['http://localhost:3118/callback']), false); } finally { process.env.NODE_ENV = 'test'; }
});

test('the 21st registration from one IP within an hour gets 429', async () => {
  const ip = '198.51.100.7';
  for (let i = 0; i < 20; i++) assert.equal((await o.register(app.base, {}, ip)).status, 201, 'registration ' + (i + 1));
  const r = await o.register(app.base, {}, ip);
  assert.equal(r.status, 429);
  assert.equal((await o.register(app.base, {}, '198.51.100.8')).status, 201, 'another IP is not affected');
});

test('the Allow page shows where the user will return to', async () => {
  const c = await app.conn('test_super');
  const qs = o.authorizeQuery(c.client_id, o.pkce().challenge);
  const page = await o.consentPage(app.base, qs, c.cookie);
  assert.match(page.html, /After you allow, you will return to: <b>ai-app\.example<\/b>/);
});

test('the Superadmin lists, adds and removes addresses; changes are audited and logged', async () => {
  const list = await sup.api('GET', '/api/ai/trusted-redirects');
  assert.equal(list.status, 200);
  assert.ok(list.body.some((t) => t.redirectUri === 'https://claude.ai/api/mcp/auth_callback' && t.addedBy === 'Built in'));
  assert.equal((await sup.api('POST', '/api/ai/trusted-redirects', { redirect_uri: 'https://*.imperium.example/cb' })).status, 400);
  assert.equal((await sup.api('POST', '/api/ai/trusted-redirects', { redirect_uri: 'http://imperium.example/cb' })).status, 400);
  const add = await sup.api('POST', '/api/ai/trusted-redirects', { redirect_uri: 'https://imperium.example/oauth/callback', label: 'Imperium' });
  assert.equal(add.status, 201);
  assert.equal((await sup.api('POST', '/api/ai/trusted-redirects', { redirect_uri: 'https://imperium.example/oauth/callback' })).status, 409);
  assert.equal((await o.register(app.base, { redirect_uris: ['https://imperium.example/oauth/callback'] })).status, 201);
  const a = (await app.sql(`SELECT * FROM audit_log WHERE table_name = 'ai_trusted_redirects' ORDER BY id DESC LIMIT 1`))[0];
  assert.equal(a.action, 'insert');
  assert.equal(a.actor_source, 'app');
  assert.equal(a.actor_user_id, 1);
  assert.equal((await sup.api('DELETE', '/api/ai/trusted-redirects/' + add.body.id)).status, 200);
  assert.equal((await sup.api('DELETE', '/api/ai/trusted-redirects/' + add.body.id)).status, 404);
  const ev = await app.sql(`SELECT event, user_id, detail FROM ai_auth_events WHERE event LIKE 'trusted_redirect_%' ORDER BY id`);
  assert.deepEqual(ev.map((e) => e.event), ['trusted_redirect_added', 'trusted_redirect_removed']);
  assert.equal(ev[0].user_id, 1);
  assert.equal(ev[0].detail.host, 'imperium.example');
});

test('removing an address stops new sign-ins at once; existing connections keep refreshing', async () => {
  const c = await app.conn('test_admin_ai');
  const id = (await app.sql(`SELECT id FROM ai_trusted_redirects WHERE redirect_uri = 'https://ai-app.example/callback'`))[0].id;
  assert.equal((await sup.api('DELETE', '/api/ai/trusted-redirects/' + id)).status, 200);
  try {
    const qs = o.authorizeQuery(c.client_id, o.pkce().challenge);
    const page = await o.consentPage(app.base, qs, c.cookie);
    assert.equal(page.status, 400);
    assert.match(page.html, /Cannot connect/);
    assert.match(page.html, /not approved/);
    const r = await o.token(app.base, { grant_type: 'refresh_token', refresh_token: c.refresh_token, client_id: c.client_id });
    assert.equal(r.status, 200, 'refresh still works');
  } finally {
    await app.sql(`INSERT INTO ai_trusted_redirects (redirect_uri, label) VALUES ('https://ai-app.example/callback', 'Test AI app')`);
  }
});

test('only the Superadmin may manage trusted addresses', async () => {
  assert.equal((await adm.api('GET', '/api/ai/trusted-redirects')).status, 403);
  assert.equal((await adm.api('POST', '/api/ai/trusted-redirects', { redirect_uri: 'https://x.example/cb' })).status, 403);
  assert.equal((await adm.api('DELETE', '/api/ai/trusted-redirects/1')).status, 403);
});
