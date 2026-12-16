// Migration 0009_audit.sql on a database at 0008 with existing audit rows
// (made-up seed data), then its check file. Old rows keep a null actor.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { createEmptyDb, migrationFiles, MIGRATIONS } = require('../helpers/db');

const SEED = fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'seed.sql'), 'utf8');
const read = (f) => fs.readFileSync(path.join(MIGRATIONS, f), 'utf8');
const dbs = [];
after(async () => { for (const d of dbs) await d.drop(); });

async function dbAt0008() {
  const db = await createEmptyDb();
  dbs.push(db);
  await db.client(async (c) => {
    await c.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
    END $$`);
    for (const f of migrationFiles().filter((f) => f < '0009')) await c.query(read(f));
    await c.query(SEED);
    await c.query(`UPDATE leads_all SET notes = 'before 0009' WHERE id = 1`);
  });
  return db;
}

test('0009 adds the actor columns without touching old audit rows', async () => {
  const db = await dbAt0008();
  await db.client(async (c) => {
    const before = (await c.query('SELECT id, table_name, row_id, action, before, after, at FROM audit_log ORDER BY id')).rows;
    assert.ok(before.length > 0);
    const res = await c.query(read('0009_audit.sql'));
    const last = [].concat(res).pop().rows;
    assert.ok(last.length >= 1 && last.every((r) => Object.values(r).includes('ok')), JSON.stringify(last));
    const after = (await c.query('SELECT id, table_name, row_id, action, before, after, at FROM audit_log ORDER BY id')).rows;
    assert.deepEqual(after, before);
    const filled = (await c.query('SELECT count(*)::int n FROM audit_log WHERE actor_source IS NOT NULL OR actor_user_id IS NOT NULL')).rows[0].n;
    assert.equal(filled, 0);
  });
});

test('0009_audit_check reports every line ok and leaves nothing behind', async () => {
  const db = await dbAt0008();
  await db.client(async (c) => {
    await c.query(read('0009_audit.sql'));
    const n0 = (await c.query('SELECT count(*)::int n FROM audit_log')).rows[0].n;
    const res = await c.query(read('0009_audit_check.sql'));
    const rows = [].concat(res).pop().rows;
    assert.ok(rows.length >= 6);
    for (const r of rows) assert.equal(r.status, 'ok', r.item);
    assert.equal((await c.query('SELECT count(*)::int n FROM audit_log')).rows[0].n, n0);
  });
});

test('the new tables refuse the public API roles', async () => {
  const db = await dbAt0008();
  await db.client(async (c) => {
    await c.query(read('0009_audit.sql'));
    for (const t of ['ai_record_access', 'ai_auth_events']) {
      const g = (await c.query(`select has_table_privilege('anon', $1, 'select') a, has_table_privilege('authenticated', $1, 'select') b`, [t])).rows[0];
      assert.ok(!g.a && !g.b, t);
    }
  });
});

test('a token fingerprint must be 8 hex characters', async () => {
  const db = await dbAt0008();
  await db.client(async (c) => {
    await c.query(read('0009_audit.sql'));
    await assert.rejects(c.query(`INSERT INTO ai_auth_events (event, token_fingerprint) VALUES ('token_rejected', 'full-token-value')`));
    await c.query(`INSERT INTO ai_auth_events (event, token_fingerprint) VALUES ('token_rejected', '0a1b2c3d')`);
  });
});

test('the nightly retention script deletes only AI log rows older than 365 days and attempts older than 30', async () => {
  const db = await dbAt0008();
  await db.client(async (c) => {
    await c.query(read('0009_audit.sql'));
    await c.query(read('0010_oauth_hardening.sql')); // the script also cleans auth_attempts
    await c.query(`
      INSERT INTO auth_attempts (at, surface, success) VALUES (now() - interval '31 days', 'app', false), (now() - interval '29 days', 'app', false);
      INSERT INTO ai_requests (request_id, at, tool, outcome) VALUES
        ('req_old', now() - interval '366 days', 'ceo_brief', 'ok'), ('req_new', now() - interval '364 days', 'ceo_brief', 'ok');
      INSERT INTO ai_record_access (at, request_id, entity, entity_id) VALUES
        (now() - interval '400 days', 'req_old', 'lead', 1), (now() - interval '10 days', 'req_new', 'lead', 1);
      INSERT INTO ai_auth_events (at, event) VALUES (now() - interval '366 days', 'login_ok'), (now(), 'login_ok');`);
    const auditBefore = (await c.query('SELECT count(*)::int n FROM audit_log')).rows[0].n;
    const sql = fs.readFileSync(path.join(__dirname, '..', '..', 'scripts', 'ai-log-retention.sql'), 'utf8');
    const res = [].concat(await c.query(sql)).find((r) => r.rows && r.rows[0] && 'ai_requests_deleted' in r.rows[0]).rows[0];
    assert.deepEqual([res.ai_requests_deleted, res.ai_record_access_deleted, res.ai_auth_events_deleted, res.auth_attempts_deleted].map(Number), [1, 1, 1, 1]);
    const left = (await c.query(`SELECT (SELECT count(*) FROM ai_requests)::int r, (SELECT count(*) FROM ai_record_access)::int a, (SELECT count(*) FROM ai_auth_events)::int e`)).rows[0];
    assert.deepEqual([left.r, left.a, left.e], [1, 1, 1]);
    assert.equal((await c.query('SELECT count(*)::int n FROM audit_log')).rows[0].n, auditBefore, 'no CRM data touched');
  });
});

// The rollback in docs/ai-access.md (kept in step with this copy).
const ROLLBACK = `begin;
drop trigger if exists audit on roles;
drop trigger if exists audit on ai_connections;
drop trigger if exists audit_update on ai_connections;
create or replace function audit_row() returns trigger
language plpgsql set search_path = public as $$
declare
  b jsonb := case when tg_op in ('UPDATE','DELETE') then to_jsonb(old) - 'password' end;
  a jsonb := case when tg_op in ('INSERT','UPDATE') then to_jsonb(new) - 'password' end;
begin
  insert into audit_log (table_name, row_id, action, before, after)
  values (tg_table_name, coalesce(a->>'id', b->>'id', a->>'lead_id', b->>'lead_id', a->>'user_id', b->>'user_id'), lower(tg_op), b, a);
  return null;
end $$;
drop table if exists ai_record_access;
drop table if exists ai_auth_events;
drop index if exists audit_log_at_idx;
drop index if exists audit_log_actor_at_idx;
alter table audit_log drop column if exists actor_user_id,
                      drop column if exists actor_connection_id,
                      drop column if exists actor_source;
commit;
`;

test('the documented rollback returns the schema to 0008 and keeps audit rows', async () => {
  const db = await dbAt0008();
  await db.client(async (c) => {
    const cols = async () => (await c.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'audit_log' ORDER BY column_name`)).rows.map((r) => r.column_name);
    const before = await cols();
    await c.query(read('0009_audit.sql'));
    await c.query(`UPDATE leads_all SET notes = 'after 0009' WHERE id = 2`);
    const n = (await c.query('SELECT count(*)::int n FROM audit_log')).rows[0].n;
    await c.query(ROLLBACK);
    assert.deepEqual(await cols(), before);
    assert.equal((await c.query('SELECT count(*)::int n FROM audit_log')).rows[0].n, n);
    assert.equal((await c.query(`SELECT to_regclass('public.ai_auth_events') t`)).rows[0].t, null);
    await c.query(`UPDATE leads_all SET notes = 'after rollback' WHERE id = 2`);
    assert.equal((await c.query('SELECT count(*)::int n FROM audit_log')).rows[0].n, n + 1, 'the old trigger still records changes');
  });
});
