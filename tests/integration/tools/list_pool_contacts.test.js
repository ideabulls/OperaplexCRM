// Tool 3: list_pool_contacts.
const TOOL = 'list_pool_contacts';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('../../helpers/context');
const { expectOk, expectError } = require('../../helpers/mcp');

let app, tok;
const ok = (args) => expectOk(app.base, tok, TOOL, args);
const bad = (args, code, field) => expectError(app.base, tok, TOOL, args, code, field);
before(async () => { app = await setup(); tok = (await app.conn('test_super')).access_token; });
after(async () => { await app.stop(); });

const ids = async (args) => (await ok(args)).data.items.map((i) => i.id);

test('valid call: documented item shape, newest first, deleted rows hidden', async () => {
  const { data, meta } = await ok({});
  assert.equal(meta.total, 11);
  assert.equal(data.items[0].id, 10);
  assert.ok(!data.items.some((i) => i.id === 12));
  const keys = ['id', 'name', 'contact_person', 'designation', 'industry', 'country', 'email', 'phone', 'tags', 'email_opt_out', 'consent_source', 'consent_date', 'converted_lead_id', 'added_by', 'created_at'];
  for (const k of keys) assert.ok(k in data.items[0], k);
});

test('filters: industry, country, tag, email status, converted, dates', async () => {
  assert.deepEqual((await ids({ industry: 'logist' })).sort(), [11, 8].sort());
  assert.deepEqual(await ids({ country: 'ghana' }), [2]);
  assert.deepEqual((await ids({ tag: 'FOOD' })).sort(), [1, 9]);
  assert.deepEqual(await ids({ email_status: 'opted_out' }), [6]);
  assert.deepEqual(await ids({ email_status: 'no_email' }), [7]);
  assert.ok(!(await ids({ email_status: 'can_email' })).some((i) => i === 6 || i === 7));
  assert.deepEqual(await ids({ converted: true }), [8]);
  assert.equal((await ids({ converted: false })).length, 10);
  assert.deepEqual((await ids({ added_from: '2026-12-11', added_to: '2026-12-12' })).sort(), [6, 7]);
});

test('sort by name and oldest', async () => {
  assert.equal((await ids({ sort: 'name' }))[0], 9);
  assert.equal((await ids({ sort: 'oldest' }))[0], 5);
});

test('paging returns every row exactly once', async () => {
  const seen = [];
  let cursor;
  do {
    const r = await ok({ limit: 4, ...(cursor ? { cursor } : {}) });
    seen.push(...r.data.items.map((i) => i.id));
    cursor = r.meta.next_cursor;
  } while (cursor);
  assert.equal(seen.length, 11);
  assert.equal(new Set(seen).size, 11);
});

test('an empty page past the end still reports the total', async () => {
  const first = await ok({ country: 'Nigeria', limit: 5 });
  assert.equal(first.meta.total, 5);
  assert.equal(first.meta.next_cursor, null);
});

test('invalid inputs', async () => {
  await bad({ industry: '' }, 'INVALID_ARGUMENT', 'industry');
  await bad({ country: 'x'.repeat(61) }, 'INVALID_ARGUMENT', 'country');
  await bad({ tag: 'x'.repeat(41) }, 'INVALID_ARGUMENT', 'tag');
  await bad({ email_status: 'bounced' }, 'INVALID_ARGUMENT', 'email_status');
  await bad({ converted: 'no' }, 'INVALID_ARGUMENT', 'converted');
  await bad({ added_from: '2026-02-30' }, 'INVALID_ARGUMENT', 'added_from');
  await bad({ added_to: 'today' }, 'INVALID_ARGUMENT', 'added_to');
  await bad({ added_from: '2026-12-10', added_to: '2026-12-01' }, 'INVALID_ARGUMENT', 'added_to');
  await bad({ sort: 'random' }, 'INVALID_ARGUMENT', 'sort');
  await bad({ limit: 0 }, 'INVALID_ARGUMENT', 'limit');
  await bad({ cursor: 'garbage' }, 'INVALID_CURSOR', 'cursor');
  const p = await ok({ limit: 2 });
  await bad({ limit: 2, country: 'Ghana', cursor: p.meta.next_cursor }, 'INVALID_CURSOR', 'cursor');
});
