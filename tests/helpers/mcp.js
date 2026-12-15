// JSON-RPC calls to /mcp and checks on tool results.

const assert = require('node:assert/strict');

let nextId = 0;

async function rpc(base, token, method, params, { id } = {}) {
  const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
  if (token) headers.authorization = 'Bearer ' + token;
  const msg = { jsonrpc: '2.0', method, ...(params !== undefined ? { params } : {}) };
  if (id !== null) msg.id = id !== undefined ? id : ++nextId;
  const r = await fetch(base + '/mcp', { method: 'POST', headers, body: JSON.stringify(msg) });
  const text = await r.text();
  let body = null;
  try { body = JSON.parse(text); } catch (_) { /* empty (202) */ }
  return { status: r.status, body, headers: r.headers };
}

// Calls a tool; returns { ok, data, meta, error, result }.
async function call(base, token, name, args) {
  const r = await rpc(base, token, 'tools/call', { name, arguments: args });
  if (!r.body || !r.body.result) return { ok: false, rpc: r };
  const res = r.body.result;
  const sc = res.structuredContent;
  return { ok: !res.isError, data: sc.data, meta: sc.meta, error: sc.error, result: res };
}

async function expectOk(base, token, name, args) {
  const r = await call(base, token, name, args);
  assert.ok(r.ok, `${name} failed: ${JSON.stringify(r.error || r.rpc)}`);
  return r;
}

async function expectError(base, token, name, args, code, field) {
  const r = await call(base, token, name, args);
  assert.equal(r.ok, false, `${name} ${JSON.stringify(args)} should fail with ${code}`);
  assert.ok(r.error, `${name} returned no error body: ${JSON.stringify(r.rpc)}`);
  assert.equal(r.error.code, code, `${name} ${JSON.stringify(args)}: ${r.error.message}`);
  if (field !== undefined) assert.equal(r.error.field, field);
  return r.error;
}

module.exports = { rpc, call, expectOk, expectError };
