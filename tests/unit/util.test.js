// lib/ai/util.js: masking, money, Lagos dates and periods, cursors, and the
// test-only date setting.

const { test } = require('node:test');
const assert = require('node:assert/strict');

process.env.SESSION_SECRET = 'unit-test-secret';
const U = require('../../lib/ai/util');

test('maskEmail keeps the first letter and the domain', () => {
  assert.equal(U.maskEmail('buyer@kolafoods.example'), 'b***@kolafoods.example');
  assert.equal(U.maskEmail('  a@b.example '), 'a***@b.example');
  assert.equal(U.maskEmail(''), '');
  assert.equal(U.maskEmail(null), '');
  assert.equal(U.maskEmail('no-at-sign'), '***');
  assert.equal(U.maskEmail('@x.example'), '***');
});

test('maskPhone keeps only the last 3 digits', () => {
  assert.equal(U.maskPhone('+234 801 234 5678'), '*******678');
  assert.equal(U.maskPhone('08031234567'), '*******567');
  assert.equal(U.maskPhone('12'), '***');
  assert.equal(U.maskPhone(''), '');
  assert.equal(U.maskPhone(undefined), '');
});

test('money and dec format two decimals and never NaN', () => {
  assert.deepEqual(U.money(5000, 'USD'), { amount: '5000.00', currency: 'USD' });
  assert.deepEqual(U.money(null, null), { amount: '0.00', currency: 'USD' });
  assert.deepEqual(U.money('abc', 'NGN'), { amount: '0.00', currency: 'NGN' });
  assert.equal(U.dec(12.345), '12.35');
  assert.equal(U.dec('x'), '0.00');
  assert.equal(U.dec(undefined), '0.00');
});

test('person, iso, day and cut', () => {
  assert.deepEqual(U.person('4', 'Chidi Eze', 'CE'), { id: 4, full_name: 'Chidi Eze', initials: 'CE' });
  assert.deepEqual(U.person(4), { id: 4, full_name: '', initials: '' });
  assert.equal(U.person(null), null);
  assert.equal(U.iso('2026-12-15T10:00:00.000Z'), '2026-12-15T10:00:00Z');
  assert.equal(U.iso(new Date('2026-12-15T10:00:00Z')), '2026-12-15T10:00:00Z');
  assert.equal(U.iso(null), null);
  assert.equal(U.iso(''), null);
  assert.equal(U.iso('not a date'), null);
  assert.equal(U.day('2026-12-15T23:00:00Z'), '2026-12-15');
  assert.equal(U.day(null), null);
  assert.equal(U.day(''), null);
  assert.equal(U.cut('  hi  '), 'hi');
  assert.equal(U.cut(null), '');
  assert.equal(U.cut('x'.repeat(2001)), 'x'.repeat(2000) + '…');
  assert.equal(U.cut('abcdef', 3), 'abc…');
});

test('ids and tokens are random and well formed', () => {
  assert.match(U.requestId(), /^req_[A-Za-z0-9_-]{8}$/);
  assert.notEqual(U.randomToken(), U.randomToken());
  assert.equal(U.sha256('a'), 'ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb');
});

test('todayLagos uses Lagos time (UTC+1)', () => {
  assert.equal(U.todayLagos(new Date('2026-12-14T22:59:00Z')), '2026-12-14');
  assert.equal(U.todayLagos(new Date('2026-12-14T23:00:00Z')), '2026-12-15');
  assert.equal(U.todayLagos(new Date('2026-12-31T23:30:00Z')), '2027-01-01');
});

test('lagosDayStart is 23:00 UTC the day before', () => {
  assert.equal(U.lagosDayStart('2026-12-15'), '2026-12-14T23:00:00.000Z');
  assert.equal(U.lagosDayStart('2026-01-01'), '2025-12-31T23:00:00.000Z');
});

test('addDays and daysBetween cross months and years', () => {
  assert.equal(U.addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(U.addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(U.daysBetween('2026-12-01', '2026-12-15'), 14);
  assert.equal(U.daysBetween('2026-12-15', '2026-12-01'), -14);
});

test('periodRange for each period name', () => {
  assert.deepEqual(U.periodRange('last_7_days', '2026-12-15'), { from: '2026-12-09', to: '2026-12-15' });
  assert.deepEqual(U.periodRange('last_30_days', '2026-12-15'), { from: '2026-11-16', to: '2026-12-15' });
  assert.deepEqual(U.periodRange('month_to_date', '2026-12-15'), { from: '2026-12-01', to: '2026-12-15' });
  assert.deepEqual(U.periodRange('quarter_to_date', '2026-12-15'), { from: '2026-10-01', to: '2026-12-15' });
  assert.deepEqual(U.periodRange('quarter_to_date', '2026-02-10'), { from: '2026-01-01', to: '2026-02-10' });
  assert.equal(U.periodRange('yesterday', '2026-12-15'), null);
});

test('checkRange: order and 366-day limit', () => {
  assert.doesNotThrow(() => U.checkRange('2026-01-01', '2027-01-02', 'from', 'to'));
  assert.doesNotThrow(() => U.checkRange(undefined, '2026-01-01', 'from', 'to'));
  assert.throws(() => U.checkRange('2026-05-01', '2026-04-01', 'from', 'to'), (e) => e.code === 'INVALID_ARGUMENT' && e.field === 'to');
  assert.throws(() => U.checkRange('2026-01-01', '2027-01-03', 'from', 'to'), (e) => e.code === 'INVALID_ARGUMENT' && /366/.test(e.message));
});

test('ToolError carries code, field and retry time', () => {
  const e = new U.ToolError('RATE_LIMITED', 'slow down', null, 60);
  assert.equal(e.code, 'RATE_LIMITED');
  assert.equal(e.retryAfter, 60);
  assert.ok(U.RETRYABLE.has('RATE_LIMITED') && !U.RETRYABLE.has('INVALID_ARGUMENT'));
});

test('cursors: round trip, tied to filters, signed, and expire after 15 minutes', (t) => {
  const args = { country: 'Nigeria', limit: 10 };
  const c = U.makeCursor('list_pool_contacts', args, 20);
  assert.equal(U.readCursor('list_pool_contacts', { ...args, cursor: c }), 20);
  assert.equal(U.readCursor('list_pool_contacts', { ...args, limit: 50, cursor: c }), 20, 'limit may change between pages');
  assert.equal(U.readCursor('list_pool_contacts', args), 0, 'no cursor means the first page');
  const bad = (a) => assert.throws(() => U.readCursor('list_pool_contacts', a), (e) => e.code === 'INVALID_CURSOR' && e.field === 'cursor');
  bad({ country: 'Ghana', cursor: c });
  bad({ ...args, cursor: c.replace(/.$/, (x) => (x === 'A' ? 'B' : 'A')) });
  bad({ ...args, cursor: 'garbage' });
  bad({ ...args, cursor: 'a.b' });
  const [body] = c.split('.');
  const forged = Buffer.from(JSON.stringify({ o: 999 })).toString('base64url');
  bad({ ...args, cursor: forged + '.' + c.split('.')[1] });
  assert.ok(body);
  bad({ country: 'Nigeria', cursor: U.makeCursor('list_leads', args, 5) });
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 16 * 60 * 1000 });
  bad({ ...args, cursor: c });
  t.mock.timers.reset();
});

test('AI_TEST_TODAY fixes today only when NODE_ENV is test', (t) => {
  const saved = { today: process.env.AI_TEST_TODAY, env: process.env.NODE_ENV };
  const warn = t.mock.method(console, 'warn', () => {});
  try {
    // A date far from the real one, so the two can never match by chance.
    process.env.AI_TEST_TODAY = '2020-01-01';
    process.env.NODE_ENV = 'production';
    assert.notEqual(U.todayLagos(), '2020-01-01', 'must be ignored in production');
    assert.equal(U.todayLagos(), U.todayLagos(new Date()));
    U.todayLagos();
    assert.equal(warn.mock.callCount(), 1, 'warns once that the setting was refused');
    process.env.NODE_ENV = 'test';
    assert.equal(U.todayLagos(), '2020-01-01');
    assert.equal(U.todayLagos(new Date('2026-01-05T12:00:00Z')), '2026-01-05', 'an explicit time is never overridden');
    process.env.AI_TEST_TODAY = 'not-a-date';
    assert.equal(U.todayLagos(), U.todayLagos(new Date()));
  } finally {
    if (saved.today === undefined) delete process.env.AI_TEST_TODAY; else process.env.AI_TEST_TODAY = saved.today;
    if (saved.env === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = saved.env;
  }
});
