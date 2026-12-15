// Tool 12: recent_activity. Uses changes made during the test, because the
// fixture's history is fixed in December 2026 and since may be at most 90 days ago.
const TOOL = 'recent_activity';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('../../helpers/context');
const { expectOk, expectError } = require('../../helpers/mcp');

let app, tok;
const ok = (args) => expectOk(app.base, tok, TOOL, args);
const bad = (args, code, field) => expectError(app.base, tok, TOOL, args, code, field);
let since;
before(async () => {
  app = await setup();
  tok = (await app.conn('test_super')).access_token;
  since = new Date(Date.now() - 60 * 1000).toISOString();
  await app.sql(`UPDATE leads_all SET status = 'Quoted', email = 'new@kolafoods.example' WHERE id = 1`);
  await app.sql(`UPDATE todos_all SET deleted_at = now() WHERE id = 3`);
  await app.sql(`INSERT INTO deal_events (deal_id, event_type, detail, done_by) VALUES (1, 'Value', 'Value updated: USD 6,000', 4)`);
});
after(async () => { await app.stop(); });

test('valid call: changes newest first with fields and values', async () => {
  const { data, meta } = await ok({ since });
  assert.equal(meta.total, 3);
  const lead = data.items.find((i) => i.entity === 'lead');
  assert.equal(lead.entity_id, 1);
  assert.equal(lead.action, 'update');
  assert.deepEqual(lead.changes.status, { from: 'Progressing', to: 'Quoted' });
  assert.ok(lead.changed_fields.includes('email'));
  assert.equal(lead.changes.email, undefined, 'personal fields show as changed without values');
});

test('a hidden delete shows as delete', async () => {
  const { data } = await ok({ since, entity: ['task'] });
  assert.equal(data.items[0].action, 'delete');
  assert.deepEqual((await ok({ since, action: ['delete'] })).data.items.map((i) => i.entity), ['task']);
});

test('timeline events show who did them', async () => {
  const { data } = await ok({ since, entity: ['deal_event'] });
  assert.deepEqual(data.items[0].actor, { id: 4, full_name: 'Chidi Eze', initials: 'CE' });
  assert.equal(data.items[0].action, 'insert');
});

test('until limits the window', async () => {
  const { meta } = await ok({ since, until: new Date(Date.parse(since) + 1000).toISOString() });
  assert.equal(meta.total, 0);
});

test('invalid inputs', async () => {
  await bad({}, 'INVALID_ARGUMENT', 'since');
  await bad({ since: '2020-01-01T00:00:00Z' }, 'INVALID_ARGUMENT', 'since');
  await bad({ since: '2099-01-01T00:00:00Z' }, 'INVALID_ARGUMENT', 'since');
  await bad({ since: '2026-12-15' }, 'INVALID_ARGUMENT', 'since');
  await bad({ since, until: since }, 'INVALID_ARGUMENT', 'until');
  await bad({ since, entity: ['invoice'] }, 'INVALID_ARGUMENT', 'entity');
  await bad({ since, action: ['create'] }, 'INVALID_ARGUMENT', 'action');
});
