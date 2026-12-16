// "Connected AI apps" page API.
//   GET  /api/ai/info                     MCP address and whether you may connect
//   GET  /api/ai/connections              yours (Superadmin: everyone's)
//   PATCH /api/ai/connections/:id         { contactsRead } — Superadmin only
//   POST /api/ai/connections/:id/revoke   owner or Superadmin
//   GET  /api/ai/requests                 last 200 AI requests — Superadmin only

const express = require('express');
const { getPool } = require('../db');
const { requireAuth } = require('./auth');
const oauth = require('../lib/ai/oauth');
const pii = require('../lib/ai/pii');

const router = express.Router();
const q = async (sql, params) => (await getPool().query(sql, params)).rows;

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

module.exports = router;
