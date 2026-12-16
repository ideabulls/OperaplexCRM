// Phase 1.1 C2: ai_record_access lists, by id, the records each AI answer
// showed; the Superadmin sees them per record and per request.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('../helpers/context');
const { login } = require('../helpers/server');
const { call } = require('../helpers/mcp');

let app, c, sup, adm;
before(async () => {
  app = await setup();
  c = await app.conn('test_admin_ai');
  sup = await login(app.base, 'test_super');
  adm = await login(app.base, 'test_admin');
});
after(async () => { await app.stop(); });

const seenFor = async (requestId) =>
  (await app.sql('SELECT entity, entity_id FROM ai_record_access WHERE request_id = $1 ORDER BY entity, entity_id', [requestId]))
    .map((r) => r.entity + ':' + r.entity_id);

test('get_lead records the lead and its nested deals and tasks', async () => {
  const r = await call(app.base, c.access_token, 'get_lead', { id: 1 });
  const seen = await seenFor(r.meta.request_id);
  assert.ok(seen.includes('lead:1'));
  for (const d of r.data.deals || []) assert.ok(seen.includes('deal:' + d.id));
  for (const t of r.data.tasks || []) assert.ok(seen.includes('task:' + t.id));
});

test('a list records exactly the rows it returned, once each', async () => {
  const r = await call(app.base, c.access_token, 'list_pool_contacts', { limit: 3 });
  const seen = await seenFor(r.meta.request_id);
  assert.deepEqual(seen.sort(), r.data.items.map((i) => 'pool:' + i.id).sort());
});

test('each record row carries the connection and user', async () => {
  const r = await call(app.base, c.access_token, 'list_deals', { limit: 2 });
  const rows = await app.sql('SELECT * FROM ai_record_access WHERE request_id = $1', [r.meta.request_id]);
  assert.ok(rows.length >= 1);
  for (const x of rows) { assert.equal(x.user_id, 2); assert.ok(x.connection_id > 0); assert.equal(x.entity, 'deal'); }
});

test('search, tasks, team and attention lists are recorded too', async () => {
  for (const [tool, args, entity] of [
    ['search', { query: 'Kola' }, null],
    ['list_tasks', { limit: 3 }, 'task'],
    ['team_overview', {}, 'user'],
  ]) {
    const r = await call(app.base, c.access_token, tool, args);
    const seen = await seenFor(r.meta.request_id);
    assert.ok(seen.length > 0, tool);
    if (entity) assert.ok(seen.every((s) => s.startsWith(entity + ':')), tool);
  }
});

test('an error records nothing', async () => {
  const r = await call(app.base, c.access_token, 'get_deal', { id: 99999 });
  assert.equal(r.error.code, 'NOT_FOUND');
  assert.deepEqual(await seenFor(r.meta.request_id), []);
});

test('the Superadmin sees how often and when a record was shown', async () => {
  const before = (await sup.api('GET', '/api/ai/record-access?entity=lead&id=1')).body.count;
  await call(app.base, c.access_token, 'get_lead', { id: 1 });
  const r = await sup.api('GET', '/api/ai/record-access?entity=lead&id=1');
  assert.equal(r.status, 200);
  assert.equal(r.body.count, before + 1);
  assert.ok(r.body.last);
  assert.equal(r.body.items[0].tool, 'get_lead');
  assert.equal(r.body.items[0].user, 'Ada Okafor');
  assert.ok(r.body.items[0].requestId);
});

test('the Superadmin sees which records a request returned', async () => {
  const call1 = await call(app.base, c.access_token, 'get_lead', { id: 1 });
  const r = await sup.api('GET', '/api/ai/requests/' + call1.meta.request_id);
  assert.equal(r.status, 200);
  assert.equal(r.body.tool, 'get_lead');
  assert.ok(r.body.records.some((x) => x.entity === 'lead' && x.id === 1));
  assert.equal((await sup.api('GET', '/api/ai/requests/no-such-request')).status, 404);
});

test('bad record-access queries are refused', async () => {
  assert.equal((await sup.api('GET', '/api/ai/record-access?entity=invoice&id=1')).status, 400);
  assert.equal((await sup.api('GET', '/api/ai/record-access?entity=lead&id=abc')).status, 400);
});

test('only the Superadmin may see record access', async () => {
  assert.equal((await adm.api('GET', '/api/ai/record-access?entity=lead&id=1')).status, 403);
  assert.equal((await adm.api('GET', '/api/ai/requests/x')).status, 403);
});
