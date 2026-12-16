// Phase 1.1 C3: sign-in and token events (ai_auth_events). Never stores a
// password, code or token: only fields named below are accepted, tokens are
// reduced to a fingerprint (first 8 hex characters of their SHA-256), IP
// addresses to a keyed hash, and a typed username is kept only when it belongs
// to a real user (D3).

const crypto = require('crypto');
const { query } = require('../../db');
const pii = require('./pii');

const EVENTS = new Set([
  'client_registered', 'client_rejected',
  'login_ok', 'login_failed', 'login_locked',
  'consent_shown', 'consent_allowed', 'consent_denied',
  'token_issued', 'token_refreshed',
  'code_reuse_detected', 'refresh_reuse_detected',
  'token_rejected',
  'mcp_initialize', 'tools_listed',
  'connection_revoked',
  'contacts_setting_changed', 'trusted_redirect_added', 'trusted_redirect_removed',
]);

function ipHash(req) {
  const ip = (req && req.ip) || '';
  if (!ip) return null;
  return crypto.createHmac('sha256', process.env.SESSION_SECRET || 'local-dev-only-secret').update(ip).digest('hex');
}

function fingerprint(token) {
  return token ? crypto.createHash('sha256').update(String(token)).digest('hex').slice(0, 8) : null;
}

const usernameKey = (u) => String(u || '').trim().toLowerCase().slice(0, 100);

// Small JSON details only: strings masked and cut, no nested objects.
function cleanDetail(d) {
  if (!d || typeof d !== 'object') return null;
  const out = {};
  for (const [k, v] of Object.entries(d)) {
    if (/pass|secret|token|code|verifier/i.test(k)) continue;
    if (v == null || typeof v === 'number' || typeof v === 'boolean') out[k] = v;
    else out[k] = pii.mask(String(v)).slice(0, 200);
  }
  return Object.keys(out).length ? out : null;
}

// fields: { outcome, clientId, connectionId, userId, username, token, detail }
async function authEvent(req, event, fields = {}) {
  if (!EVENTS.has(event)) throw new Error('unknown auth event ' + event);
  try {
    const fp = fingerprint(fields.token);
    if (event === 'token_rejected' && fp) {
      // at most one row per token fingerprint per minute
      const seen = (await query(
        `SELECT 1 FROM ai_auth_events WHERE event = 'token_rejected' AND token_fingerprint = $1 AND at > now() - interval '1 minute' LIMIT 1`, [fp])).rows[0];
      if (seen) return;
    }
    let userId = fields.userId || null;
    let key = null;
    if (fields.username) {
      const u = (await query('SELECT id FROM users WHERE lower(username) = $1', [usernameKey(fields.username)])).rows[0];
      if (u) { key = usernameKey(fields.username); userId = userId || u.id; }
    }
    const ua = req && req.get ? String(req.get('user-agent') || '').slice(0, 200) : null;
    await query(
      `INSERT INTO ai_auth_events (event, outcome, client_id, connection_id, user_id, username_key, ip_hash, user_agent, token_fingerprint, detail)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [event, String(fields.outcome || 'ok').slice(0, 100), fields.clientId ? String(fields.clientId).slice(0, 100) : null,
        fields.connectionId || null, userId, key, ipHash(req), ua || null, fp, cleanDetail(fields.detail)]);
  } catch (err) {
    pii.logError('ai_auth_events write failed:', err);
  }
}

module.exports = { authEvent, fingerprint, ipHash, EVENTS };
