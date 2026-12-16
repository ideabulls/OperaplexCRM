// Test databases. Never touches the live CRM:
//   - the only address used is TEST_DATABASE_URL (DATABASE_URL is ignored);
//   - an address on Supabase, or on any host other than this machine or the
//     CI "postgres" service, is refused before anything connects.
// One template database is built per run (migrations + made-up fixture); each
// test file then gets its own copy, which is dropped when the file finishes.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Client } = require('pg');
const { parseDatabaseUrl } = require('../../db');

const ROOT = path.join(__dirname, '..', '..');
const MIGRATIONS = path.join(ROOT, 'supabase', 'migrations');
const SEED = path.join(ROOT, 'tests', 'fixtures', 'seed.sql');
const TEMPLATE = 'crm_test_template';
const ALLOWED_HOSTS = new Set(['localhost', '127.0.0.1', '::1', 'postgres']);

function testServer() {
  const raw = process.env.TEST_DATABASE_URL;
  if (!raw) throw new Error('TEST_DATABASE_URL is not set. Point it at a local Postgres 16, for example postgresql://postgres:postgres@localhost:5432/postgres');
  if (/supabase\.(co|com)/i.test(raw)) throw new Error('Refusing to run tests against Supabase. TEST_DATABASE_URL must be a local test database.');
  const p = parseDatabaseUrl(raw);
  if (p.error) throw new Error('TEST_DATABASE_URL ' + p.error);
  if (!ALLOWED_HOSTS.has(p.host)) throw new Error(`Refusing to run tests against host "${p.host}". Only localhost or the CI postgres service are allowed.`);
  return p;
}

function urlFor(p, database) {
  return `postgresql://${encodeURIComponent(p.user)}:${encodeURIComponent(p.password)}@${p.host}:${p.port}/${database}`;
}

async function withClient(database, fn) {
  const p = testServer();
  const c = new Client({ user: p.user, password: p.password, host: p.host, port: p.port, database, ssl: false });
  await c.connect();
  try { return await fn(c); } finally { await c.end(); }
}

function migrationFiles() {
  return fs.readdirSync(MIGRATIONS).filter((f) => /^\d{4}_.*\.sql$/.test(f) && !/dryrun|_check/.test(f)).sort();
}

// Builds the template: fresh database, Supabase's API roles, migrations in
// order, then the fixture.
async function buildTemplate() {
  const p = testServer();
  await withClient(p.database, async (c) => {
    await c.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`, [TEMPLATE]);
    await c.query(`DROP DATABASE IF EXISTS ${TEMPLATE}`);
    await c.query(`CREATE DATABASE ${TEMPLATE}`);
    // Supabase creates these roles; the migrations revoke rights from them.
    await c.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
    END $$`);
  });
  const files = migrationFiles();
  await withClient(TEMPLATE, async (c) => {
    for (const f of files) await c.query(fs.readFileSync(path.join(MIGRATIONS, f), 'utf8'));
    await c.query(fs.readFileSync(SEED, 'utf8'));
    await c.query(fs.readFileSync(path.join(path.dirname(SEED), 'trusted.sql'), 'utf8'));
  });
  return files;
}

// An empty database (with Supabase's API roles) for migration tests that load
// their own files. Returns { name, url, client(fn), drop }.
async function createEmptyDb() {
  const p = testServer();
  const name = `crm_mig_${process.pid}_${crypto.randomBytes(3).toString('hex')}`;
  await withClient(p.database, (c) => c.query(`CREATE DATABASE ${name}`));
  return {
    name,
    url: urlFor(p, name),
    client: (fn) => withClient(name, fn),
    drop: () => withClient(p.database, async (c) => {
      await c.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`, [name]);
      await c.query(`DROP DATABASE IF EXISTS ${name}`);
    }),
  };
}

// A private copy of the template for one test file.
async function createTestDb() {
  const p = testServer();
  const name = `crm_test_${process.pid}_${crypto.randomBytes(3).toString('hex')}`;
  await withClient(p.database, async (c) => {
    for (let i = 0; ; i++) {
      try { await c.query(`CREATE DATABASE ${name} TEMPLATE ${TEMPLATE}`); break; } catch (err) {
        // Two copies started at the same moment: wait and try again.
        if (i >= 20 || !/being accessed/.test(err.message)) throw err;
        await new Promise((r) => setTimeout(r, 100 + Math.random() * 200));
      }
    }
  });
  return {
    name,
    url: urlFor(p, name),
    drop: () => withClient(p.database, async (c) => {
      await c.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`, [name]);
      await c.query(`DROP DATABASE IF EXISTS ${name}`);
    }),
  };
}

module.exports = { testServer, buildTemplate, createTestDb, createEmptyDb, migrationFiles, MIGRATIONS, TEMPLATE };
