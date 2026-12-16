// Phase 1.1 B3: sign-in throttling for the app login, the AI sign-in page and
// the change-password check (auth_attempts).
//   Username rule: 5 failures within 15 minutes, counted since the last
//   success, lock that username for 15 minutes from the 5th failure.
//   IP rule: 20 failures from one IP within 15 minutes lock that IP for 15
//   minutes.
// Usernames are stored as a keyed hash (never the typed text), so a password
// typed into the username box is never kept. Real and unknown usernames are
// treated the same. Attempts made while locked are refused and not counted.

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { query } = require('../db');
const { ipHash } = require('./ai/authlog');

const USER_LIMIT = 5;
const IP_LIMIT = 20;
const SURFACES = new Set(['app', 'oauth', 'change_password']);
// Compared against when the username is unknown, so a wrong username takes as
// long as a wrong password.
const DUMMY_HASH = bcrypt.hashSync('operaplex-dummy-password', 10);

function userKey(username) {
  const k = String(username || '').trim().toLowerCase().slice(0, 100);
  return crypto.createHmac('sha256', process.env.SESSION_SECRET || 'local-dev-only-secret').update('user:' + k).digest('hex');
}

const LOCK_SQL = (col, sinceSuccess) => `
  SELECT ceil(extract(epoch FROM max(f.at) + interval '15 minutes' - now()) / 60)::int AS minutes
    FROM auth_attempts f
   WHERE f.${col} = $1 AND NOT f.success AND f.at > now() - interval '30 minutes'
     ${sinceSuccess}
     AND (SELECT count(*) FROM auth_attempts g
           WHERE g.${col} = $1 AND NOT g.success AND g.at > f.at - interval '15 minutes' AND g.at <= f.at
           ${sinceSuccess.replace(/f\.at/g, 'g.at')}) >= $2
  HAVING max(f.at) + interval '15 minutes' > now()`;
const SINCE_SUCCESS = `AND f.at > coalesce((SELECT max(s.at) FROM auth_attempts s WHERE s.username_key = $1 AND s.success), '-infinity')`;

// Minutes left on a lock for this username or IP, or 0 when not locked.
async function lockedMinutes(username, req) {
  const u = (await query(LOCK_SQL('username_key', SINCE_SUCCESS), [userKey(username), USER_LIMIT])).rows[0];
  const ih = ipHash(req);
  const i = ih ? (await query(LOCK_SQL('ip_hash', ''), [ih, IP_LIMIT])).rows[0] : null;
  return Math.max(u ? Math.max(u.minutes, 1) : 0, i ? Math.max(i.minutes, 1) : 0);
}

async function record(surface, username, req, success) {
  if (!SURFACES.has(surface)) throw new Error('unknown surface ' + surface);
  await query('INSERT INTO auth_attempts (surface, username_key, ip_hash, success) VALUES ($1, $2, $3, $4)',
    [surface, userKey(username), ipHash(req), !!success]);
}

// Checks a password with throttling. user is the users row (or undefined).
// Returns { ok: true } | { ok: false } | { locked: minutes }.
async function checkPassword(surface, username, password, user, req) {
  const minutes = await lockedMinutes(username, req);
  if (minutes) return { locked: minutes };
  const ok = bcrypt.compareSync(String(password || ''), user ? user.password : DUMMY_HASH) && !!user;
  await record(surface, username, req, ok);
  return { ok };
}

const lockMessage = (m) => `Too many sign-in attempts. Try again in ${m} minute${m === 1 ? '' : 's'}.`;

// Superadmin unlock: forget this username's recent failures.
async function unlock(username) {
  await query(`DELETE FROM auth_attempts WHERE username_key = $1 AND NOT success AND at > now() - interval '30 minutes'`, [userKey(username)]);
}

async function userLockedMinutes(username) {
  const u = (await query(LOCK_SQL('username_key', SINCE_SUCCESS), [userKey(username), USER_LIMIT])).rows[0];
  return u ? Math.max(u.minutes, 1) : 0;
}

module.exports = { checkPassword, lockedMinutes, userLockedMinutes, unlock, lockMessage, userKey, record };
