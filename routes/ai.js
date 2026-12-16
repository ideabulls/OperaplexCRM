// "Connected AI apps" page API.
//   GET  /api/ai/info                     MCP address and whether you may connect
//   GET  /api/ai/connections              yours (Superadmin: everyone's)
//   PATCH /api/ai/connections/:id         { contactsRead } — Superadmin only
//   POST /api/ai/connections/:id/revoke   owner or Superadmin
//   GET  /api/ai/requests                 last 200 AI requests — Superadmin only
//   GET  /api/ai/requests/:requestId      one request and the records it returned — Superadmin only
//   GET  /api/ai/record-access            ?entity=lead&id=6 — which AI requests returned a record — Superadmin only
//   GET  /api/ai/auth-events              ?event=&limit= — sign-in and connection events — Superadmin only
//   GET/POST/DELETE /api/ai/trusted-redirects  approved AI app return addresses — Superadmin only

const express = require('express');
const { getPool, query } = require('../db');
const { requireAuth } = require('./auth');
const oauth = require('../lib/ai/oauth');
const pii = require('../lib/ai/pii');
const { authEvent, EVENTS } = require('../lib/ai/authlog');
const trusted = require('../lib/ai/trusted');

const router = express.Router();
const q = async (sql, params) => (await query(sql, params)).rows;

const roles = (req) => req.session.roles || [];
const isSuper = (req) => roles(req).includes('Superadmin');

router.get('/info', requireAuth, (req, res) => {
  res.json({ mcpUrl: oauth.baseUrl(req) + '/mcp', canConnect: oauth.canConnect(roles(req)), isSuperadmin: isSuper(req) });
});

router.get('/connections', requireAuth, async (req, res) => {
  try {
    const rows = await q(
      `SELECT c.id, c.name, c.contacts_read, c.created_at, c.last_used_at, c.revoked_at, c.user_id,
              u.full_name, cl.name AS client_name,
              (SELECT count(*)::int FROM ai_requests r WHERE r.connection_id = c.id AND r.at > now() - interval '7 days') AS calls_7d
       FROM ai_connections c JOIN users u ON u.id = c.user_id JOIN ai_clients cl ON cl.id = c.client_id
       ${isSuper(req) ? '' : 'WHERE c.user_id = $1'}
       ORDER BY c.revoked_at IS NOT NULL, c.created_at DESC LIMIT 200`, isSuper(req) ? [] : [req.session.userId]);
    res.json(rows.map((r) => ({
      id: r.id, name: r.name, clientName: r.client_name, user: { id: r.user_id, fullName: r.full_name },
      contactsRead: !!r.contacts_read, createdAt: r.created_at, lastUsedAt: r.last_used_at, revokedAt: r.revoked_at, calls7d: r.calls_7d,
    })));
  } catch (err) {
    pii.logError('GET /ai/connections error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.patch('/connections/:id', requireAuth, async (req, res) => {
  if (!isSuper(req)) return res.status(403).json({ error: 'Only the Superadmin can change what an AI app may see' });
  try {
    const r = await q(`UPDATE ai_connections SET contacts_read = $1 WHERE id = $2 AND revoked_at IS NULL RETURNING id`, [!!req.body.contactsRead, Number(req.params.id)]);
    if (!r.length) return res.status(404).json({ error: 'Connection not found' });
    await authEvent(req, 'contacts_setting_changed', { connectionId: r[0].id, userId: req.session.userId, detail: { contacts_read: !!req.body.contactsRead } });
    res.json({ ok: true });
  } catch (err) {
    pii.logError('PATCH /ai/connections error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.post('/connections/:id/revoke', requireAuth, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const c = (await q('SELECT user_id FROM ai_connections WHERE id = $1', [id]))[0];
    if (!c || (!isSuper(req) && c.user_id !== req.session.userId)) return res.status(404).json({ error: 'Connection not found' });
    await q('UPDATE ai_connections SET revoked_at = coalesce(revoked_at, now()) WHERE id = $1', [id]);
    await q('UPDATE ai_tokens SET revoked_at = now() WHERE connection_id = $1 AND revoked_at IS NULL', [id]);
    await authEvent(req, 'connection_revoked', { connectionId: id, userId: req.session.userId, detail: { by: 'user' } });
    res.json({ ok: true });
  } catch (err) {
    pii.logError('POST /ai/connections/revoke error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/requests', requireAuth, async (req, res) => {
  if (!isSuper(req)) return res.status(403).json({ error: 'Only the Superadmin can see the AI request log' });
  try {
    const rows = await q(
      `SELECT r.request_id, r.at, r.tool, r.arguments, r.outcome, r.row_count, r.masked, r.duration_ms,
              c.name AS connection_name, u.full_name
       FROM ai_requests r LEFT JOIN ai_connections c ON c.id = r.connection_id LEFT JOIN users u ON u.id = r.user_id
       ORDER BY r.at DESC LIMIT 200`);
    res.json(rows.map((r) => ({
      requestId: r.request_id, at: r.at, tool: r.tool, arguments: r.arguments, outcome: r.outcome, rows: r.row_count,
      masked: !!r.masked, ms: r.duration_ms, connection: r.connection_name, user: r.full_name,
    })));
  } catch (err) {
    pii.logError('GET /ai/requests error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

const ENTITIES = ['pool', 'lead', 'deal', 'task', 'user'];

router.get('/requests/:requestId', requireAuth, async (req, res) => {
  if (!isSuper(req)) return res.status(403).json({ error: 'Only the Superadmin can see the AI request log' });
  try {
    const r = (await q(
      `SELECT r.request_id, r.at, r.tool, r.arguments, r.outcome, r.row_count, c.name AS connection_name, u.full_name
       FROM ai_requests r LEFT JOIN ai_connections c ON c.id = r.connection_id LEFT JOIN users u ON u.id = r.user_id
       WHERE r.request_id = $1`, [String(req.params.requestId)]))[0];
    if (!r) return res.status(404).json({ error: 'Request not found' });
    const recs = await q('SELECT entity, entity_id FROM ai_record_access WHERE request_id = $1 ORDER BY entity, entity_id', [r.request_id]);
    res.json({
      requestId: r.request_id, at: r.at, tool: r.tool, arguments: r.arguments, outcome: r.outcome, rows: r.row_count,
      connection: r.connection_name, user: r.full_name, records: recs.map((x) => ({ entity: x.entity, id: x.entity_id })),
    });
  } catch (err) {
    pii.logError('GET /ai/requests/:id error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/record-access', requireAuth, async (req, res) => {
  if (!isSuper(req)) return res.status(403).json({ error: 'Only the Superadmin can see which records AI apps read' });
  const entity = String(req.query.entity || '');
  const id = Number(req.query.id);
  if (!ENTITIES.includes(entity) || !Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'entity and id are required' });
  try {
    const sum = (await q('SELECT count(*)::int AS n, max(at) AS last FROM ai_record_access WHERE entity = $1 AND entity_id = $2', [entity, id]))[0];
    const rows = await q(
      `SELECT a.at, a.request_id, r.tool, c.name AS connection_name, u.full_name
       FROM ai_record_access a LEFT JOIN ai_requests r ON r.request_id = a.request_id
       LEFT JOIN ai_connections c ON c.id = a.connection_id LEFT JOIN users u ON u.id = a.user_id
       WHERE a.entity = $1 AND a.entity_id = $2 ORDER BY a.at DESC LIMIT 100`, [entity, id]);
    res.json({
      count: sum.n, last: sum.last,
      items: rows.map((r) => ({ at: r.at, requestId: r.request_id, tool: r.tool, connection: r.connection_name, user: r.full_name })),
    });
  } catch (err) {
    pii.logError('GET /ai/record-access error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/auth-events', requireAuth, async (req, res) => {
  if (!isSuper(req)) return res.status(403).json({ error: 'Only the Superadmin can see security events' });
  const event = req.query.event ? String(req.query.event) : null;
  if (event && !EVENTS.has(event)) return res.status(400).json({ error: 'Unknown event' });
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 200, 1), 500);
  try {
    const rows = await q(
      `SELECT e.id, e.at, e.event, e.outcome, e.username_key, e.token_fingerprint, e.detail,
              c.name AS connection_name, u.full_name, cl.name AS client_name
       FROM ai_auth_events e LEFT JOIN ai_connections c ON c.id = e.connection_id
       LEFT JOIN users u ON u.id = e.user_id LEFT JOIN ai_clients cl ON cl.id = e.client_id
       ${event ? 'WHERE e.event = $2' : ''} ORDER BY e.at DESC, e.id DESC LIMIT $1`, event ? [limit, event] : [limit]);
    res.json(rows.map((r) => ({
      id: r.id, at: r.at, event: r.event, outcome: r.outcome, username: r.username_key, token: r.token_fingerprint,
      detail: r.detail, connection: r.connection_name, user: r.full_name, client: r.client_name,
    })));
  } catch (err) {
    pii.logError('GET /ai/auth-events error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ---- B1: trusted app addresses ------------------------------------------------

const superOnly = (req, res) => (isSuper(req) ? false : (res.status(403).json({ error: 'Only the Superadmin can manage trusted app addresses' }), true));

router.get('/trusted-redirects', requireAuth, async (req, res) => {
  if (superOnly(req, res)) return;
  try {
    const rows = await q(
      `SELECT t.id, t.redirect_uri, t.label, t.added_at, u.full_name
       FROM ai_trusted_redirects t LEFT JOIN users u ON u.id = t.added_by
       WHERE t.removed_at IS NULL ORDER BY t.added_at, t.id`);
    res.json(rows.map((r) => ({ id: r.id, redirectUri: r.redirect_uri, label: r.label, addedAt: r.added_at, addedBy: r.full_name || 'Built in' })));
  } catch (err) {
    pii.logError('GET /ai/trusted-redirects error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.post('/trusted-redirects', requireAuth, async (req, res) => {
  if (superOnly(req, res)) return;
  const uri = String((req.body || {}).redirect_uri || '').trim();
  const label = String((req.body || {}).label || '').trim().slice(0, 60);
  if (!trusted.validNew(uri)) return res.status(400).json({ error: 'Enter one exact https address, without * ? or #' });
  try {
    const dup = (await q('SELECT id FROM ai_trusted_redirects WHERE redirect_uri = $1 AND removed_at IS NULL', [uri]))[0];
    if (dup) return res.status(409).json({ error: 'This address is already trusted' });
    const r = (await q('INSERT INTO ai_trusted_redirects (redirect_uri, label, added_by) VALUES ($1, $2, $3) RETURNING id', [uri, label, req.session.userId]))[0];
    await authEvent(req, 'trusted_redirect_added', { userId: req.session.userId, detail: { host: new URL(uri).host, label } });
    res.status(201).json({ id: r.id });
  } catch (err) {
    pii.logError('POST /ai/trusted-redirects error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.delete('/trusted-redirects/:id', requireAuth, async (req, res) => {
  if (superOnly(req, res)) return;
  try {
    const r = (await q('UPDATE ai_trusted_redirects SET removed_at = now() WHERE id = $1 AND removed_at IS NULL RETURNING redirect_uri, label', [Number(req.params.id)]))[0];
    if (!r) return res.status(404).json({ error: 'Address not found' });
    await authEvent(req, 'trusted_redirect_removed', { userId: req.session.userId, detail: { host: new URL(r.redirect_uri).host, label: r.label } });
    res.json({ ok: true });
  } catch (err) {
    pii.logError('DELETE /ai/trusted-redirects error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

module.exports = router;
