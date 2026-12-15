// Migration 0008_privacy.sql (D3): masks contact details in old AI request
// log rows. Its SQL copy of the detector must give exactly what
// lib/ai/pii.js gives, on the shared case table.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { createEmptyDb, migrationFiles, MIGRATIONS } = require('../helpers/db');
const { mask, maskValue } = require('../../lib/ai/pii');
const CASES = require('../fixtures/pii-cases.json');

const LEGACY = fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'privacy-legacy.sql'), 'utf8');
const read = (f) => fs.readFileSync(path.join(MIGRATIONS, f), 'utf8');
const MIG = read('0008_privacy.sql');
const DRY = read('0008_privacy_dryrun.sql');
const dbs = [];
after(async () => { for (const d of dbs) await d.drop(); });

async function legacyDb() {
  const db = await createEmptyDb();
  dbs.push(db);
  await db.client(async (c) => {
    await c.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
    END $$`);
    for (const f of migrationFiles().filter((f) => f < '0008')) await c.query(read(f));
    await c.query(LEGACY);
  });
  return db;
}

const snapshot = (c) => c.query('select request_id, arguments from ai_requests order by request_id').then((r) => r.rows);

test('the SQL detector gives exactly the JavaScript result on every case', async () => {
  const db = await legacyDb();
  await db.client(async (c) => {
    const fn = MIG.slice(MIG.indexOf('create or replace function pg_temp.pii_mask(s text)'), MIG.indexOf('drop table if exists pg_temp.pii_result'));
    await c.query(fn);
    for (const [name, input, expected] of CASES) {
      const r = (await c.query('select pg_temp.pii_mask($1) as m, pg_temp.pii_mask(pg_temp.pii_mask($1)) as m2', [input])).rows[0];
      assert.equal(r.m, expected, name);
      assert.equal(r.m, mask(input), name);
      assert.equal(r.m2, r.m, `${name}: idempotent`);
    }
  });
});

test('0008 masks old rows like the app does, reports 0 emails left, and changes nothing else', async () => {
  const db = await legacyDb();
  await db.client(async (c) => {
    const before = await snapshot(c);
    const res = [].concat(await c.query(MIG)).pop().rows;
    const report = Object.fromEntries(res.map((r) => [r.item, Number(r.count)]));
    assert.deepEqual(report, { 'Log rows with arguments': 9, 'Log rows masked now': 5, 'Full email addresses left (expected 0)': 0 });
    const afterRows = await snapshot(c);
    for (let i = 0; i < before.length; i++) {
      assert.deepEqual(afterRows[i].arguments, maskValue(before[i].arguments).value, before[i].request_id);
    }
    assert.deepEqual(afterRows.find((r) => r.request_id === 'req_legacy01').arguments, { query: 'a***@kanu.ng' });
    assert.deepEqual(afterRows.find((r) => r.request_id === 'req_legacy07').arguments, { query: 'c***@firm.co.uk *******567 NGN 9,500,000' });
    // a second run changes nothing
    const again = Object.fromEntries([].concat(await c.query(MIG)).pop().rows.map((r) => [r.item, Number(r.count)]));
    assert.equal(again['Log rows masked now'], 0);
    assert.deepEqual(await snapshot(c), afterRows);
    // no helper is left behind
    const fns = await c.query(`select count(*)::int as n from pg_proc where proname like 'pii_mask%' and pronamespace <> pg_my_temp_schema()`);
    assert.equal(fns.rows[0].n, 0);
  });
});

test('the dry run counts the rows and changes nothing', async () => {
  const db = await legacyDb();
  await db.client(async (c) => {
    const before = await snapshot(c);
    const res = [].concat(await c.query(DRY));
    const counts = res.find((r) => r.rows && r.rows[0] && r.rows[0].item).rows;
    assert.deepEqual(counts.map((r) => [r.item, r.value]), [['Log rows with arguments', '9'], ['Log rows that 0008 would mask', '5']]);
    const sample = res.pop().rows;
    assert.equal(sample.length, 5);
    assert.ok(!JSON.stringify(sample).includes('ada@kanu.ng'), 'the dry run never shows unmasked text');
    assert.deepEqual(await snapshot(c), before);
  });
});
