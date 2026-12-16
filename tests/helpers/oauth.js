// Plays the part of an AI app (Claude, ChatGPT): registers, signs in on the
// CRM's sign-in page, presses Allow, and swaps the code for tokens.

const crypto = require('crypto');

const REDIRECT = 'https://ai-app.example/callback';
const form = (o) => new URLSearchParams(o);

function pkce() {
  const verifier = crypto.randomBytes(40).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

// Each registration comes from its own made-up address (TEST-NET, RFC 5737),
// so the 20-per-hour limit (B1) only bites in the test that is about it.
const randomIp = () => `192.0.2.${1 + crypto.randomInt(254)}`;

async function register(base, body = {}, ip = randomIp()) {
  const r = await fetch(base + '/oauth/register', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
    body: JSON.stringify({ client_name: 'Test AI', redirect_uris: [REDIRECT], ...body }),
  });
  return { status: r.status, body: await r.json() };
}

function authorizeQuery(clientId, challenge, extra = {}) {
  return new URLSearchParams({
    response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge,
    code_challenge_method: 'S256', state: 'state-123', scope: 'crm.read', ...extra,
  });
}

// Signs in through the sign-in page; returns the session cookie.
async function signIn(base, qs, username, password = 'testpass') {
  const r = await fetch(base + '/oauth/login', {
    method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: form({ username, password, return_to: '/oauth/authorize?' + qs }),
  });
  return { status: r.status, cookie: (r.headers.get('set-cookie') || '').split(';')[0], html: await r.text().then((t) => (r.status === 303 ? '' : t)) };
}

async function consentPage(base, qs, cookie) {
  const r = await fetch(base + '/oauth/authorize?' + qs, { headers: { cookie }, redirect: 'manual' });
  return { status: r.status, html: await r.text() };
}

async function allow(base, qs, cookie, html, { contacts = false, decision = 'allow', csrf } = {}) {
  const m = /name="csrf" value="([^"]+)"/.exec(html);
  const body = form({ ...Object.fromEntries(qs), csrf: csrf !== undefined ? csrf : (m ? m[1] : ''), connection_name: 'Test connection', decision });
  if (contacts) body.set('contacts', '1');
  const r = await fetch(base + '/oauth/authorize', {
    method: 'POST', redirect: 'manual', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, body,
  });
  const loc = r.headers.get('location');
  return { status: r.status, location: loc ? new URL(loc) : null, html: loc ? '' : await r.text() };
}

async function token(base, params, headers = {}) {
  const r = await fetch(base + '/oauth/token', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: form(params),
  });
  return { status: r.status, body: await r.json() };
}

// The whole flow. Returns tokens plus what a test needs to replay steps.
async function connect(base, username, { contacts = false } = {}) {
  const reg = (await register(base)).body;
  const { verifier, challenge } = pkce();
  const qs = authorizeQuery(reg.client_id, challenge);
  const { cookie } = await signIn(base, qs, username);
  const page = await consentPage(base, qs, cookie);
  if (page.status !== 200) throw new Error(`${username} cannot connect: ${page.status}`);
  const a = await allow(base, qs, cookie, page.html, { contacts });
  const code = a.location.searchParams.get('code');
  const t = await token(base, { grant_type: 'authorization_code', code, code_verifier: verifier, client_id: reg.client_id, redirect_uri: REDIRECT });
  if (!t.body.access_token) throw new Error('no token: ' + JSON.stringify(t.body));
  return { ...t.body, client_id: reg.client_id, code, verifier, cookie };
}

module.exports = { REDIRECT, pkce, register, authorizeQuery, signIn, consentPage, allow, token, connect };
