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

types.setTypeParser(20, (v) => Number(v));                     // bigint ids
types.setTypeParser(1700, (v) => Number(v));                   // numeric money
types.setTypeParser(1082, (v) => v);                           // date: 'YYYY-MM-DD'
types.setTypeParser(1184, (v) => new Date(v).toISOString());   // timestamptz
types.setTypeParser(16, (v) => (v === 't' ? 1 : 0));           // boolean -> 1/0

let pool = null;
function getPool() {
  if (pool) return pool;
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
  pool = new Pool({
    connectionString: process.env.DATABASE_URL,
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
  const q = async (sql, params) => getPool().query(translate(sql), clean(params));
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

// Same name the routes already import. A fresh handle per call keeps each
// request's insertId separate.
async function getDb() {
  return makeHandle();
}

module.exports = { getDb, getPool, translate };
