// The AI request log (ai_requests): one row per tool call, ok or error.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('../helpers/context');
const { call, rpc } = require('../helpers/mcp');

let app, c;
before(async () => { app = await setup(); c = await app.conn('test_admin_ai'); });
after(async () => { await app.stop(); });

const lastLog = async () => (await app.sql('SELECT * FROM ai_requests ORDER BY id DESC LIMIT 1'))[0];

test('a successful call is logged with tool, arguments, rows, masked and duration', async () => {
  const r = await call(app.base, c.access_token, 'list_leads', { limit: 2 });
  const log = await lastLog();
  assert.equal(log.request_id, r.meta.request_id);
  assert.equal(log.tool, 'list_leads');
  assert.deepEqual(log.arguments, { limit: 2 });
  assert.equal(log.outcome, 'ok');
  assert.equal(log.row_count, 2);
  assert.equal(log.masked, 1);
  assert.equal(log.user_id, 2);
  assert.ok(log.duration_ms >= 0);
  assert.ok(log.connection_id > 0);
});

test('each error code is logged as the outcome with zero rows', async () => {
  const cases = [
    ['list_leads', { status: ['Won'] }, 'INVALID_ARGUMENT'],
    ['list_leads', { nope: 1 }, 'UNKNOWN_FIELD'],
    ['get_deal', { id: 99999 }, 'NOT_FOUND'],
    ['list_leads', { cursor: 'garbage' }, 'INVALID_CURSOR'],
  ];
  for (const [tool, args, code] of cases) {
    const r = await call(app.base, c.access_token, tool, args);
    assert.equal(r.error.code, code);
    const log = await lastLog();
    assert.equal(log.outcome, code, tool);
    assert.equal(log.row_count, 0);
    assert.equal(log.request_id, r.meta.request_id);
  }
});

test('FORBIDDEN is logged too', async () => {
  await app.sql('UPDATE users SET is_active = false WHERE id = 2');
  try {
    await call(app.base, c.access_token, 'ceo_brief', {});
    assert.equal((await lastLog()).outcome, 'FORBIDDEN');
  } finally {
    await app.sql('UPDATE users SET is_active = true WHERE id = 2');
  }
});

test('unknown tools are not tool calls and are not logged', async () => {
  const before = (await app.sql('SELECT count(*)::int AS n FROM ai_requests'))[0].n;
  await rpc(app.base, c.access_token, 'tools/call', { name: 'drop_tables', arguments: {} });
  const afterN = (await app.sql('SELECT count(*)::int AS n FROM ai_requests'))[0].n;
  assert.equal(afterN, before);
});

test('the connection records when it was last used', async () => {
  await app.sql('UPDATE ai_connections SET last_used_at = NULL');
  await call(app.base, c.access_token, 'ceo_brief', {});
  const row = (await app.sql('SELECT last_used_at FROM ai_connections WHERE user_id = 2'))[0];
  assert.ok(row.last_used_at);
});

test('the registered app name (not the user agent) is stored as the client', async () => {
  await fetch(app.base + '/mcp', {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + c.access_token, 'user-agent': 'Claude-User' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ceo_brief', arguments: {} } }),
  });
  assert.equal((await lastLog()).client, 'Test AI');
});
