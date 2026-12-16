// Phase 1.1 B3: sign-in throttling on the app login, the AI sign-in page and
// the change-password check, the same for real and unknown usernames.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('../helpers/context');
const { login } = require('../helpers/server');
const o = require('../helpers/oauth');

let app, sup;
before(async () => { app = await setup(); sup = await login(app.base, 'test_super'); });
after(async () => { await app.stop(); });

let ipN = 0;
const freshIp = () => `203.0.113.${++ipN}`;
const appLogin = async (username, password, ip = freshIp(), cookie) => {
  const r = await fetch(app.base + '/api/auth/login', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip, ...(cookie ? { cookie } : {}) },
    body: JSON.stringify({ username, password }),
  });
  return { status: r.status, body: await r.text(), cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
};
const LOCK = /^\{"error":"Too many sign-in attempts\. Try again in (\d+) minutes?\.","lockedMinutes":\d+\}$/;

test('the 6th wrong password within 15 minutes gets 429, and so does the right one', async () => {
  for (let i = 0; i < 5; i++) assert.equal((await appLogin('test_sales', 'wrong' + i)).status, 401, 'try ' + (i + 1));
  const sixth = await appLogin('test_sales', 'wrong5');
  assert.equal(sixth.status, 429);
  assert.match(sixth.body, LOCK);
  assert.equal(Number(LOCK.exec(sixth.body)[1]), 15);
  assert.equal((await appLogin('test_sales', 'testpass')).status, 429, 'correct password refused while locked');
  assert.equal((await appLogin('TEST_SALES ', 'testpass')).status, 429, 'case and spaces do not get around the lock');
});

test('the lock ends 15 minutes after the 5th failure', async () => {
  await app.sql(`UPDATE auth_attempts SET at = at - interval '16 minutes'`);
  assert.equal((await appLogin('test_sales', 'testpass')).status, 200);
});

test('a success resets the username count', async () => {
  for (let i = 0; i < 4; i++) await appLogin('test_admin', 'wrong');
  assert.equal((await appLogin('test_admin', 'testpass')).status, 200);
  for (let i = 0; i < 4; i++) assert.equal((await appLogin('test_admin', 'wrong')).status, 401);
  assert.equal((await appLogin('test_admin', 'testpass')).status, 200);
});

test('an unknown username gets exactly the same responses as a real one', async () => {
  const seq = async (u) => { const out = []; for (let i = 0; i < 7; i++) { const r = await appLogin(u, 'wrong'); out.push(r.status + r.body); } return out; };
  assert.deepEqual(await seq('nobody_here'), await seq('test_noleads'));
});

test('the 21st failure from one IP across different usernames is refused', async () => {
  const ip = '203.0.113.200';
  for (let i = 0; i < 20; i++) assert.equal((await appLogin('ghost' + i, 'wrong', ip)).status, 401, 'failure ' + (i + 1));
  assert.equal((await appLogin('test_admin_ai', 'testpass', ip)).status, 429);
  assert.equal((await appLogin('test_admin_ai', 'testpass', '203.0.113.201')).status, 200, 'another IP is fine');
});

test('the session cookie changes after a successful login', async () => {
  const first = await appLogin('test_admin_ai', 'testpass');
  const second = await appLogin('test_admin_ai', 'testpass', freshIp(), first.cookie);
  assert.ok(first.cookie && second.cookie);
  assert.notEqual(first.cookie, second.cookie);
});

test('the Superadmin sees the lock and can unlock for an immediate login', async () => {
  for (let i = 0; i < 5; i++) await appLogin('test_noleads', 'wrong');
  const users = (await sup.api('GET', '/api/users')).body;
  assert.ok(users.find((u) => u.username === 'test_noleads').loginLockedMinutes > 0);
  assert.equal(users.find((u) => u.username === 'test_super').loginLockedMinutes, 0);
  const adm = await login(app.base, 'test_admin');
  assert.equal((await adm.api('POST', '/api/users/6/unlock-login')).status, 403);
  assert.equal((await sup.api('POST', '/api/users/6/unlock-login')).status, 200);
  assert.equal((await appLogin('test_noleads', 'testpass')).status, 200);
});

test('the AI sign-in page is throttled the same way and logs login_locked', async () => {
  const reg = (await o.register(app.base)).body;
  const qs = o.authorizeQuery(reg.client_id, o.pkce().challenge);
  const post = (password) => fetch(app.base + '/oauth/login', {
    method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-for': freshIp() },
    body: new URLSearchParams({ username: 'test_admin_ai', password, return_to: '/oauth/authorize?' + qs }),
  }).then(async (r) => ({ status: r.status, html: await r.text(), cookie: (r.headers.get('set-cookie') || '').split(';')[0] }));
  for (let i = 0; i < 5; i++) assert.equal((await post('wrong')).status, 200);
  const locked = await post('testpass');
  assert.equal(locked.status, 429);
  assert.match(locked.html, /Too many sign-in attempts\. Try again in 15 minutes\./);
  const ev = (await app.sql(`SELECT * FROM ai_auth_events WHERE event = 'login_locked'`))[0];
  assert.equal(ev.username_key, 'test_admin_ai');
  assert.equal(ev.detail.minutes, 15);
  await sup.api('POST', '/api/users/2/unlock-login');
  const ok = await post('testpass');
  assert.equal(ok.status, 303);
  assert.ok(ok.cookie, 'a new session is issued');
});

test('the change-password check is throttled', async () => {
  const u = await login(app.base, 'test_sales');
  for (let i = 0; i < 5; i++) assert.equal((await u.api('POST', '/api/auth/change-password', { currentPassword: 'wrong', newPassword: 'newpass123' })).status, 400);
  const r = await u.api('POST', '/api/auth/change-password', { currentPassword: 'testpass', newPassword: 'newpass123' });
  assert.equal(r.status, 429);
  assert.match(r.body.error, /Too many sign-in attempts/);
});

test('auth_attempts never holds a typed username or password', async () => {
  const dump = JSON.stringify(await app.sql('SELECT * FROM auth_attempts'));
  for (const s of ['test_sales', 'nobody_here', 'ghost1', 'wrong', 'testpass']) assert.ok(!dump.includes(s), s);
  const rows = await app.sql('SELECT DISTINCT surface FROM auth_attempts ORDER BY 1');
  assert.deepEqual(rows.map((r) => r.surface), ['app', 'change_password', 'oauth']);
});
