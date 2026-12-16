// OAuth 2.1 sign-in for AI apps (Claude custom connectors, ChatGPT apps).
//
//   /.well-known/oauth-protected-resource[/mcp]  where to sign in (RFC 9728)
//   /.well-known/oauth-authorization-server      server metadata (RFC 8414)
//   POST /oauth/register                         dynamic client registration (RFC 7591)
//   GET/POST /oauth/authorize                    CRM login + "Allow" page, PKCE S256 only
//   POST /oauth/login                            the login form on that page
//   POST /oauth/token                            code -> tokens, refresh rotation
//
// Only SHA-256 hashes of codes and tokens are stored. Access tokens last 1
// hour, refresh tokens 30 days, and both die when the connection is revoked.

const express = require('express');
const crypto = require('crypto');
const { getPool, query } = require('../../db');
const { sha256, randomToken } = require('./util');
const pii = require('./pii');
const { authEvent, ipHash } = require('./authlog');
const trusted = require('./trusted');
const throttle = require('../throttle');
const actor = require('../actor');

const ACCESS_TTL = 3600;              // seconds
const REFRESH_TTL = 30 * 24 * 3600;   // seconds
const CODE_TTL = 600;                 // seconds

const router = express.Router();
const q = async (sql, params) => (await query(sql, params)).rows;

function baseUrl(req) {
  return (process.env.PUBLIC_BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
}

// Spec decision at freeze: Superadmin, or Admin users who also hold AI Assistant.
function canConnect(roles) {
  return roles.includes('Superadmin') || (roles.includes('Admin') && roles.includes('AI Assistant'));
}
function isAdminRoles(roles) {
  return roles.includes('Superadmin') || roles.includes('Admin');
}

async function rolesOf(userId) {
  return (await q(
    `SELECT r.name FROM roles r JOIN user_roles ur ON ur.role_id = r.id WHERE ur.user_id = $1`, [userId]
  )).map((r) => r.name);
}

function scopeString(connection, roles) {
  const s = ['crm.read'];
  if (connection.contacts_read) s.push('crm.contacts.read');
  if (isAdminRoles(roles)) s.push('crm.team.read');
  return s.join(' ');
}

// Bearer-token clients call from servers or tools; no cookies are involved.
function cors(req, res, next) {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type, Mcp-Protocol-Version, Mcp-Session-Id');
  res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.set('Access-Control-Expose-Headers', 'WWW-Authenticate, Mcp-Session-Id');
  if (req.method === 'OPTIONS') return res.status(204).end();
  next();
}

// ---- discovery ---------------------------------------------------------------

function resourceMetadata(req) {
  const base = baseUrl(req);
  return {
    resource: base + '/mcp',
    authorization_servers: [base],
    scopes_supported: ['crm.read', 'crm.contacts.read', 'crm.team.read'],
    bearer_methods_supported: ['header'],
    resource_name: 'OperaplexCRM',
  };
}

function serverMetadata(req) {
  const base = baseUrl(req);
  return {
    issuer: base,
    authorization_endpoint: base + '/oauth/authorize',
    token_endpoint: base + '/oauth/token',
    registration_endpoint: base + '/oauth/register',
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    scopes_supported: ['crm.read', 'crm.contacts.read', 'crm.team.read'],
  };
}

router.use(['/.well-known', '/oauth/register', '/oauth/token'], cors);
router.get(['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp'], (req, res) => res.json(resourceMetadata(req)));
router.get(['/.well-known/oauth-authorization-server', '/.well-known/oauth-authorization-server/mcp', '/.well-known/openid-configuration'],
  (req, res) => res.json(serverMetadata(req)));

// ---- dynamic client registration ---------------------------------------------

function okRedirect(u) {
  try {
    const x = new URL(u);
    if (x.hash) return false;
    if (x.protocol === 'https:') return true;
    return x.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(x.hostname);
  } catch (_) { return false; }
}

const REGISTER_LIMIT = 20; // per hour per IP (B1)
const NOT_APPROVED = "This app's address is not approved. Ask the OperaplexCRM Superadmin to approve it.";

router.post('/oauth/register', async (req, res) => {
  try {
    const b = req.body || {};
    const uris = b.redirect_uris;
    const ih = ipHash(req);
    if (ih) {
      const n = (await q(`SELECT count(*)::int AS n FROM ai_auth_events WHERE ip_hash = $1 AND event IN ('client_registered', 'client_rejected') AND at > now() - interval '1 hour'`, [ih]))[0].n;
      if (n >= REGISTER_LIMIT) {
        return res.status(429).set('Retry-After', '3600').json({ error: 'too_many_requests', error_description: 'Too many app registrations from this address. Try again in an hour.' });
      }
    }
    if (!Array.isArray(uris) || !uris.length || uris.length > 10 || !uris.every((u) => typeof u === 'string' && u.length <= 500 && okRedirect(u))) {
      await authEvent(req, 'client_rejected', { outcome: 'invalid_redirect_uri', detail: { client_name: String(b.client_name || '').slice(0, 100) } });
      return res.status(400).json({ error: 'invalid_redirect_uri', error_description: 'redirect_uris must be 1 to 10 https URLs (http only for localhost)' });
    }
    if (!(await trusted.allTrusted(uris))) {
      await authEvent(req, 'client_rejected', { outcome: 'untrusted_redirect_uri', detail: { client_name: String(b.client_name || '').slice(0, 100), redirect_hosts: uris.map((u) => new URL(u).host).join(' ') } });
      return res.status(400).json({ error: 'invalid_redirect_uri', error_description: NOT_APPROVED });
    }
    const method = ['client_secret_post', 'client_secret_basic'].includes(b.token_endpoint_auth_method) ? b.token_endpoint_auth_method : 'none';
    const name = String(b.client_name || 'AI app').trim().slice(0, 100) || 'AI app';
    const id = 'aic_' + randomToken(18);
    const secret = method === 'none' ? null : randomToken(32);
    await q(`INSERT INTO ai_clients (id, secret_hash, name, redirect_uris, trusted) VALUES ($1, $2, $3, $4, true)`, [id, secret ? sha256(secret) : null, name, uris]);
    const out = {
      client_id: id, client_id_issued_at: Math.floor(Date.now() / 1000), client_name: name, redirect_uris: uris,
      grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: method,
    };
    if (secret) Object.assign(out, { client_secret: secret, client_secret_expires_at: 0 });
    await authEvent(req, 'client_registered', { clientId: id, detail: { client_name: name, redirect_hosts: uris.map((u) => new URL(u).host).join(' ') } });
    res.status(201).set('Cache-Control', 'no-store').json(out);
  } catch (err) {
    pii.logError('oauth register error:', err);
    res.status(500).json({ error: 'server_error' });
  }
});

// ---- authorize: HTML pages -----------------------------------------------------

const h = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function pageHtml(title, body) {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${h(title)} · OperaplexCRM</title>
<style>
body{margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#0d0f14;color:#e7e9f2;display:flex;min-height:100vh;align-items:center;justify-content:center}
.box{background:#151820;border:1px solid #262a36;border-radius:14px;padding:28px;max-width:420px;width:calc(100% - 40px)}
h1{font-size:20px;margin:0 0 6px}p{color:#9ba3c4;font-size:14px;line-height:1.5}
label{display:block;font-size:13px;color:#9ba3c4;margin:14px 0 6px}
input[type=text],input[type=password]{width:100%;box-sizing:border-box;padding:10px 12px;border-radius:8px;border:1px solid #2f3545;background:#0d0f14;color:#e7e9f2;font-size:14px}
.row{display:flex;gap:10px;margin-top:20px}button{flex:1;padding:11px;border-radius:8px;border:0;font-size:14px;font-weight:600;cursor:pointer}
.allow{background:#4f7cff;color:#fff}.deny{background:#262a36;color:#e7e9f2}.err{color:#ff6b81;font-size:13px}
ul{color:#9ba3c4;font-size:14px;padding-left:18px}.check{display:flex;gap:8px;align-items:flex-start;margin-top:14px;font-size:13px;color:#c9cde0}
</style></head><body><div class="box">${body}</div></body></html>`;
}

function errorPage(res, status, msg) {
  if (res.headersSent) return;
  res.status(status).set('Cache-Control', 'no-store').send(pageHtml('Cannot connect', `<h1>Cannot connect</h1><p>${h(msg)}</p>`));
}

function redirectWith(res, redirectUri, params) {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v != null) u.searchParams.set(k, v);
  res.redirect(302, u.toString());
}

// Checks the request's client and redirect_uri. Returns { client, redirectUri }
// or sends an error page (never redirects to an unchecked URI).
async function checkClient(req, res, src) {
  const client = (await q('SELECT * FROM ai_clients WHERE id = $1', [String(src.client_id || '')]))[0];
  if (!client) { errorPage(res, 400, 'This AI app is not registered. Remove the connector and add it again.'); return null; }
  let redirectUri = src.redirect_uri;
  if (!redirectUri && client.redirect_uris.length === 1) redirectUri = client.redirect_uris[0];
  if (!redirectUri || !client.redirect_uris.includes(redirectUri)) { errorPage(res, 400, 'The return address of this AI app does not match its registration.'); return null; }
  // B1: checked on every sign-in, so removing a trusted address stops new
  // connections at once (existing ones keep refreshing).
  if (!(await trusted.allTrusted([redirectUri]))) { errorPage(res, 400, NOT_APPROVED); return null; }
  return { client, redirectUri };
}

const AUTH_FIELDS = ['response_type', 'client_id', 'redirect_uri', 'code_challenge', 'code_challenge_method', 'state', 'scope', 'resource'];

function hidden(src) {
  return AUTH_FIELDS.filter((k) => src[k] != null).map((k) => `<input type="hidden" name="${k}" value="${h(src[k])}">`).join('');
}

function authQuery(src) {
  const u = new URLSearchParams();
  AUTH_FIELDS.forEach((k) => { if (src[k] != null) u.set(k, src[k]); });
  return '/oauth/authorize?' + u.toString();
}

function loginPage(res, src, client, error) {
  res.set('Cache-Control', 'no-store').send(pageHtml('Sign in', `
<h1>Sign in to OperaplexCRM</h1>
<p><b>${h(client.name)}</b> wants to read your CRM data. Sign in to continue.</p>
${error ? `<p class="err">${h(error)}</p>` : ''}
<form method="post" action="/oauth/login">
<input type="hidden" name="return_to" value="${h(authQuery(src))}">
<label>Username</label><input type="text" name="username" autocomplete="username" required autofocus>
<label>Password</label><input type="password" name="password" autocomplete="current-password" required>
<div class="row"><button class="allow" type="submit">Sign in</button></div>
</form>`));
}

async function handleAuthorize(req, res, src) {
  const ok = await checkClient(req, res, src);
  if (!ok) return;
  const { client, redirectUri } = ok;
  const fail = (error, desc) => redirectWith(res, redirectUri, { error, error_description: desc, state: src.state, iss: baseUrl(req) });
  if (src.response_type !== 'code') return fail('unsupported_response_type', 'only response_type=code is supported');
  if (!src.code_challenge || src.code_challenge_method !== 'S256') return fail('invalid_request', 'PKCE with code_challenge_method=S256 is required');
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(src.code_challenge)) return fail('invalid_request', 'code_challenge is malformed');

  if (!req.session.userId) return loginPage(res, src, client, null);
  const user = (await q('SELECT id, full_name, is_active FROM users WHERE id = $1', [req.session.userId]))[0];
  if (!user || !user.is_active) { req.session.userId = null; return loginPage(res, src, client, 'Your account is inactive.'); }
  const roles = await rolesOf(user.id);
  if (!canConnect(roles)) {
    res.status(403).set('Cache-Control', 'no-store').send(pageHtml('Not allowed', `
<h1>Your account can't connect AI apps</h1>
<p>Only the Superadmin, or an Admin who also has the <b>AI Assistant</b> role, can connect an AI app. Ask the Superadmin to add the role in User Management.</p>`));
    return null;
  }
  return { client, redirectUri, user, roles, fail };
}

router.get('/oauth/authorize', async (req, res) => {
  try {
    const r = await handleAuthorize(req, res, req.query);
    if (!r) return;
    const { client, user, roles, redirectUri } = r;
    const csrf = randomToken(18);
    req.session.oauthCsrf = csrf;
    await authEvent(req, 'consent_shown', { clientId: client.id, userId: user.id });
    const superadmin = roles.includes('Superadmin');
    res.set('Cache-Control', 'no-store').send(pageHtml('Allow access', `
<h1>Allow ${h(client.name)}?</h1>
<p>Signed in as <b>${h(user.full_name)}</b>. ${h(client.name)} will be able to <b>read</b> the CRM data your account can see:</p>
<ul><li>Database Pool, leads, deals and pipeline</li><li>Tasks, team activity and change history</li></ul>
<p>After you allow, you will return to: <b>${h(new URL(redirectUri).host)}</b></p>
<p>It cannot change, delete, export or send anything. Every request it makes is logged, and you can disconnect it any time in <b>Connected AI apps</b>.</p>
<form method="post" action="/oauth/authorize">
${hidden(req.query)}<input type="hidden" name="csrf" value="${h(csrf)}">
<label>Name for this connection</label><input type="text" name="connection_name" maxlength="60" value="${h(client.name.slice(0, 60))}">
${superadmin ? `<label class="check"><input type="checkbox" name="contacts" value="1"> Also show full emails, phone numbers and social links (otherwise they are hidden from the AI)</label>` : ''}
<div class="row"><button class="deny" name="decision" value="deny">Deny</button><button class="allow" name="decision" value="allow">Allow</button></div>
</form>`));
  } catch (err) {
    pii.logError('oauth authorize error:', err);
    errorPage(res, 500, 'Something went wrong. Please try again.');
  }
});

router.post('/oauth/authorize', async (req, res) => {
  try {
    const b = req.body || {};
    const r = await handleAuthorize(req, res, b);
    if (!r) return;
    const { client, redirectUri, user, roles, fail } = r;
    if (!b.csrf || b.csrf !== req.session.oauthCsrf) return errorPage(res, 400, 'This page expired. Go back to the AI app and start connecting again.');
    req.session.oauthCsrf = null;
    if (b.decision !== 'allow') {
      await authEvent(req, 'consent_denied', { clientId: client.id, userId: user.id });
      return fail('access_denied', 'the user denied access');
    }
    const name = String(b.connection_name || client.name).trim().slice(0, 60) || client.name;
    const contacts = roles.includes('Superadmin') && b.contacts === '1';
    const conn = (await q(
      `INSERT INTO ai_connections (user_id, client_id, name, contacts_read) VALUES ($1, $2, $3, $4) RETURNING id`,
      [user.id, client.id, name, contacts]))[0];
    await authEvent(req, 'consent_allowed', { clientId: client.id, connectionId: conn.id, userId: user.id, detail: { contacts_read: contacts } });
    const code = randomToken(32);
    await q(
      `INSERT INTO ai_codes (code_hash, connection_id, client_id, redirect_uri, code_challenge, expires_at)
       VALUES ($1, $2, $3, $4, $5, now() + make_interval(secs => $6))`,
      [sha256(code), conn.id, client.id, redirectUri, b.code_challenge, CODE_TTL]);
    redirectWith(res, redirectUri, { code, state: b.state, iss: baseUrl(req) });
  } catch (err) {
    pii.logError('oauth authorize post error:', err);
    errorPage(res, 500, 'Something went wrong. Please try again.');
  }
});

router.post('/oauth/login', async (req, res) => {
  const b = req.body || {};
  const returnTo = String(b.return_to || '');
  if (!returnTo.startsWith('/oauth/authorize?')) return errorPage(res, 400, 'Start connecting again from the AI app.');
  const src = Object.fromEntries(new URLSearchParams(returnTo.slice('/oauth/authorize?'.length)));
  try {
    const user = (await q('SELECT * FROM users WHERE username = $1 AND is_active = true', [String(b.username || '').trim()]))[0];
    const r = await throttle.checkPassword('oauth', b.username, b.password, user, req);
    if (r.locked) {
      await authEvent(req, 'login_locked', { outcome: 'locked', clientId: src.client_id, username: b.username, detail: { minutes: r.locked } });
      const ok = await checkClient(req, res, src);
      if (!ok) return;
      return loginPage(res.status(429), src, ok.client, throttle.lockMessage(r.locked));
    }
    if (!r.ok) {
      await authEvent(req, 'login_failed', { outcome: 'wrong_username_or_password', clientId: src.client_id, username: b.username });
      const ok = await checkClient(req, res, src);
      if (!ok) return;
      return loginPage(res, src, ok.client, 'Wrong username or password.');
    }
    await authEvent(req, 'login_ok', { clientId: src.client_id, userId: user.id, username: user.username });
    const roles = await rolesOf(user.id);
    // New session id after sign-in (session fixation).
    req.session.regenerate((e) => {
      if (e) { pii.logError('oauth session regenerate error:', e); return errorPage(res, 500, 'Something went wrong. Please try again.'); }
      req.session.userId = user.id;
      req.session.roles = roles;
      req.session.save(() => res.redirect(303, returnTo));
    });
  } catch (err) {
    pii.logError('oauth login error:', err);
    errorPage(res, 500, 'Something went wrong. Please try again.');
  }
});

// ---- token endpoint -------------------------------------------------------------

function tokenError(res, status, error, desc) {
  res.status(status).set('Cache-Control', 'no-store').json({ error, error_description: desc });
}

async function issueTokens(connection, clientId, roles) {
  const access = randomToken(32);
  const refresh = randomToken(32);
  await q(
    `INSERT INTO ai_tokens (token_hash, kind, connection_id, client_id, expires_at) VALUES
       ($1, 'access', $3, $4, now() + make_interval(secs => $5)),
       ($2, 'refresh', $3, $4, now() + make_interval(secs => $6))`,
    [sha256(access), sha256(refresh), connection.id, clientId, ACCESS_TTL, REFRESH_TTL]);
  return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_TTL, refresh_token: refresh, scope: scopeString(connection, roles) };
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

router.post('/oauth/token', async (req, res) => {
  try {
    const b = req.body || {};
    let clientId = b.client_id, secret = b.client_secret;
    const basic = /^Basic\s+(.+)$/i.exec(req.get('authorization') || '');
    if (basic) {
      const [id, sec] = Buffer.from(basic[1], 'base64').toString().split(':');
      clientId = decodeURIComponent(id || ''); secret = decodeURIComponent(sec || '');
    }
    const client = (await q('SELECT * FROM ai_clients WHERE id = $1', [String(clientId || '')]))[0];
    if (!client) return tokenError(res, 401, 'invalid_client', 'unknown client_id');
    if (client.secret_hash && !(secret && safeEqual(sha256(secret), client.secret_hash))) return tokenError(res, 401, 'invalid_client', 'client authentication failed');

    if (b.grant_type === 'authorization_code') {
      const row = (await q('SELECT * FROM ai_codes WHERE code_hash = $1', [sha256(String(b.code || ''))]))[0];
      if (!row || row.client_id !== client.id) return tokenError(res, 400, 'invalid_grant', 'code is not valid');
      if (row.used_at) {
        // A code used twice may be stolen: shut the connection down.
        await actor.runAs({ source: 'system', connectionId: row.connection_id }, async () => {
          await q('UPDATE ai_connections SET revoked_at = coalesce(revoked_at, now()) WHERE id = $1', [row.connection_id]);
          await q('UPDATE ai_tokens SET revoked_at = now() WHERE connection_id = $1 AND revoked_at IS NULL', [row.connection_id]);
        });
        await authEvent(req, 'code_reuse_detected', { outcome: 'invalid_grant', clientId: client.id, connectionId: row.connection_id });
        await authEvent(req, 'connection_revoked', { clientId: client.id, connectionId: row.connection_id, detail: { by: 'system', reason: 'code reused' } });
        return tokenError(res, 400, 'invalid_grant', 'code was already used');
      }
      if (new Date(row.expires_at) < new Date()) return tokenError(res, 400, 'invalid_grant', 'code expired');
      if (b.redirect_uri && b.redirect_uri !== row.redirect_uri) return tokenError(res, 400, 'invalid_grant', 'redirect_uri does not match');
      const verifier = String(b.code_verifier || '');
      if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) || crypto.createHash('sha256').update(verifier).digest('base64url') !== row.code_challenge) {
        return tokenError(res, 400, 'invalid_grant', 'code_verifier does not match');
      }
      await q('UPDATE ai_codes SET used_at = now() WHERE code_hash = $1', [row.code_hash]);
      const conn = (await q('SELECT * FROM ai_connections WHERE id = $1 AND revoked_at IS NULL', [row.connection_id]))[0];
      if (!conn) return tokenError(res, 400, 'invalid_grant', 'connection was revoked');
      const tokens = await issueTokens(conn, client.id, await rolesOf(conn.user_id));
      await authEvent(req, 'token_issued', { clientId: client.id, connectionId: conn.id, userId: conn.user_id, token: tokens.access_token });
      return res.set('Cache-Control', 'no-store').json(tokens);
    }

    if (b.grant_type === 'refresh_token') {
      const row = (await q(
        `SELECT * FROM ai_tokens WHERE token_hash = $1 AND kind = 'refresh'`, [sha256(String(b.refresh_token || ''))]))[0];
      if (row && row.client_id === client.id && row.revoked_at) {
        await authEvent(req, 'refresh_reuse_detected', { outcome: 'invalid_grant', clientId: client.id, connectionId: row.connection_id, token: b.refresh_token });
      }
      if (!row || row.client_id !== client.id || row.revoked_at || new Date(row.expires_at) < new Date()) {
        return tokenError(res, 400, 'invalid_grant', 'refresh_token is not valid');
      }
      const conn = (await q('SELECT * FROM ai_connections WHERE id = $1 AND revoked_at IS NULL', [row.connection_id]))[0];
      if (!conn) return tokenError(res, 400, 'invalid_grant', 'connection was revoked');
      await q('UPDATE ai_tokens SET revoked_at = now() WHERE token_hash = $1', [row.token_hash]);
      const tokens = await issueTokens(conn, client.id, await rolesOf(conn.user_id));
      await authEvent(req, 'token_refreshed', { clientId: client.id, connectionId: conn.id, userId: conn.user_id, token: tokens.access_token });
      return res.set('Cache-Control', 'no-store').json(tokens);
    }

    return tokenError(res, 400, 'unsupported_grant_type', 'use authorization_code or refresh_token');
  } catch (err) {
    pii.logError('oauth token error:', err);
    tokenError(res, 500, 'server_error', 'try again');
  }
});

// ---- used by the MCP endpoint ----------------------------------------------------

// Returns { connection, user, roles } for a valid access token, or null.
async function verifyAccessToken(token) {
  if (!token) return null;
  const row = (await q(
    `SELECT t.connection_id FROM ai_tokens t
     WHERE t.token_hash = $1 AND t.kind = 'access' AND t.revoked_at IS NULL AND t.expires_at > now()`, [sha256(token)]))[0];
  if (!row) return null;
  const connection = (await q('SELECT * FROM ai_connections WHERE id = $1 AND revoked_at IS NULL', [row.connection_id]))[0];
  if (!connection) return null;
  const user = (await q('SELECT id, full_name, initials, is_active FROM users WHERE id = $1', [connection.user_id]))[0];
  if (!user) return null;
  const app = (await q('SELECT name FROM ai_clients WHERE id = $1', [connection.client_id]))[0];
  return { connection, user, roles: await rolesOf(user.id), client: app ? app.name : '' };
}

module.exports = { router, cors, baseUrl, canConnect, isAdminRoles, verifyAccessToken, scopeString };
