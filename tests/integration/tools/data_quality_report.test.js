// Phase 2 tool: data_quality_report (admin connections only).
const TOOL = 'data_quality_report';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup, runner } = require('../../helpers/context');
const { expectOk, expectError } = require('../../helpers/mcp');

let app, tok;
const ok = (args) => expectOk(app.base, tok, TOOL, args);
const byKey = (data) => Object.fromEntries(data.checks.map((c) => [c.key, c]));
before(async () => { app = await setup(); tok = (await app.conn('test_super')).access_token; });
after(async () => { await app.stop(); });

test('each check matches a hand count on the fixture', async () => {
  const { data } = await ok({});
  const c = byKey(data);
  assert.deepEqual([c.pool_missing_email.count, c.pool_missing_email.out_of, c.pool_missing_email.sample.map((s) => s.id)], [1, 11, [7]]);
  assert.equal(c.pool_missing_phone.count, 1);
  assert.equal(c.pool_missing_country.count, 0);
  assert.equal(c.leads_missing_email.count, 0);
  assert.deepEqual(c.leads_no_owner.sample.map((s) => s.id), [3]);
  assert.deepEqual(c.leads_stale.sample.map((s) => s.id), [4], 'open lead with no action for 30 days');
  assert.equal(c.leads_stale.out_of, 4);
  assert.deepEqual(c.leads_no_next_action.sample.map((s) => s.id), [3, 4]);
  assert.equal(c.deals_zero_value.count, 0);
  assert.equal(c.possible_duplicates.count, 0);
  assert.equal(c.leads_no_next_action.rate_pct, 50);
});

test('trust is worked out from the worst check, with a sentence to repeat', async () => {
  const { data } = await ok({});
  assert.equal(data.trust, 'poor');
  assert.match(data.trust_note, /^Poor: 50% .*open leads with no next action \(2 of 4\)/);
  assert.deepEqual(data.top_problems.map((p) => p.key), ['leads_no_next_action', 'leads_stale', 'leads_no_owner']);
  const pool = (await ok({ scope: 'pool' })).data;
  assert.equal(pool.trust, 'good', '9.1% is under 10%');
  assert.ok(pool.checks.every((x) => x.entity !== 'lead' && x.entity !== 'deal'));
});

test('demo records are counted separately and never as problems', async () => {
  const { data } = await ok({});
  assert.deepEqual(data.demo_records, { pool: 1, leads: 1, deals: 1, tasks: 2 });
  const demoIds = (await app.sql(`SELECT id FROM leads_all WHERE is_demo`)).map((r) => Number(r.id));
  for (const ch of data.checks.filter((x) => x.entity === 'lead')) {
    assert.ok(ch.sample.every((s) => !demoIds.includes(s.id)), ch.key);
  }
  assert.deepEqual(data.opted_out, { pool: 1, leads: 1 });
});

test('duplicates: same email ignoring capitals or same last 9 phone digits; a converted contact is not one', async () => {
  const lead1 = (await app.sql(`SELECT email, phone FROM leads_all WHERE id = 1`))[0];
  await app.sql(`INSERT INTO db_records_all (name, email, phone) VALUES ('Kola Copy', upper($1), NULL), ('Phone Twin', NULL, '+234 ' || right(regexp_replace($2, '\\D', '', 'g'), 9))`, [lead1.email, lead1.phone]);
  try {
    const d = byKey((await ok({})).data).possible_duplicates;
    assert.equal(d.count, 2);
    const kinds = d.sample.map((g) => g.matched_on).sort();
    assert.deepEqual(kinds, ['email', 'phone']);
    for (const g of d.sample) assert.ok(g.records.some((r) => r.entity === 'lead' && r.id === 1));
    // the fixture's converted pool contacts share details with their lead and are not reported
    const converted = await app.sql(`SELECT id FROM db_records_all WHERE converted_lead_id IS NOT NULL AND NOT is_demo`);
    for (const g of d.sample) for (const r of g.records) assert.ok(!(r.entity === 'pool' && converted.some((x) => Number(x.id) === r.id)));
  } finally {
    await app.sql(`DELETE FROM db_records_all WHERE name IN ('Kola Copy', 'Phone Twin')`);
  }
});

test('sampled records are logged as AI record access', async () => {
  const r = await ok({});
  const rows = await app.sql('SELECT entity, entity_id FROM ai_record_access WHERE request_id = $1 ORDER BY 1, 2', [r.meta.request_id]);
  assert.ok(rows.some((x) => x.entity === 'pool' && Number(x.entity_id) === 7));
  assert.ok(rows.some((x) => x.entity === 'lead' && Number(x.entity_id) === 4));
});

test('non-admins are refused', async () => {
  const run = runner(app.pool, { userId: 4 });
  await assert.rejects(run(TOOL, {}), (e) => e.code === 'FORBIDDEN');
});

test('invalid inputs', async () => {
  await expectError(app.base, tok, TOOL, { scope: 'tasks' }, 'INVALID_ARGUMENT', 'scope');
  await expectError(app.base, tok, TOOL, { include_demo: true }, 'UNKNOWN_FIELD', 'include_demo');
});
