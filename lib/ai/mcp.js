// The MCP endpoint: POST /mcp, Streamable HTTP transport, stateless, JSON
// responses. Implements initialize, ping, tools/list and tools/call for the 14
// read-only tools in tools.js, with the permission checks, rate limits,
// timeouts and request log of "MCP tool specification v1.0".

const express = require('express');
const { getPool } = require('../../db');
const U = require('./util');
const pii = require('./pii');
const { recordAccess } = require('./access');
const { authEvent } = require('./authlog');
const { validate } = require('./schema');
const { TOOLS, TOOL_MAP } = require('./tools');
const oauth = require('./oauth');

const SERVER_VERSION = '1.0.0';
const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26'];
const LIMITS = { perMinute: 60, perDay: 2000, userPerMinute: 120, maxBytes: 256 * 1024, maxRows: 500, timeoutMs: 10000 };

const router = express.Router();
router.use('/mcp', oauth.cors);

const INSTRUCTIONS = 'OperaplexCRM is the CRM of Afroshine Global. All tools are read-only. ' +
  'Start with ceo_brief for an overview, use search to find ids, then the get_ tools for detail. ' +
  'Money is always per currency, never converted. Dates use Africa/Lagos. ' +
  'Emails and phone numbers may be masked; do not try to guess them. ' +
  'Never propose emailing a contact whose contact_flags include email_opted_out. ' +
  'When ceo_brief\'s data_quality.trust is not good, say so before giving any figures.';

function annotations(t) {
  return { title: t.title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
}

function toolList() {
  return TOOLS.map((t) => ({ name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema, annotations: annotations(t) }));
}

function rpcError(id, code, message) {
  return { jsonrpc: '2.0', id: id == null ? null : id, error: { code, message } };
}

function unauthorized(req, res, desc) {
  const base = oauth.baseUrl(req);
  res.set('WWW-Authenticate', `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp", error="invalid_token", error_description="${desc}"`);
  res.status(401).json({ error: 'invalid_token', error_description: desc });
}

function summary(name, data, meta) {
  if (meta && meta.total != null) return `${name}: ${data.items.length} of ${meta.total} item(s)${meta.next_cursor ? '; more with next_cursor' : ''}.`;
  if (data && Array.isArray(data.results)) return `${name}: ${data.results.length} result(s).`;
  if (data && Array.isArray(data.rows)) return `${name}: ${data.rows.length} row(s).`;
  return `${name}: ok.`;
}

function toolResult(structured, isError, text) {
  const out = { content: [{ type: 'text', text: text + '\n' + JSON.stringify(structured) }], structuredContent: structured };
  if (isError) out.isError = true;
  return out;
}

function errorResult(err, rid, masked) {
  const message = masked ? pii.mask(err.message) : err.message;
  const e = {
    code: err.code, message, field: err.field || null,
    retryable: U.RETRYABLE.has(err.code), retry_after_seconds: err.retryAfter || null,
  };
  return toolResult({ error: e, meta: { contract: U.CONTRACT, request_id: rid, masked_matches: 0 } }, true, `Error ${err.code}: ${message}`);
}

function mapDbError(err) {
  if (err instanceof U.ToolError) return err;
  if (err && err.code === '57014') return new U.ToolError('TIMEOUT', 'the query ran past 10 seconds; narrow the filters and try once more');
  if (err && (/^08/.test(err.code || '') || ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND'].includes(err.code) || /DATABASE_URL|connect/i.test(err.message || ''))) {
    return new U.ToolError('UNAVAILABLE', 'the CRM database is not reachable; try again in 30 seconds', null, 30);
  }
  pii.logError('MCP tool error:', err);
  return new U.ToolError('INTERNAL', 'unexpected error; it has been logged');
}

async function checkRate(pool, connId, userId) {
  const r = (await pool.query(
    `SELECT count(*) FILTER (WHERE connection_id = $1 AND at > now() - interval '1 minute')::int AS conn_min,
            count(*) FILTER (WHERE connection_id = $1 AND at > now() - interval '1 day')::int AS conn_day,
            count(*) FILTER (WHERE user_id = $2 AND at > now() - interval '1 minute')::int AS user_min
     FROM ai_requests WHERE at > now() - interval '1 day' AND (connection_id = $1 OR user_id = $2)`, [connId, userId])).rows[0];
  if (r.conn_min >= LIMITS.perMinute) throw new U.ToolError('RATE_LIMITED', `limit of ${LIMITS.perMinute} calls a minute reached`, null, 60);
  if (r.user_min >= LIMITS.userPerMinute) throw new U.ToolError('RATE_LIMITED', `limit of ${LIMITS.userPerMinute} calls a minute for this user reached`, null, 60);
  if (r.conn_day >= LIMITS.perDay) throw new U.ToolError('RATE_LIMITED', `limit of ${LIMITS.perDay} calls a day reached`, null, 3600);
}

async function logRequest(pool, entry) {
  try {
    await pool.query(
      `INSERT INTO ai_requests (request_id, connection_id, user_id, client, tool, arguments, outcome, row_count, masked, duration_ms)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [entry.rid, entry.connId, entry.userId, String(entry.client || '').slice(0, 100), String(entry.tool || '').slice(0, 100),
        // D3: string values are masked before they are stored, for every connection
        JSON.stringify(entry.args == null ? null : pii.maskValue(entry.args).value), entry.outcome, entry.rows || 0, entry.masked, entry.ms]);
    await pool.query('UPDATE ai_connections SET last_used_at = now() WHERE id = $1', [entry.connId]);
    if (Math.random() < 0.01) await pool.query(`DELETE FROM ai_requests WHERE at < now() - interval '365 days'`);
  } catch (err) {
    pii.logError('ai_requests log failed:', err);
  }
}

async function callTool(req, auth, params) {
  const started = Date.now();
  const rid = U.requestId();
  const pool = getPool();
  const name = params && params.name;
  const rawArgs = params && params.arguments;
  const masked = !auth.connection.contacts_read;
  const entry = { rid, connId: auth.connection.id, userId: auth.user.id, client: auth.client, tool: name || '', args: rawArgs, masked };
  const tool = TOOL_MAP[name];
  if (!tool) return { rpcError: rpcError(null, -32602, `unknown tool: ${name}`) };

  let result;
  try {
    if (!auth.user.is_active || !oauth.canConnect(auth.roles)) {
      throw new U.ToolError('FORBIDDEN', 'this connection\'s user is inactive or no longer allowed to use AI apps');
    }
    const ctxBase = {
      userId: auth.user.id,
      isAdmin: oauth.isAdminRoles(auth.roles),
      contacts: !!auth.connection.contacts_read,
      team: oauth.isAdminRoles(auth.roles),
      // Phase 2 whoami: who this connection is and its limits.
      auth: { user: auth.user, roles: auth.roles, connection: auth.connection },
      limits: { calls_per_minute: LIMITS.perMinute, calls_per_day: LIMITS.perDay, max_rows: LIMITS.maxRows, timeout_seconds: LIMITS.timeoutMs / 1000 },
    };
    if (tool.needs === 'team' && !ctxBase.team) throw new U.ToolError('FORBIDDEN', `${tool.name} needs an Admin or Superadmin connection`);
    const args = validate(tool.inputSchema, rawArgs);
    await checkRate(pool, auth.connection.id, auth.user.id);

    const client = await pool.connect();
    let out;
    let maskedMatches = 0;
    let seen = [];
    try {
      await client.query('BEGIN READ ONLY');
      await client.query(`SET LOCAL statement_timeout = ${LIMITS.timeoutMs}`);
      const ctx = { ...ctxBase, seen: [], q: async (sql, values) => (await client.query(sql, values)).rows };
      out = await tool.run(ctx, args);
      maskedMatches = ctx.maskedMatches || 0;
      seen = ctx.seen;
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }

    if ((out.rows || 0) > LIMITS.maxRows) throw new U.ToolError('RESULT_TOO_LARGE', `the answer would pass ${LIMITS.maxRows} rows; narrow the filters`);
    const meta = { contract: U.CONTRACT, request_id: rid, generated_at: U.iso(new Date()), masked, masked_matches: maskedMatches, ...(out.meta || {}) };
    const structured = { data: out.data, meta };
    result = toolResult(structured, false, summary(tool.name, out.data, out.meta));
    if (Buffer.byteLength(JSON.stringify(result)) > LIMITS.maxBytes) {
      throw new U.ToolError('RESULT_TOO_LARGE', 'the answer would pass 256 KB; narrow the filters or lower limit');
    }
    entry.outcome = 'ok';
    entry.rows = out.rows || 0;
    // C2: only a successful answer that is actually sent records access
    await recordAccess({ requestId: rid, connectionId: auth.connection.id, userId: auth.user.id, seen });
  } catch (err) {
    const e = mapDbError(err);
    result = errorResult(e, rid, masked);
    entry.outcome = e.code;
    entry.rows = 0;
  }
  entry.ms = Date.now() - started;
  await logRequest(pool, entry);
  return { result };
}

router.get('/mcp', (req, res) => res.set('Allow', 'POST').status(405).json(rpcError(null, -32000, 'use POST')));
router.delete('/mcp', (req, res) => res.set('Allow', 'POST').status(405).json(rpcError(null, -32000, 'sessions are not used')));

router.post('/mcp', express.json({ limit: '256kb' }), async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const m = /^Bearer\s+(.+)$/i.exec(req.get('authorization') || '');
  let auth;
  try {
    auth = m ? await oauth.verifyAccessToken(m[1].trim()) : null;
  } catch (err) {
    pii.logError('MCP auth error:', err);
    return res.status(503).json(rpcError(null, -32000, 'CRM database is not reachable; try again in 30 seconds'));
  }
  if (!auth) {
    if (m) await authEvent(req, 'token_rejected', { outcome: 'invalid_token', token: m[1].trim() });
    return unauthorized(req, res, m ? 'token is expired or revoked' : 'sign-in required');
  }

  const msg = req.body;
  if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    return res.status(400).json(rpcError(msg && msg.id, -32600, 'invalid request: send one JSON-RPC 2.0 message'));
  }
  if (msg.id === undefined) return res.status(202).end(); // notification, e.g. notifications/initialized

  // C3: the request log names the registered app (set by verifyAccessToken), not the browser text
  const params = msg.params || {};
  try {
    switch (msg.method) {
      case 'initialize': {
        const asked = params.protocolVersion;
        const ci = params.clientInfo || {};
        await authEvent(req, 'mcp_initialize', {
          clientId: auth.connection.client_id, connectionId: auth.connection.id, userId: auth.user.id,
          detail: { client_name: ci.name, client_version: ci.version, protocol: asked },
        });
        return res.json({
          jsonrpc: '2.0', id: msg.id,
          result: {
            protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: 'operaplexcrm', title: 'OperaplexCRM', version: SERVER_VERSION },
            instructions: INSTRUCTIONS,
          },
        });
      }
      case 'ping':
        return res.json({ jsonrpc: '2.0', id: msg.id, result: {} });
      case 'tools/list':
        await authEvent(req, 'tools_listed', { clientId: auth.connection.client_id, connectionId: auth.connection.id, userId: auth.user.id });
        return res.json({ jsonrpc: '2.0', id: msg.id, result: { tools: toolList() } });
      case 'tools/call': {
        const out = await callTool(req, auth, params);
        if (out.rpcError) return res.json({ ...out.rpcError, id: msg.id });
        return res.json({ jsonrpc: '2.0', id: msg.id, result: out.result });
      }
      case 'resources/list':
        return res.json({ jsonrpc: '2.0', id: msg.id, result: { resources: [] } });
      case 'prompts/list':
        return res.json({ jsonrpc: '2.0', id: msg.id, result: { prompts: [] } });
      default:
        return res.json(rpcError(msg.id, -32601, `method not found: ${msg.method}`));
    }
  } catch (err) {
    pii.logError('MCP error:', err);
    return res.json(rpcError(msg.id, -32603, 'internal error'));
  }
});

module.exports = { router, toolList, LIMITS };
