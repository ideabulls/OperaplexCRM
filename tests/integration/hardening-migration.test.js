// Migration 0010_oauth_hardening.sql on a database at 0009 with registered
// AI apps (made-up), plus its dry run, check file and documented rollback.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { createEmptyDb, migrationFiles, MIGRATIONS } = require('../helpers/db');

const SEED = fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'seed.sql'), 'utf8');
const read = (f) => fs.readFileSync(path.join(MIGRATIONS, f), 'utf8');
const last = (res) => [].concat(res).filter((r) => r.rows).pop().rows;
const dbs = [];
after(async () => { for (const d of dbs) await d.drop(); });

// The rollback in docs/ai-access.md (kept in step with this copy).
const ROLLBACK = `begin;
drop trigger if exists audit on ai_trusted_redirects;
drop table if exists ai_trusted_redirects;
drop table if exists auth_attempts;
alter table ai_clients drop column if exists trusted;
commit;
`;

async function dbAt0009() {
  const db = await createEmptyDb();
  dbs.push(db);
  await db.client(async (c) => {
    await c.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
    END $$`);
    for (const f of migrationFiles().filter((f) => f < '0010')) await c.query(read(f));
    await c.query(SEED);
    await c.query(`
      INSERT INTO ai_clients (id, name, redirect_uris) VALUES
        ('aic_live', 'Claude', ARRAY['https://claude.ai/api/mcp/auth_callback']),
        ('aic_other', 'Other', ARRAY['https://other.example/cb']);
      INSERT INTO ai_connections (user_id, client_id, name) VALUES (1, 'aic_live', 'Claude');`);
  });
  return db;
}

test('the dry run lists apps and changes nothing', async () => {
  const db = await dbAt0009();
  await db.client(async (c) => {
    const rows = last(await c.query(read('0010_oauth_hardening_dryrun.sql')));
    assert.deepEqual(rows.map((r) => [r.app, r.trusted_after_0010, Number(r.active_connections)]), [['Claude', 'yes', 1], ['Other', 'no', 0]]);
    assert.equal((await c.query(`SELECT to_regclass('public.ai_trusted_redirects') t`)).rows[0].t, null);
  });
});

test('0010 seeds Claude, backfills trusted apps and passes its check', async () => {
  const db = await dbAt0009();
  await db.client(async (c) => {
    const n0 = (await c.query('SELECT count(*)::int n FROM audit_log')).rows[0].n;
    const res = last(await c.query(read('0010_oauth_hardening.sql')));
    assert.ok(res.every((r) => r.status === 'ok'), JSON.stringify(res));
    const t = (await c.query('SELECT id, trusted FROM ai_clients ORDER BY id')).rows;
    assert.deepEqual(t.map((r) => [r.id, !!r.trusted]), [['aic_live', true], ['aic_other', false]]);
    const check = last(await c.query(read('0010_oauth_hardening_check.sql')));
    for (const r of check) assert.equal(r.status, 'ok', r.item);
    // nothing audited by 0010 itself (the trigger comes after the seed); the check left nothing behind
    assert.equal((await c.query('SELECT count(*)::int n FROM audit_log')).rows[0].n, n0);
    assert.equal((await c.query(`SELECT count(*)::int n FROM ai_trusted_redirects`)).rows[0].n, 2);
    for (const tbl of ['ai_trusted_redirects', 'auth_attempts']) {
      const g = (await c.query(`select has_table_privilege('anon', $1, 'select') a`, [tbl])).rows[0];
      assert.ok(!g.a, tbl);
    }
  });
});

test('the check warns when an untrusted app is still connected', async () => {
  const db = await dbAt0009();
  await db.client(async (c) => {
    await c.query(`INSERT INTO ai_connections (user_id, client_id, name) VALUES (1, 'aic_other', 'Other')`);
    await c.query(read('0010_oauth_hardening.sql'));
    const check = last(await c.query(read('0010_oauth_hardening_check.sql')));
    assert.match(check.find((r) => r.item === 'apps with an active connection are trusted').status, /^CHECK: 1 untrusted/);
  });
});

test('the table refuses wildcards, plain http and non-hex username keys', async () => {
  const db = await dbAt0009();
  await db.client(async (c) => {
    await c.query(read('0010_oauth_hardening.sql'));
    for (const u of ['https://*.example/cb', 'http://x.example/cb', 'https://x.example/cb?a=1']) {
      await assert.rejects(c.query('INSERT INTO ai_trusted_redirects (redirect_uri) VALUES ($1)', [u]), u);
    }
    await assert.rejects(c.query(`INSERT INTO auth_attempts (surface, username_key, success) VALUES ('app', 'test_sales', false)`));
  });
});

test('the documented rollback returns the schema to 0009', async () => {
  const db = await dbAt0009();
  await db.client(async (c) => {
    await c.query(read('0010_oauth_hardening.sql'));
    await c.query(ROLLBACK);
    assert.equal((await c.query(`SELECT to_regclass('public.auth_attempts') t`)).rows[0].t, null);
    assert.equal((await c.query(`SELECT count(*)::int n FROM information_schema.columns WHERE table_name = 'ai_clients' AND column_name = 'trusted'`)).rows[0].n, 0);
    assert.equal((await c.query('SELECT count(*)::int n FROM ai_clients')).rows[0].n, 2);
  });
});
