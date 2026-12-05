#!/usr/bin/env node
// Builds the files that copy a Nexus CRM SQLite database into Supabase.
//
//   node scripts/migrate/build-import.js path/to/crm.db [out-dir]
//
// It only READS the SQLite file (opened in memory with sql.js) and writes:
//   data.sql      - every row as INSERTs, in one transaction, ids kept
//   verify.sql    - a query to run in Supabase afterwards; it returns one
//                   row per table with a row count and an md5 fingerprint
//   expected.txt  - what verify.sql must return if the copy is exact
//
// data.sql contains customer data and password hashes: never commit it.
// The out dir defaults to ./migration-out, which .gitignore excludes.
//
// The script stops with an error, writing nothing, if it meets a value it
// cannot carry over exactly (an unknown date format, a non-0/1 flag, ...).

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const initSqlJs = require('sql.js');

// Table order respects foreign keys. Each column is tagged with how it is
// converted. `key` is the ORDER BY used for the fingerprint.
const TABLES = [
  { name: 'roles', key: ['id'], cols: { id: 'int', name: 'text', description: 'text' } },
  { name: 'users', key: ['id'], cols: { id: 'int', username: 'text', full_name: 'text', email: 'text', password: 'text', initials: 'text', is_active: 'bool', created_at: 'ts' } },
  { name: 'user_roles', key: ['user_id', 'role_id'], cols: { user_id: 'int', role_id: 'int' } },
  { name: 'leads', key: ['id'], cols: { id: 'int', name: 'text', email: 'text', phone: 'text', source: 'text', temp: 'text', status: 'text', product: 'text', notes: 'text', created_by: 'int', created_at: 'ts', updated_at: 'ts' } },
  { name: 'lead_owners', key: ['lead_id', 'user_id'], cols: { lead_id: 'int', user_id: 'int' } },
  { name: 'lead_actions', key: ['id'], cols: { id: 'int', lead_id: 'int', action_type: 'text', description: 'text', next_action: 'text', done_by: 'int', action_date: 'ts', created_at: 'ts' } },
  { name: 'lead_responses', key: ['id'], cols: { id: 'int', lead_id: 'int', summary: 'text', counter_action: 'text', response_date: 'ts', created_at: 'ts' } },
  { name: 'db_records', key: ['id'], cols: { id: 'int', name: 'text', email: 'text', phone: 'text', industry: 'text', contact_person: 'text', designation: 'text', notes: 'text', added_by: 'int', created_at: 'ts' } },
  { name: 'deals', key: ['id'], cols: { id: 'int', lead_id: 'int', title: 'text', product: 'text', value: 'num', currency: 'text', stage: 'text', payment_status: 'text', amount_paid: 'num', deal_date: 'ts', created_by: 'int', created_at: 'ts', updated_at: 'ts' } },
  { name: 'deal_events', key: ['id'], cols: { id: 'int', deal_id: 'int', event_type: 'text', detail: 'text', done_by: 'int', created_at: 'ts' } },
  { name: 'todos', key: ['id'], cols: { id: 'int', title: 'text', lead_id: 'int', deal_id: 'int', user_id: 'int', due_date: 'date', priority: 'text', done: 'bool', created_by: 'int', created_at: 'ts', completed_at: 'ts' } },
];

const NULL = '\\N';

function fail(msg) {
  console.error('STOPPED: ' + msg);
  process.exit(1);
}

// SQLite stores dates two ways in this app:
//   '2026-06-04 11:59:43'       from datetime('now'), which is UTC
//   '2026-05-21T11:59:44.208Z'  from JavaScript toISOString()
// Both are parsed as UTC and written as ISO with milliseconds.
function toIso(v, where) {
  let s = String(v);
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,3})?$/.test(s)) s = s.replace(' ', 'T') + 'Z';
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(s)) fail(`unknown date format ${JSON.stringify(v)} in ${where}`);
  const d = new Date(s);
  if (isNaN(d)) fail(`invalid date ${JSON.stringify(v)} in ${where}`);
  return d.toISOString();
}

// Returns [sqlLiteral, fingerprintText] for one value.
function convert(type, v, where) {
  if (v === null || v === undefined) return ['NULL', NULL];
  switch (type) {
    case 'text': {
      const s = String(v);
      return ["'" + s.replace(/'/g, "''") + "'", s];
    }
    case 'int': {
      if (!Number.isSafeInteger(Number(v))) fail(`not an integer ${JSON.stringify(v)} in ${where}`);
      const s = String(Number(v));
      return [s, s];
    }
    case 'bool': {
      if (v !== 0 && v !== 1) fail(`flag is not 0 or 1: ${JSON.stringify(v)} in ${where}`);
      return [v ? 'true' : 'false', v ? 't' : 'f'];
    }
    case 'num': {
      if (typeof v !== 'number' || !isFinite(v)) fail(`not a number ${JSON.stringify(v)} in ${where}`);
      const s = String(v);
      if (/e/i.test(s)) fail(`number in exponent form ${s} in ${where}`);
      return [s, s];
    }
    case 'ts': {
      const iso = toIso(v, where);
      return ["'" + iso + "'", iso];
    }
    case 'date': {
      const s = String(v);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) fail(`unknown date format ${JSON.stringify(v)} in ${where}`);
      return ["'" + s + "'", s];
    }
    default:
      fail('unknown column type ' + type);
  }
}

// The same fingerprint text, computed by Postgres.
function pgExpr(type, col) {
  const c = `"${col}"`;
  switch (type) {
    case 'text': return c;
    case 'int': return `${c}::text`;
    case 'bool': return `case when ${c} then 't' else 'f' end`;
    case 'num': return `${c}::text`;
    case 'ts': return `to_char(${c} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
    case 'date': return `to_char(${c}, 'YYYY-MM-DD')`;
  }
}

async function main() {
  const [src, outArg] = process.argv.slice(2);
  if (!src) fail('usage: node scripts/migrate/build-import.js path/to/crm.db [out-dir]');
  const outDir = path.resolve(outArg || 'migration-out');

  const buf = fs.readFileSync(src);
  const sha = crypto.createHash('sha256').update(buf).digest('hex');
  const SQL = await initSqlJs();
  const db = new SQL.Database(buf);
  const q = (sql) => {
    const r = db.exec(sql);
    return r.length ? r[0].values.map((v) => Object.fromEntries(r[0].columns.map((c, i) => [c, v[i]]))) : [];
  };

  if (q('PRAGMA integrity_check')[0].integrity_check !== 'ok') fail('SQLite integrity check failed');

  // Every table and column in the file must be accounted for, so nothing is left behind.
  const present = q("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").map((r) => r.name);
  const known = TABLES.map((t) => t.name);
  const extra = present.filter((n) => !known.includes(n));
  if (extra.length) fail('tables not handled by this script: ' + extra.join(', '));
  for (const t of TABLES) {
    if (!present.includes(t.name)) fail('table missing from the database: ' + t.name);
    const cols = q(`PRAGMA table_info("${t.name}")`).map((r) => r.name);
    const missing = Object.keys(t.cols).filter((c) => !cols.includes(c));
    const unknown = cols.filter((c) => !(c in t.cols));
    if (missing.length || unknown.length) fail(`${t.name}: columns differ (missing ${missing}, unhandled ${unknown})`);
  }

  const seq = Object.fromEntries(q('SELECT name, seq FROM sqlite_sequence').map((r) => [r.name, r.seq]));

  const data = [
    `-- Generated by scripts/migrate/build-import.js on ${new Date().toISOString()}`,
    `-- Source: ${path.basename(src)}  sha256 ${sha}`,
    '-- Contains customer data and password hashes. Do not commit or share.',
    'begin;',
    "set local time zone 'UTC';",
  ];
  const expected = [];
  const verify = [];

  for (const t of TABLES) {
    const names = Object.keys(t.cols);
    const rows = q(`SELECT * FROM "${t.name}" ORDER BY ${t.key.map((k) => `"${k}"`).join(', ')}`);
    const lines = [];
    const values = [];
    for (const row of rows) {
      const where = `${t.name} ${t.key.map((k) => `${k}=${row[k]}`).join(',')}`;
      const conv = names.map((c) => convert(t.cols[c], row[c], `${where} column ${c}`));
      values.push('(' + conv.map((x) => x[0]).join(', ') + ')');
      lines.push(conv.map((x) => x[1]).join('\t'));
    }
    if (values.length) {
      const override = t.cols.id ? ' overriding system value' : '';
      data.push(`insert into ${t.name} (${names.map((c) => `"${c}"`).join(', ')})${override} values\n  ${values.join(',\n  ')};`);
    }
    if (t.cols.id) {
      // Next id continues after the higher of SQLite's counter and the largest id,
      // so an id that was used and deleted is never handed out again.
      const maxId = rows.reduce((m, r) => Math.max(m, r.id), 0);
      const next = Math.max(seq[t.name] || 0, maxId);
      if (next > 0) data.push(`select setval(pg_get_serial_sequence('${t.name}', 'id'), ${next}, true);`);
    }
    const md5 = rows.length ? crypto.createHash('md5').update(lines.join('\n'), 'utf8').digest('hex') : null;
    expected.push(`${t.name}\t${rows.length}\t${md5 || 'empty'}`);

    const rowExpr = names.map((c) => `coalesce(${pgExpr(t.cols[c], c)}, '\\N')`).join(` || E'\\t' || `);
    const order = t.key.map((k) => `"${k}"`).join(', ');
    verify.push(`select '${t.name}' as table_name, count(*) as row_count, coalesce(md5(string_agg(${rowExpr}, E'\\n' order by ${order})), 'empty') as fingerprint from ${t.name}`);
  }
  data.push('commit;');

  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'data.sql'), data.join('\n') + '\n');
  fs.writeFileSync(path.join(outDir, 'verify.sql'), '-- Run in Supabase after data.sql. Every row must equal expected.txt.\n' + verify.join('\nunion all\n') + '\norder by table_name;\n');
  const exp = expected.sort().join('\n');
  fs.writeFileSync(path.join(outDir, 'expected.txt'), `# source sha256 ${sha}\n# table\trows\tfingerprint\n${exp}\n`);
  console.log(`Source sha256 ${sha}\nWrote ${outDir}/data.sql, verify.sql, expected.txt\n\n${exp}`);
}

main();
