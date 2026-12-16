// Phase 1.1 B1: the sign-in return addresses AI apps may use
// (ai_trusted_redirects). Exact match only. Loopback addresses are accepted
// only in tests (NODE_ENV=test); never on the live site.

const { query } = require('../../db');

const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];

function isLoopback(u) {
  try { const x = new URL(u); return x.protocol === 'http:' && LOOPBACK.includes(x.hostname); } catch (_) { return false; }
}

// An address the Superadmin may add: plain https, no wildcard, query or fragment.
function validNew(u) {
  if (typeof u !== 'string' || u.length > 500 || /[\s*?#]/.test(u)) return false;
  try { const x = new URL(u); return x.protocol === 'https:' && !!x.hostname && x.href === u; } catch (_) { return false; }
}

async function trustedSet(uris) {
  const rows = (await query('SELECT redirect_uri FROM ai_trusted_redirects WHERE removed_at IS NULL AND redirect_uri = ANY($1)', [uris])).rows;
  return new Set(rows.map((r) => r.redirect_uri));
}

async function allTrusted(uris) {
  const list = (uris || []).filter((u) => !(process.env.NODE_ENV === 'test' && isLoopback(u)));
  if (!list.length) return process.env.NODE_ENV === 'test' && (uris || []).length > 0;
  const set = await trustedSet(list);
  return list.every((u) => set.has(u));
}

module.exports = { allTrusted, validNew, isLoopback };
