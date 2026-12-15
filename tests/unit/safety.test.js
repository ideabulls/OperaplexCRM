// The test helpers must never reach the live database.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { testServer } = require('../helpers/db');

function withUrl(url, fn) {
  const saved = process.env.TEST_DATABASE_URL;
  if (url === undefined) delete process.env.TEST_DATABASE_URL; else process.env.TEST_DATABASE_URL = url;
  try { return fn(); } finally {
    if (saved === undefined) delete process.env.TEST_DATABASE_URL; else process.env.TEST_DATABASE_URL = saved;
  }
}

test('refuses to run without TEST_DATABASE_URL (DATABASE_URL is never used)', () => {
  process.env.DATABASE_URL = 'postgresql://postgres:x@localhost:5432/postgres';
  withUrl(undefined, () => assert.throws(() => testServer(), /TEST_DATABASE_URL is not set/));
  delete process.env.DATABASE_URL;
});

test('refuses Supabase addresses', () => {
  for (const url of [
    'postgresql://postgres.abc:pw@aws-0-eu-west-1.pooler.supabase.com:6543/postgres',
    'postgresql://postgres:pw@db.abcdefgh.supabase.co:5432/postgres',
  ]) withUrl(url, () => assert.throws(() => testServer(), /Supabase/));
});

test('refuses any host other than this machine or the CI postgres service', () => {
  withUrl('postgresql://postgres:pw@db.example.com:5432/postgres', () => assert.throws(() => testServer(), /Only localhost/));
  withUrl('postgresql://postgres:pw@10.0.0.5:5432/postgres', () => assert.throws(() => testServer(), /Only localhost/));
});

test('accepts localhost and the CI service', () => {
  for (const host of ['localhost', '127.0.0.1', 'postgres']) {
    withUrl(`postgresql://postgres:postgres@${host}:5432/postgres`, () => assert.equal(testServer().host, host));
  }
});

test('the fixture holds no real-looking contact data', () => {
  const sql = require('fs').readFileSync(require('path').join(__dirname, '..', 'fixtures', 'seed.sql'), 'utf8');
  const emails = sql.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]+/g) || [];
  assert.ok(emails.length > 0);
  for (const e of emails) assert.match(e, /\.(example|test)$/, `${e} must use a reserved test domain`);
});
