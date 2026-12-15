// Shared helpers for the AI (MCP) server: errors, masking, money, dates,
// paging cursors. Everything here follows "MCP tool specification v1.0".

const crypto = require('crypto');

const CONTRACT = '1.1';
const BUSINESS_TZ = 'Africa/Lagos';

// A tool-layer error (spec: Error model). The MCP layer turns it into a tool
// result with isError: true.
class ToolError extends Error {
  constructor(code, message, field = null, retryAfter = null) {
    super(message);
    this.code = code;
    this.field = field;
    this.retryAfter = retryAfter;
  }
}

const RETRYABLE = new Set(['RATE_LIMITED', 'TIMEOUT', 'UNAVAILABLE', 'INTERNAL']);

function sha256(s) {
  return crypto.createHash('sha256').update(String(s)).digest('hex');
}

function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

function requestId() {
  return 'req_' + crypto.randomBytes(6).toString('base64url');
}

// ---- masking (spec: Contact-detail masking) --------------------------------

function maskEmail(e) {
  const s = String(e || '').trim();
  if (!s) return '';
  const at = s.lastIndexOf('@');
  if (at < 1) return '***';
  return s[0] + '***' + s.slice(at);
}

function maskPhone(p) {
  const s = String(p || '').trim();
  if (!s) return '';
  const digits = s.replace(/\D/g, '');
  if (digits.length <= 3) return '***';
  return '*'.repeat(7) + digits.slice(-3);
}

// ---- values ---------------------------------------------------------------

function money(amount, currency) {
  const n = Number(amount || 0);
  return { amount: (isNaN(n) ? 0 : n).toFixed(2), currency: currency || 'USD' };
}

function dec(n) {
  const v = Number(n || 0);
  return (isNaN(v) ? 0 : v).toFixed(2);
}

function person(id, fullName, initials) {
  if (id == null) return null;
  return { id: Number(id), full_name: fullName || '', initials: initials || '' };
}

function iso(v) {
  if (v == null || v === '') return null;
  const d = v instanceof Date ? v : new Date(v);
  return isNaN(d) ? null : d.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function day(v) {
  if (v == null || v === '') return null;
  return String(v).slice(0, 10);
}

function cut(text, max = 2000) {
  const s = String(text == null ? '' : text).trim();
  return s.length > max ? s.slice(0, max) + '…' : s;
}

// Tests only: AI_TEST_TODAY=YYYY-MM-DD fixes "today" so the CEO brief
// regression test always gets the same answer. Ignored (with one warning)
// unless NODE_ENV is "test", so it can never change the live app.
let testTodayWarned = false;
function testToday() {
  const v = process.env.AI_TEST_TODAY;
  if (!v) return null;
  if (process.env.NODE_ENV !== 'test') {
    if (!testTodayWarned) {
      console.warn('AI_TEST_TODAY is ignored: it only works when NODE_ENV=test');
      testTodayWarned = true;
    }
    return null;
  }
  return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null;
}

// Today's date (YYYY-MM-DD) in the business time zone.
function todayLagos(now) {
  if (now === undefined) {
    const fixed = testToday();
    if (fixed) return fixed;
    now = new Date();
  }
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: BUSINESS_TZ, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now);
}

function addDays(ymd, n) {
  const d = new Date(ymd + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// Lagos is UTC+1 all year (no daylight saving): local midnight = 23:00 UTC
// the day before. Returns the UTC instant where a Lagos day starts.
function lagosDayStart(ymd) {
  return new Date(Date.parse(ymd + 'T00:00:00+01:00')).toISOString();
}

// Period names used by ceo_brief and team_overview -> { from, to } dates
// (inclusive, Lagos days).
function periodRange(period, today = todayLagos()) {
  switch (period) {
    case 'last_7_days':  return { from: addDays(today, -6), to: today };
    case 'last_30_days': return { from: addDays(today, -29), to: today };
    case 'month_to_date': return { from: today.slice(0, 8) + '01', to: today };
    case 'quarter_to_date': {
      const m = Number(today.slice(5, 7));
      const qm = String(Math.floor((m - 1) / 3) * 3 + 1).padStart(2, '0');
      return { from: today.slice(0, 5) + qm + '-01', to: today };
    }
    default: return null;
  }
}

function daysBetween(fromYmd, toYmd) {
  return Math.round((Date.parse(toYmd + 'T00:00:00Z') - Date.parse(fromYmd + 'T00:00:00Z')) / 86400000);
}

// Shared date-range rules: to not before from, span at most 366 days.
function checkRange(from, to, fromField, toField) {
  if (from && to && to < from) throw new ToolError('INVALID_ARGUMENT', `${toField} must not be before ${fromField}`, toField);
  if (from && to && daysBetween(from, to) > 366) throw new ToolError('INVALID_ARGUMENT', `the range from ${fromField} to ${toField} must span at most 366 days`, toField);
}

// ---- paging cursors (opaque, signed, 15 minutes, tied to the filters) ------

function cursorKey() {
  return process.env.SESSION_SECRET || 'local-dev-only-secret';
}

function filterHash(tool, args) {
  const copy = { ...args };
  delete copy.cursor;
  delete copy.limit;
  const keys = Object.keys(copy).sort();
  return sha256(tool + JSON.stringify(keys.map((k) => [k, copy[k]]))).slice(0, 16);
}

function makeCursor(tool, args, offset) {
  const body = Buffer.from(JSON.stringify({ o: offset, h: filterHash(tool, args), t: Date.now() })).toString('base64url');
  const sig = crypto.createHmac('sha256', cursorKey()).update(body).digest('base64url').slice(0, 22);
  return body + '.' + sig;
}

function readCursor(tool, args) {
  if (args.cursor == null) return 0;
  const bad = () => new ToolError('INVALID_CURSOR', 'cursor is expired or does not match these filters; call again without cursor', 'cursor');
  const [body, sig] = String(args.cursor).split('.');
  if (!body || !sig) throw bad();
  const want = crypto.createHmac('sha256', cursorKey()).update(body).digest('base64url').slice(0, 22);
  if (sig !== want) throw bad();
  let c;
  try { c = JSON.parse(Buffer.from(body, 'base64url').toString()); } catch (_) { throw bad(); }
  if (!c || typeof c.o !== 'number' || c.h !== filterHash(tool, args) || Date.now() - c.t > 15 * 60 * 1000) throw bad();
  return c.o;
}

module.exports = {
  CONTRACT, BUSINESS_TZ, ToolError, RETRYABLE,
  sha256, randomToken, requestId,
  maskEmail, maskPhone, money, dec, person, iso, day, cut,
  todayLagos, addDays, lagosDayStart, periodRange, daysBetween, checkRange,
  makeCursor, readCursor,
};
