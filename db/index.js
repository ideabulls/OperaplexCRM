// Postgres (Supabase) data layer.
//
// The routes were written for SQLite through sql.js, using db.get2 / db.all2 /
// db.exec2 / db.insertId. This module keeps that same interface (now async)
// so the routes barely change, and translates the few SQLite habits they use:
//   ?                      -> $1, $2, ...
//   INSERT OR IGNORE INTO  -> INSERT INTO ... ON CONFLICT DO NOTHING
//   insertId()             -> RETURNING id on inserts into tables with an id
// Rows come back shaped like SQLite gave them, so the front end is unchanged:
// booleans as 1/0, numbers as numbers, dates as ISO strings.
//
// Connection: DATABASE_URL, the Supabase pooler string (transaction mode,
// port 6543) on Vercel. Never commit it.

const { Pool, types } = require('pg');
const actor = require('../lib/actor');

types.setTypeParser(20, (v) => Number(v));                     // bigint ids
types.setTypeParser(1700, (v) => Number(v));                   // numeric money
types.setTypeParser(1082, (v) => v);                           // date: 'YYYY-MM-DD'
types.setTypeParser(1184, (v) => new Date(v).toISOString());   // timestamptz
types.setTypeParser(16, (v) => (v === 't' ? 1 : 0));           // boolean -> 1/0

let pool = null;

// Reads DATABASE_URL by hand rather than with new URL(), so a password with
// symbols (@ # / ? % [ ]) still works, and stray quotes, spaces, brackets or a
// pasted "DATABASE_URL=" prefix are ignored. Returns pg connection fields.
function parseDatabaseUrl(raw) {
  let s = String(raw || '').trim();
  s = s.replace(/^DATABASE_URL\s*=\s*/i, '').trim();
  s = s.replace(/^["']+|["']+$/g, '').trim();
  const m = s.match(/^(postgres(?:ql)?):\/\/(.*)$/i);
  if (!m) return { error: 'does not start with postgresql://' };
  const rest = m[2];
  const at = rest.lastIndexOf('@');
  if (at < 0) return { error: 'has no @ before the host' };
  const cred = rest.slice(0, at);
  const hostPart = rest.slice(at + 1);
  const colon = cred.indexOf(':');
  if (colon < 0) return { error: 'has no password (missing : after the user name)' };
  const user = cred.slice(0, colon);
  let password = cred.slice(colon + 1);
  if (/^\[.*\]$/.test(password)) password = password.slice(1, -1);
  try { password = decodeURIComponent(password); } catch (_) { /* keep as typed */ }
  const hm = hostPart.match(/^([^:/?\s]+)(?::(\d+))?(?:\/([^?\s]*))?/);
  if (!hm) return { error: 'host part is not readable' };
  return { user, password, host: hm[1], port: Number(hm[2] || 5432), database: hm[3] || 'postgres' };
}

// Safe summary of DATABASE_URL for /api/health: no password, no user name.
function describeDatabaseUrl() {
  const raw = process.env.DATABASE_URL;
  if (!raw) return { set: false };
  const p = parseDatabaseUrl(raw);
  if (p.error) return { set: true, readable: false, problem: p.error, length: String(raw).length };
  return {
    set: true, readable: true, host: p.host, port: p.port, database: p.database,
    userLooksRight: /^postgres\.[a-z0-9]+$/.test(p.user), passwordLength: p.password.length,
    passwordStillPlaceholder: /YOUR-PASSWORD/i.test(p.password),
  };
}

function getPool() {
  if (pool) return pool;
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
  const p = parseDatabaseUrl(process.env.DATABASE_URL);
  if (p.error) throw new Error('DATABASE_URL ' + p.error);
  pool = new Pool({
    user: p.user, password: p.password, host: p.host, port: p.port, database: p.database,
    // One connection per serverless instance; Supabase's pooler fans out.
    max: Number(process.env.PG_POOL_MAX || 1),
    ssl: process.env.PGSSL === 'disable' ? false : { rejectUnauthorized: false },
    options: '-c timezone=UTC',
  });
  return pool;
}

// Tables without an id column (composite keys): no RETURNING id.
const NO_ID = new Set(['lead_owners', 'user_roles', 'session']);

function translate(sql) {
  let out = sql;
  let ignore = false;
  if (/^\s*INSERT\s+OR\s+IGNORE\s+INTO/i.test(out)) {
    out = out.replace(/INSERT\s+OR\s+IGNORE\s+INTO/i, 'INSERT INTO');
    ignore = true;
  }
  let n = 0;
  out = out.replace(/\?/g, () => '$' + ++n);
  const ins = out.match(/^\s*INSERT\s+INTO\s+"?(\w+)"?/i);
  if (ins) {
    out = out.replace(/;\s*$/, '');
    if (ignore) out += ' ON CONFLICT DO NOTHING';
    if (!NO_ID.has(ins[1].toLowerCase()) && !/\bRETURNING\b/i.test(out)) out += ' RETURNING id';
  }
  return out;
}

function makeHandle() {
  let lastId = 0;
  // SQLite quietly matched nothing for a NaN id (e.g. /api/todos/abc), giving a
  // 404; Postgres would raise an error. Sending NULL keeps the old behaviour.
  const clean = (params) => (params || []).map((p) => (typeof p === 'number' && Number.isNaN(p) ? null : p));
  const q = async (sql, params) => query(translate(sql), clean(params));
  return {
    async all2(sql, params) {
      return (await q(sql, params)).rows;
    },
    async get2(sql, params) {
      return (await q(sql, params)).rows[0];
    },
    async exec2(sql, params) {
      const r = await q(sql, params);
      if (r.rows && r.rows[0] && r.rows[0].id != null) lastId = r.rows[0].id;
      return r;
    },
    insertId() {
      return lastId;
    },
  };
}

// C1: every INSERT, UPDATE or DELETE runs in a short transaction that first
// tells the audit trigger who is acting (lib/actor.js). Reads are unchanged.
// Without an actor (scripts, tests) the change is recorded as source "sql".
const WRITE_RE = /^\s*(?:WITH\b[\s\S]*?\)\s*)?(INSERT|UPDATE|DELETE)\b/i;

async function query(sql, params) {
  const p = getPool();
  const a = actor.current();
  if (!a || !WRITE_RE.test(sql)) return p.query(sql, params);
  const client = await p.connect();
  try {
    await client.query('BEGIN');
    await client.query(actor.setSql(a));
    const r = await client.query(sql, params);
    await client.query('COMMIT');
    return r;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// Same name the routes already import. A fresh handle per call keeps each
// request's insertId separate.
async function getDb() {
  return makeHandle();
}

module.exports = { getDb, getPool, query, translate, parseDatabaseUrl, describeDatabaseUrl };
