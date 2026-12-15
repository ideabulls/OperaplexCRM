// Rate limits, result size limits and the query timeout.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('../helpers/context');
const { call } = require('../helpers/mcp');

let app;
before(async () => { app = await setup(); });
after(async () => { await app.stop(); });

const connId = async (userId) => (await app.sql('SELECT max(id) AS id FROM ai_connections WHERE user_id = $1 AND revoked_at IS NULL', [userId]))[0].id;
const fill = (conn, user, n, age = '0 seconds') => app.sql(
  `INSERT INTO ai_requests (request_id, connection_id, user_id, tool, outcome, at)
   SELECT 'req_fill_' || $1::text || '_' || g, $1::bigint, $2::bigint, 'search', 'ok', now() - $4::interval FROM generate_series(1, $3::int) g`, [conn, user, n, age]);

test('the 61st call in a minute is RATE_LIMITED with retry_after 60', async () => {
  const c = await app.conn('test_super');
  let last;
  for (let i = 0; i < 61; i++) last = await call(app.base, c.access_token, 'search', { query: 'zz' });
  assert.equal(last.error.code, 'RATE_LIMITED');
  assert.equal(last.error.retry_after_seconds, 60);
  assert.equal(last.error.retryable, true);
});

test('120 calls a minute per user, across connections', async () => {
  const a = await app.conn('test_admin_ai');
  const other = (await app.sql(`INSERT INTO ai_connections (user_id, client_id, name) SELECT 2, client_id, 'second' FROM ai_connections WHERE user_id = 2 LIMIT 1 RETURNING id`))[0].id;
  await fill(other, 2, 120);
  const r = await call(app.base, a.access_token, 'search', { query: 'zz' });
  assert.equal(r.error.code, 'RATE_LIMITED');
  assert.match(r.error.message, /for this user/);
});

test('2000 calls a day per connection: retry after an hour', async () => {
  const s = await (require('../helpers/oauth').connect(app.base, 'test_super'));
  const id = await connId(1);
  await fill(id, 1, 2000, '2 hours');
  await app.sql(`UPDATE ai_requests SET user_id = 6 WHERE connection_id = $1`, [id]);
  const r = await call(app.base, s.access_token, 'search', { query: 'zz' });
  assert.equal(r.error.code, 'RATE_LIMITED');
  assert.equal(r.error.retry_after_seconds, 3600);
});

test('more than 500 rows: RESULT_TOO_LARGE', async () => {
  const s = await (require('../helpers/oauth').connect(app.base, 'test_super'));
  await app.sql(`INSERT INTO users (username, full_name, email, password, initials)
    SELECT 'bulk' || g, 'Bulk ' || g, 'bulk' || g || '@users.test', 'x', 'BK' FROM generate_series(1, 500) g`);
  try {
    const r = await call(app.base, s.access_token, 'team_overview', {});
    assert.equal(r.error.code, 'RESULT_TOO_LARGE');
    assert.match(r.error.message, /500 rows/);
  } finally {
    await app.sql(`DELETE FROM users WHERE username LIKE 'bulk%'`);
  }
});

test('more than 256 KB: RESULT_TOO_LARGE', async () => {
  const s = await (require('../helpers/oauth').connect(app.base, 'test_super'));
  await app.sql(`INSERT INTO users (username, full_name, email, password, initials)
    SELECT 'wide' || g, repeat('W', 400) || g, 'wide' || g || '@users.test', 'x', 'WD' FROM generate_series(1, 400) g`);
  try {
    const r = await call(app.base, s.access_token, 'team_overview', {});
    assert.equal(r.error.code, 'RESULT_TOO_LARGE');
    assert.match(r.error.message, /256 KB/);
  } finally {
    await app.sql(`DELETE FROM users WHERE username LIKE 'wide%'`);
  }
});

test('a query running past 10 seconds: TIMEOUT, retryable', { timeout: 30000 }, async () => {
  const s = await (require('../helpers/oauth').connect(app.base, 'test_super'));
  const locker = await app.pool.connect();
  try {
    await locker.query('BEGIN');
    await locker.query('LOCK TABLE leads_all IN ACCESS EXCLUSIVE MODE');
    const r = await call(app.base, s.access_token, 'list_leads', {});
    assert.equal(r.error.code, 'TIMEOUT');
    assert.equal(r.error.retryable, true);
  } finally {
    await locker.query('ROLLBACK');
    locker.release();
  }
});
