// The MCP endpoint itself: sign-in required, JSON-RPC methods, errors.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('../helpers/context');
const { rpc } = require('../helpers/mcp');

let app, token;
before(async () => { app = await setup(); token = (await app.conn('test_super')).access_token; });
after(async () => { await app.stop(); });

test('no token: 401 with WWW-Authenticate resource_metadata', async () => {
  const r = await rpc(app.base, null, 'tools/list', {});
  assert.equal(r.status, 401);
  assert.equal(r.headers.get('www-authenticate'),
    `Bearer resource_metadata="${app.base}/.well-known/oauth-protected-resource/mcp", error="invalid_token", error_description="sign-in required"`);
});

test('unknown or expired token: 401', async () => {
  let r = await rpc(app.base, 'not-a-real-token', 'tools/list', {});
  assert.equal(r.status, 401);
  assert.match(r.headers.get('www-authenticate'), /token is expired or revoked/);
  const c = await app.conn('test_admin_ai');
  await app.sql(`UPDATE ai_tokens SET expires_at = now() - interval '1 second' WHERE connection_id = (SELECT max(id) FROM ai_connections)`);
  r = await rpc(app.base, c.access_token, 'tools/list', {});
  assert.equal(r.status, 401);
});

test('initialize: echoes a supported protocol version, else the newest', async () => {
  let r = await rpc(app.base, token, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
  assert.equal(r.body.result.protocolVersion, '2025-06-18');
  assert.deepEqual(r.body.result.capabilities, { tools: { listChanged: false } });
  assert.equal(r.body.result.serverInfo.name, 'operaplexcrm');
  assert.match(r.body.result.instructions, /read-only/);
  r = await rpc(app.base, token, 'initialize', { protocolVersion: '1999-01-01' });
  assert.equal(r.body.result.protocolVersion, '2025-11-25');
});

test('ping returns an empty result', async () => {
  const r = await rpc(app.base, token, 'ping');
  assert.deepEqual(r.body.result, {});
});

test('tools/list: 18 read-only tools with schemas (14 from 1.1, 4 from Phase 2 PRs 1 and 2)', async () => {
  const r = await rpc(app.base, token, 'tools/list', {});
  const tools = r.body.result.tools;
  assert.equal(tools.length, 18);
  for (const t of tools) {
    assert.equal(t.inputSchema.type, 'object');
    assert.equal(t.annotations.readOnlyHint, true);
    assert.equal(t.annotations.destructiveHint, false);
  }
});

test('resources/list and prompts/list are empty', async () => {
  assert.deepEqual((await rpc(app.base, token, 'resources/list')).body.result, { resources: [] });
  assert.deepEqual((await rpc(app.base, token, 'prompts/list')).body.result, { prompts: [] });
});

test('unknown tool: JSON-RPC error -32602', async () => {
  const r = await rpc(app.base, token, 'tools/call', { name: 'drop_tables', arguments: {} });
  assert.equal(r.body.error.code, -32602);
});

test('unknown method: JSON-RPC error -32601', async () => {
  const r = await rpc(app.base, token, 'nope/x', {});
  assert.equal(r.body.error.code, -32601);
});

test('notifications get 202 and no body', async () => {
  const r = await rpc(app.base, token, 'notifications/initialized', undefined, { id: null });
  assert.equal(r.status, 202);
  assert.equal(r.body, null);
});

test('invalid JSON-RPC messages: 400 with -32600', async () => {
  for (const body of [[], { jsonrpc: '1.0', id: 1, method: 'ping' }, { jsonrpc: '2.0', id: 1 }]) {
    const r = await fetch(app.base + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token }, body: JSON.stringify(body) });
    assert.equal(r.status, 400);
    assert.equal((await r.json()).error.code, -32600);
  }
});

test('GET and DELETE are refused with 405', async () => {
  for (const method of ['GET', 'DELETE']) {
    const r = await fetch(app.base + '/mcp', { method, headers: { authorization: 'Bearer ' + token } });
    assert.equal(r.status, 405);
    assert.equal(r.headers.get('allow'), 'POST');
  }
});

test('tool results carry text content and structured content with meta', async () => {
  const r = await rpc(app.base, token, 'tools/call', { name: 'list_leads', arguments: { limit: 2 } });
  const res = r.body.result;
  assert.equal(res.isError, undefined);
  assert.equal(res.content[0].type, 'text');
  assert.match(res.content[0].text, /^list_leads: 2 of 7 item\(s\); more with next_cursor\./);
  const m = res.structuredContent.meta;
  assert.equal(m.contract, '1.1');
  assert.match(m.request_id, /^req_/);
  assert.match(m.generated_at, /Z$/);
  assert.equal(typeof m.masked, 'boolean');
});

test('tool errors set isError with the error body', async () => {
  const r = await rpc(app.base, token, 'tools/call', { name: 'get_lead', arguments: { id: 99999 } });
  const res = r.body.result;
  assert.equal(res.isError, true);
  assert.deepEqual(Object.keys(res.structuredContent.error).sort(), ['code', 'field', 'message', 'retry_after_seconds', 'retryable']);
  assert.match(res.content[0].text, /^Error NOT_FOUND/);
});

test('summary lines for results, rows and plain answers', async () => {
  const s = await rpc(app.base, token, 'tools/call', { name: 'search', arguments: { query: 'kola' } });
  assert.match(s.body.result.content[0].text, /^search: \d+ result\(s\)\./);
  const p = await rpc(app.base, token, 'tools/call', { name: 'pipeline_summary', arguments: {} });
  assert.match(p.body.result.content[0].text, /^pipeline_summary: \d+ row\(s\)\./);
  const b = await rpc(app.base, token, 'tools/call', { name: 'ceo_brief', arguments: {} });
  assert.match(b.body.result.content[0].text, /^ceo_brief: ok\./);
});

test('CORS preflight on /mcp', async () => {
  const r = await fetch(app.base + '/mcp', { method: 'OPTIONS' });
  assert.equal(r.status, 204);
  assert.match(r.headers.get('access-control-expose-headers'), /WWW-Authenticate/);
});
