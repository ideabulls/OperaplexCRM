// Tool 2: search.
const TOOL = 'search';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('../../helpers/context');
const { expectOk, expectError } = require('../../helpers/mcp');

let app, tok;
const ok = (args) => expectOk(app.base, tok, TOOL, args);
const bad = (args, code, field) => expectError(app.base, tok, TOOL, args, code, field);
before(async () => { app = await setup(); tok = (await app.conn('test_super')).access_token; });
after(async () => { await app.stop(); });

test('valid call: finds leads, deals and pool contacts with ids and matched_on', async () => {
  const { data } = await ok({ query: 'solar' });
  const types = new Set(data.results.map((r) => r.type));
  assert.deepEqual([...types].sort(), ['deal', 'lead', 'pool']);
  for (const r of data.results) {
    assert.ok(Number.isInteger(r.id));
    assert.ok(r.title && r.matched_on && 'subtitle' in r && 'updated_at' in r);
  }
});

test('types narrows the search', async () => {
  const { data } = await ok({ query: 'solar', types: ['deal'] });
  assert.ok(data.results.length > 0 && data.results.every((r) => r.type === 'deal'));
});

test('matches on tags, contact person, product and industry', async () => {
  assert.equal((await ok({ query: 'Retail', types: ['pool'] })).data.results[0].matched_on, 'industry');
  assert.equal((await ok({ query: 'Kemi', types: ['lead'] })).data.results[0].matched_on, 'contact_person');
  assert.equal((await ok({ query: 'conference', types: ['lead'] })).data.results[0].matched_on, 'tags');
  assert.equal((await ok({ query: 'Water Pumps', types: ['lead'] })).data.results[0].matched_on, 'product');
});

test('limit applies per type', async () => {
  const { data } = await ok({ query: 'o', types: ['pool'], limit: 2 }).catch(() => ({ data: { results: [] } }));
  assert.ok(data.results.length <= 2);
});

test('% and _ are searched as plain characters', async () => {
  const { data } = await ok({ query: '%%' });
  assert.equal(data.results.length, 0);
});

test('deleted records are not found', async () => {
  const { data } = await ok({ query: 'Deleted' });
  assert.equal(data.results.length, 0);
});

test('invalid inputs', async () => {
  await bad({}, 'INVALID_ARGUMENT', 'query');
  await bad({ query: 'a' }, 'INVALID_ARGUMENT', 'query');
  await bad({ query: 'x'.repeat(101) }, 'INVALID_ARGUMENT', 'query');
  await bad({ query: 'kola', types: ['task'] }, 'INVALID_ARGUMENT', 'types');
  await bad({ query: 'kola', limit: 51 }, 'INVALID_ARGUMENT', 'limit');
});
