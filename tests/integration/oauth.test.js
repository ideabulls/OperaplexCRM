// OAuth sign-in for AI apps: discovery, registration, sign-in page, consent,
// CSRF, PKCE, tokens, refresh rotation, code reuse.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('../helpers/context');
const O = require('../helpers/oauth');
const { rpc } = require('../helpers/mcp');

let app;
before(async () => { app = await setup(); });
after(async () => { await app.stop(); });

async function startFlow(username) {
  const reg = (await O.register(app.base)).body;
  const p = O.pkce();
  const qs = O.authorizeQuery(reg.client_id, p.challenge);
  const s = await O.signIn(app.base, qs, username);
  return { reg, p, qs, cookie: s.cookie, signIn: s };
}

test('discovery documents point at this server', async () => {
  for (const path of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp']) {
    const r = await (await fetch(app.base + path)).json();
    assert.equal(r.resource, app.base + '/mcp');
    assert.deepEqual(r.authorization_servers, [app.base]);
  }
  for (const path of ['/.well-known/oauth-authorization-server', '/.well-known/openid-configuration']) {
    const r = await (await fetch(app.base + path)).json();
    assert.equal(r.issuer, app.base);
    assert.equal(r.token_endpoint, app.base + '/oauth/token');
    assert.deepEqual(r.code_challenge_methods_supported, ['S256']);
  }
});

test('CORS preflight is answered for the token endpoint', async () => {
  const r = await fetch(app.base + '/oauth/token', { method: 'OPTIONS' });
  assert.equal(r.status, 204);
  assert.equal(r.headers.get('access-control-allow-origin'), '*');
});

test('registration: public client, secret client, bad redirect URIs', async () => {
  const pub = await O.register(app.base);
  assert.equal(pub.status, 201);
  assert.match(pub.body.client_id, /^aic_/);
  assert.equal(pub.body.client_secret, undefined);
  const sec = await O.register(app.base, { token_endpoint_auth_method: 'client_secret_post' });
  assert.ok(sec.body.client_secret);
  for (const uris of [[], ['http://evil.example/cb'], ['https://x.example/cb#frag'], 'https://x.example', ['not a url']]) {
    const r = await O.register(app.base, { redirect_uris: uris });
    assert.equal(r.status, 400, JSON.stringify(uris));
    assert.equal(r.body.error, 'invalid_redirect_uri');
  }
  const local = await O.register(app.base, { redirect_uris: ['http://localhost:6274/cb'] });
  assert.equal(local.status, 201);
});

test('authorize shows the sign-in page first', async () => {
  const reg = (await O.register(app.base)).body;
  const qs = O.authorizeQuery(reg.client_id, O.pkce().challenge);
  const r = await fetch(app.base + '/oauth/authorize?' + qs);
  const html = await r.text();
  assert.equal(r.status, 200);
  assert.match(html, /Sign in to OperaplexCRM/);
});

test('authorize refuses unknown clients and unregistered redirect URIs without redirecting', async () => {
  const qs = O.authorizeQuery('aic_unknown', O.pkce().challenge);
  let r = await fetch(app.base + '/oauth/authorize?' + qs, { redirect: 'manual' });
  assert.equal(r.status, 400);
  const reg = (await O.register(app.base)).body;
  const qs2 = O.authorizeQuery(reg.client_id, O.pkce().challenge, { redirect_uri: 'https://evil.example/cb' });
  r = await fetch(app.base + '/oauth/authorize?' + qs2, { redirect: 'manual' });
  assert.equal(r.status, 400);
  assert.equal(r.headers.get('location'), null);
});

test('authorize requires PKCE S256 and response_type=code', async () => {
  const reg = (await O.register(app.base)).body;
  const cases = [
    [{ code_challenge_method: 'plain' }, 'invalid_request'],
    [{ code_challenge: 'short' }, 'invalid_request'],
    [{ response_type: 'token' }, 'unsupported_response_type'],
  ];
  for (const [extra, error] of cases) {
    const qs = O.authorizeQuery(reg.client_id, O.pkce().challenge, extra);
    const r = await fetch(app.base + '/oauth/authorize?' + qs, { redirect: 'manual' });
    assert.equal(r.status, 302);
    const loc = new URL(r.headers.get('location'));
    assert.equal(loc.searchParams.get('error'), error);
    assert.equal(loc.searchParams.get('state'), 'state-123');
  }
});

test('wrong password shows the sign-in page again with an error', async () => {
  const reg = (await O.register(app.base)).body;
  const qs = O.authorizeQuery(reg.client_id, O.pkce().challenge);
  const s = await O.signIn(app.base, qs, 'test_super', 'wrong-password');
  assert.equal(s.status, 200);
  assert.match(s.html, /Wrong username or password/);
});

test('sign-in refuses a return address outside /oauth/authorize', async () => {
  const r = await fetch(app.base + '/oauth/login', {
    method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ username: 'test_super', password: 'testpass', return_to: 'https://evil.example/' }),
  });
  assert.equal(r.status, 400);
});

test('inactive users cannot sign in', async () => {
  const f = await startFlow('test_inactive');
  assert.equal(f.signIn.status, 200);
  assert.match(f.signIn.html, /Wrong username or password/);
});

test('Admin without the AI Assistant role is refused', async () => {
  const f = await startFlow('test_admin');
  const page = await O.consentPage(app.base, f.qs, f.cookie);
  assert.equal(page.status, 403);
  assert.match(page.html, /AI Assistant/);
});

test('non-admin users are refused', async () => {
  const f = await startFlow('test_sales');
  const page = await O.consentPage(app.base, f.qs, f.cookie);
  assert.equal(page.status, 403);
});

test('Admin with AI Assistant gets crm.read and crm.team.read, no contacts box', async () => {
  const f = await startFlow('test_admin_ai');
  const page = await O.consentPage(app.base, f.qs, f.cookie);
  assert.equal(page.status, 200);
  assert.doesNotMatch(page.html, /name="contacts"/);
  const a = await O.allow(app.base, f.qs, f.cookie, page.html, { contacts: true });
  const t = await O.token(app.base, { grant_type: 'authorization_code', code: a.location.searchParams.get('code'), code_verifier: f.p.verifier, client_id: f.reg.client_id });
  assert.equal(t.body.scope, 'crm.read crm.team.read', 'contacts box is ignored for non-Superadmin');
  assert.equal(t.body.token_type, 'Bearer');
  assert.equal(t.body.expires_in, 3600);
});

test('Superadmin can allow contact details: crm.contacts.read', async () => {
  const c = await O.connect(app.base, 'test_super', { contacts: true });
  assert.equal(c.scope, 'crm.read crm.contacts.read crm.team.read');
});

test('Allow redirects back with code, state and issuer', async () => {
  const f = await startFlow('test_super');
  const page = await O.consentPage(app.base, f.qs, f.cookie);
  const a = await O.allow(app.base, f.qs, f.cookie, page.html);
  assert.equal(a.status, 302);
  assert.equal(a.location.origin + a.location.pathname, O.REDIRECT);
  assert.ok(a.location.searchParams.get('code'));
  assert.equal(a.location.searchParams.get('state'), 'state-123');
  assert.equal(a.location.searchParams.get('iss'), app.base);
});

test('Deny redirects back with access_denied', async () => {
  const f = await startFlow('test_super');
  const page = await O.consentPage(app.base, f.qs, f.cookie);
  const a = await O.allow(app.base, f.qs, f.cookie, page.html, { decision: 'deny' });
  assert.equal(a.location.searchParams.get('error'), 'access_denied');
});

test('consent without the CSRF value is refused', async () => {
  const f = await startFlow('test_super');
  await O.consentPage(app.base, f.qs, f.cookie);
  const a = await O.allow(app.base, f.qs, f.cookie, '', { csrf: '' });
  assert.equal(a.status, 400);
  const b = await O.allow(app.base, f.qs, f.cookie, '', { csrf: 'forged' });
  assert.equal(b.status, 400);
});

test('token: PKCE verifier mismatch is refused', async () => {
  const f = await startFlow('test_super');
  const page = await O.consentPage(app.base, f.qs, f.cookie);
  const a = await O.allow(app.base, f.qs, f.cookie, page.html);
  const t = await O.token(app.base, { grant_type: 'authorization_code', code: a.location.searchParams.get('code'), code_verifier: O.pkce().verifier, client_id: f.reg.client_id });
  assert.equal(t.status, 400);
  assert.equal(t.body.error, 'invalid_grant');
});

test('token: wrong redirect_uri, unknown code, unknown client, bad grant type', async () => {
  const f = await startFlow('test_super');
  const page = await O.consentPage(app.base, f.qs, f.cookie);
  const a = await O.allow(app.base, f.qs, f.cookie, page.html);
  const code = a.location.searchParams.get('code');
  let t = await O.token(app.base, { grant_type: 'authorization_code', code, code_verifier: f.p.verifier, client_id: f.reg.client_id, redirect_uri: 'https://other.example/cb' });
  assert.equal(t.body.error, 'invalid_grant');
  t = await O.token(app.base, { grant_type: 'authorization_code', code: 'nope', code_verifier: f.p.verifier, client_id: f.reg.client_id });
  assert.equal(t.body.error, 'invalid_grant');
  t = await O.token(app.base, { grant_type: 'authorization_code', code, code_verifier: f.p.verifier, client_id: 'aic_nobody' });
  assert.equal(t.status, 401);
  assert.equal(t.body.error, 'invalid_client');
  t = await O.token(app.base, { grant_type: 'password', client_id: f.reg.client_id });
  assert.equal(t.body.error, 'unsupported_grant_type');
});

test('token: an expired code is refused', async () => {
  const f = await startFlow('test_super');
  const page = await O.consentPage(app.base, f.qs, f.cookie);
  const a = await O.allow(app.base, f.qs, f.cookie, page.html);
  await app.sql(`UPDATE ai_codes SET expires_at = now() - interval '1 minute'`);
  const t = await O.token(app.base, { grant_type: 'authorization_code', code: a.location.searchParams.get('code'), code_verifier: f.p.verifier, client_id: f.reg.client_id });
  assert.equal(t.body.error, 'invalid_grant');
  assert.match(t.body.error_description, /expired/);
});

test('token: confidential clients must authenticate (post and basic)', async () => {
  const reg = (await O.register(app.base, { token_endpoint_auth_method: 'client_secret_basic' })).body;
  const p = O.pkce();
  const qs = O.authorizeQuery(reg.client_id, p.challenge);
  const { cookie } = await O.signIn(app.base, qs, 'test_super');
  const page = await O.consentPage(app.base, qs, cookie);
  const a = await O.allow(app.base, qs, cookie, page.html);
  const code = a.location.searchParams.get('code');
  let t = await O.token(app.base, { grant_type: 'authorization_code', code, code_verifier: p.verifier, client_id: reg.client_id, client_secret: 'wrong' });
  assert.equal(t.status, 401);
  const basic = 'Basic ' + Buffer.from(`${reg.client_id}:${reg.client_secret}`).toString('base64');
  t = await O.token(app.base, { grant_type: 'authorization_code', code, code_verifier: p.verifier }, { authorization: basic });
  assert.ok(t.body.access_token);
});

test('refresh works and rotates: the old refresh token is refused', async () => {
  const c = await O.connect(app.base, 'test_admin_ai');
  const r1 = await O.token(app.base, { grant_type: 'refresh_token', refresh_token: c.refresh_token, client_id: c.client_id });
  assert.ok(r1.body.access_token);
  assert.notEqual(r1.body.refresh_token, c.refresh_token);
  const r2 = await O.token(app.base, { grant_type: 'refresh_token', refresh_token: c.refresh_token, client_id: c.client_id });
  assert.equal(r2.body.error, 'invalid_grant');
  const r3 = await O.token(app.base, { grant_type: 'refresh_token', refresh_token: r1.body.refresh_token, client_id: 'aic_other' });
  assert.equal(r3.status, 401);
});

test('code reuse is refused and revokes the connection (401 with resource_metadata)', async () => {
  const c = await O.connect(app.base, 'test_super');
  const reuse = await O.token(app.base, { grant_type: 'authorization_code', code: c.code, code_verifier: c.verifier, client_id: c.client_id });
  assert.equal(reuse.body.error, 'invalid_grant');
  const r = await rpc(app.base, c.access_token, 'tools/list', {});
  assert.equal(r.status, 401);
  assert.match(r.headers.get('www-authenticate'), /resource_metadata=".*\/\.well-known\/oauth-protected-resource\/mcp"/);
  const again = await O.token(app.base, { grant_type: 'refresh_token', refresh_token: c.refresh_token, client_id: c.client_id });
  assert.equal(again.body.error, 'invalid_grant');
});

test('a connection revoked before the code is swapped gives no tokens', async () => {
  const f = await startFlow('test_super');
  const page = await O.consentPage(app.base, f.qs, f.cookie);
  const a = await O.allow(app.base, f.qs, f.cookie, page.html);
  await app.sql(`UPDATE ai_connections SET revoked_at = now() WHERE revoked_at IS NULL`);
  const t = await O.token(app.base, { grant_type: 'authorization_code', code: a.location.searchParams.get('code'), code_verifier: f.p.verifier, client_id: f.reg.client_id });
  assert.equal(t.body.error, 'invalid_grant');
});

test('only hashes of codes and tokens are stored', async () => {
  const c = await O.connect(app.base, 'test_super');
  const rows = await app.sql('SELECT token_hash FROM ai_tokens');
  assert.ok(rows.every((r) => r.token_hash !== c.access_token && r.token_hash.length === 64));
});
