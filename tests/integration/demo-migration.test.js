// Migration 0007_demo.sql on rows shaped like the live CRM before it ran
// (tests/fixtures/demo-legacy.sql, made-up). Builds its own databases with
// migrations 0001-0006 only, then runs the dry run and 0007.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { createEmptyDb, migrationFiles, MIGRATIONS } = require('../helpers/db');

const LEGACY = fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'demo-legacy.sql'), 'utf8');
const read = (f) => fs.readFileSync(path.join(MIGRATIONS, f), 'utf8');
const dbs = [];
after(async () => { for (const d of dbs) await d.drop(); });

async function legacyDb(extraSql = '') {
  const db = await createEmptyDb();
  dbs.push(db);
  await db.client(async (c) => {
    await c.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
    END $$`);
    for (const f of migrationFiles().filter((f) => f < '0007')) await c.query(read(f));
    await c.query(LEGACY + extraSql);
  });
  return db;
}

const tagged = (c) => c.query(`
  select 'leads' t, array_agg(id order by id) ids from leads_all where is_demo
  union all select 'deals', array_agg(id order by id) from deals_all where is_demo
  union all select 'tasks', array_agg(id order by id) from todos_all where is_demo
  union all select 'pool', array_agg(id order by id) from db_records_all where is_demo`)
  .then((r) => Object.fromEntries(r.rows.map((x) => [x.t, (x.ids || []).map(Number)])));

const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

test('0007 tags exactly leads 1-5, deals 1-5, tasks 1-9, pool 1-3', async () => {
  const db = await legacyDb();
  await db.client(async (c) => {
    const res = await c.query(read('0007_demo.sql'));
    const summary = [].concat(res).pop().rows.map((r) => [r.list, Number(r.tagged_demo), Number(r.expected)]);
    assert.deepEqual(summary, [['Leads', 5, 5], ['Deals', 5, 5], ['Tasks', 9, 9], ['Database Pool', 3, 3]]);
    assert.deepEqual(await tagged(c), { leads: range(1, 5), deals: range(1, 5), tasks: range(1, 9), pool: range(1, 3) });
    // The views show the new column; the API roles still cannot read them.
    // (booleans read as 1/0: the app's pg type parsers are loaded)
    const v = await c.query(`select is_demo from leads where id = 6`);
    assert.equal(v.rows[0].is_demo, 0);
    const g = await c.query(`select has_table_privilege('anon', 'leads', 'select') a`);
    assert.equal(g.rows[0].a, 0);
  });
});

test('the dry run lists the same records and changes nothing', async () => {
  const db = await legacyDb();
  await db.client(async (c) => {
    const before = await c.query(`select md5(string_agg(x, ',' order by x)) h from (select l::text x from leads_all l union all select d::text from deals_all d union all select t::text from todos_all t union all select p::text from db_records_all p) s`);
    const r = await c.query(read('0007_demo_dryrun.sql'));
    const byType = {};
    for (const row of r.rows) (byType[row.type] ||= []).push(Number(row.id));
    assert.deepEqual(byType, { 'Database Pool': range(1, 3), Deal: range(1, 5), Lead: range(1, 5), Task: range(1, 9) });
    const after = await c.query(`select md5(string_agg(x, ',' order by x)) h from (select l::text x from leads_all l union all select d::text from deals_all d union all select t::text from todos_all t union all select p::text from db_records_all p) s`);
    assert.equal(after.rows[0].h, before.rows[0].h);
    const col = await c.query(`select count(*)::int n from information_schema.columns where table_name = 'leads_all' and column_name = 'is_demo'`);
    assert.equal(col.rows[0].n, 0);
  });
});

test('a sample lead that was renamed is not tagged, nor its deals and tasks', async () => {
  const db = await legacyDb(`update leads_all set name = 'Brightwave Solutions Nigeria' where id = 2;`);
  await db.client(async (c) => {
    await c.query(read('0007_demo.sql'));
    const t = await tagged(c);
    assert.deepEqual(t.leads, [1, 3, 4, 5]);
    assert.deepEqual(t.deals, [1, 2, 4, 5]);
    assert.ok(!t.tasks.includes(2) && !t.tasks.includes(5));
  });
});
