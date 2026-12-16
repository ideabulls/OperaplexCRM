// Phase 1.1 D3: the AI request log keeps no readable contact details, and the
// AI module's error logs carry no request body.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('../helpers/context');
const { login } = require('../helpers/server');
const { call } = require('../helpers/mcp');

let app, masked, full;
const lastLog = async () => (await app.sql('SELECT * FROM ai_requests ORDER BY id DESC LIMIT 1'))[0];
before(async () => {
  app = await setup();
  masked = (await app.conn('test_admin_ai')).access_token;
  full = (await app.conn('test_super', { contacts: true })).access_token;
});
after(async () => { await app.stop(); });

test('a search for ada@kanu.ng is stored as a***@kanu.ng, for both kinds of connection', async () => {
  for (const tok of [masked, full]) {
    await call(app.base, tok, 'search', { query: 'ada@kanu.ng' });
    const log = await lastLog();
    assert.deepEqual(log.arguments, { query: 'a***@kanu.ng' });
  }
});

test('phones and nested values are masked too; invalid calls are logged masked', async () => {
  await call(app.base, full, 'search', { query: '+234 803 123 4567', types: ['lead'] });
  assert.deepEqual((await lastLog()).arguments, { query: '*******567', types: ['lead'] });
  await call(app.base, full, 'list_leads', { nope: 'wa.me/2348031234567' });
  const log = await lastLog();
  assert.equal(log.outcome, 'UNKNOWN_FIELD');
  assert.deepEqual(log.arguments, { nope: '[social link hidden]' });
});

test('the Connected AI apps request log shows the masked input', async () => {
  await call(app.base, masked, 'search', { query: 'bisi@ikejabakers.example' });
  const { api } = await login(app.base, 'test_super');
  const body = (await api('GET', '/api/ai/requests')).body;
  const text = JSON.stringify(body);
  assert.ok(text.includes('b***@ikejabakers.example'));
  assert.ok(!text.includes('bisi@ikejabakers.example'));
});

test('no row in ai_requests holds a full email address', async () => {
  const rows = await app.sql(`SELECT count(*)::int AS n FROM ai_requests WHERE arguments::text ~ '[A-Za-z0-9_.+-]{2,}@[A-Za-z0-9-]+\\.[A-Za-z0-9.-]+'`);
  assert.equal(rows[0].n, 0);
});

test('error messages to a masked connection are masked', async () => {
  const r = await call(app.base, masked, 'search', { query: 'x', types: ['ada@kanu.ng'] });
  assert.equal(r.ok, false);
  assert.ok(!JSON.stringify(r.error).includes('ada@kanu.ng'));
});

test('an unexpected tool error is logged without the request body', async (t) => {
  const lines = [];
  t.mock.method(console, 'error', (...a) => lines.push(a.map(String).join(' ')));
  await app.sql(`ALTER VIEW db_records RENAME TO db_records_x`);
  try {
    const g = await call(app.base, full, 'list_pool_contacts', { industry: 'ada@kanu.ng 0803 123 4567' });
    assert.equal(g.ok, false);
    assert.equal(g.error.code, 'INTERNAL');
  } finally {
    await app.sql(`ALTER VIEW db_records_x RENAME TO db_records`);
  }
  const text = lines.join('\n');
  assert.ok(lines.some((l) => l.startsWith('MCP tool error:')));
  assert.ok(!text.includes('ada@kanu.ng') && !text.includes('0803 123 4567'));
  assert.ok(!/"id":1|"query"/.test(text), 'no request body');
});
