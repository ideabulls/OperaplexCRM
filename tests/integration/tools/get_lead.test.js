// Tool 6: get_lead.
const TOOL = 'get_lead';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('../../helpers/context');
const { expectOk, expectError } = require('../../helpers/mcp');

let app, tok;
const ok = (args) => expectOk(app.base, tok, TOOL, args);
const bad = (args, code, field) => expectError(app.base, tok, TOOL, args, code, field);
before(async () => { app = await setup(); tok = (await app.conn('test_super')).access_token; });
after(async () => { await app.stop(); });

test('valid call: lead with actions, responses, deals, tasks', async () => {
  const { data } = await ok({ id: 1 });
  assert.equal(data.name, 'Kola Foods Ltd');
  assert.deepEqual(data.actions.map((a) => a.id), [1, 4], 'newest first');
  assert.equal(data.responses[0].summary, 'Asked for a 10% discount.');
  assert.deepEqual(data.deals.map((d) => d.id).sort(), [1, 6], 'deleted deal 8 hidden');
  assert.deepEqual(data.tasks.map((t) => t.id), [1], 'deleted task 8 hidden');
  assert.equal(data.source_pool_contact_id, null);
});

test('source pool contact is linked for a converted lead', async () => {
  const { data } = await ok({ id: 5 });
  assert.equal(data.source_pool_contact_id, 8);
});

test('history_limit cuts actions and responses', async () => {
  const { data } = await ok({ id: 1, history_limit: 1 });
  assert.equal(data.actions.length, 1);
  assert.equal(data.actions[0].id, 1);
});

test('deleted and missing leads: NOT_FOUND', async () => {
  await bad({ id: 8 }, 'NOT_FOUND', 'id');
  await bad({ id: 99999 }, 'NOT_FOUND', 'id');
});

test('invalid inputs', async () => {
  await bad({}, 'INVALID_ARGUMENT', 'id');
  await bad({ id: -1 }, 'INVALID_ARGUMENT', 'id');
  await bad({ id: 1, history_limit: 0 }, 'INVALID_ARGUMENT', 'history_limit');
  await bad({ id: 1, history_limit: 101 }, 'INVALID_ARGUMENT', 'history_limit');
});
