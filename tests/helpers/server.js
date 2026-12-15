// Starts the real Express app on a random port against a private copy of the
// test database, with test settings. One per test file.

const { createTestDb } = require('./db');

const TEST_TODAY = '2026-12-15';

async function startApp() {
  const db = await createTestDb();
  process.env.DATABASE_URL = db.url;
  process.env.PGSSL = 'disable';
  process.env.PG_POOL_MAX = '4';
  process.env.SESSION_SECRET = 'test-only-session-secret';
  process.env.NODE_ENV = 'test';
  process.env.AI_TEST_TODAY = TEST_TODAY;
  delete process.env.PUBLIC_BASE_URL;
  delete process.env.VERCEL;

  const app = require('../../server');
  const { getPool } = require('../../db');
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const pool = getPool();
  const sql = async (text, values) => (await pool.query(text, values)).rows;

  return {
    base,
    pool,
    sql,
    async stop() {
      if (server.closeAllConnections) server.closeAllConnections();
      await new Promise((r) => server.close(r));
      await pool.end().catch(() => {});
      await db.drop();
    },
  };
}

// Signs in to the CRM web app (cookie session), for the /api routes.
async function login(base, username, password = 'testpass') {
  const r = await fetch(base + '/api/auth/login', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password }),
  });
  if (!r.ok) throw new Error(`login ${username} failed: ${r.status}`);
  // Read the whole body: express-session saves the session before it sends the
  // last byte, so a request sent before then can find no session (401).
  await r.text();
  const cookie = (r.headers.get('set-cookie') || '').split(';')[0];
  const api = async (method, path, body) => {
    const res = await fetch(base + path, {
      method, headers: { cookie, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch (_) { /* CSV or empty */ }
    return { status: res.status, body: json, text, headers: res.headers };
  };
  return { cookie, api };
}

module.exports = { startApp, login, TEST_TODAY };
