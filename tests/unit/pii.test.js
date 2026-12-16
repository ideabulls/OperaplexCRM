// Phase 1.1 D2: the PII detector (lib/ai/pii.js). The same case table checks
// the SQL copy in migration 0008 (tests/integration/privacy-migration.test.js).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { maskText, maskValue, mask, logError } = require('../../lib/ai/pii');
const CASES = require('../fixtures/pii-cases.json');

test('the case table has at least 40 cases', () => {
  assert.ok(CASES.length >= 40, `${CASES.length} cases`);
});

for (const [name, input, expected] of CASES) {
  test(`D2: ${name}`, () => {
    assert.equal(mask(input), expected);
    assert.equal(mask(mask(input)), mask(input), 'masking twice equals masking once');
  });
}

test('match counts', () => {
  assert.equal(maskText('call 0803 123 4567 or ada@kanu.ng').matches, 2);
  assert.equal(maskText('wa.me/2348031234567 and x.com/ada').matches, 2);
  assert.equal(maskText('Invoice 20261215, NGN 9,500,000.00 on 2026-12-15').matches, 0);
  assert.equal(maskText('a***@kanu.ng *******567').matches, 0, 'already masked text counts nothing');
});

test('empty and missing values', () => {
  assert.deepEqual(maskText(null), { text: null, matches: 0 });
  assert.deepEqual(maskText(undefined), { text: undefined, matches: 0 });
  assert.deepEqual(maskText(''), { text: '', matches: 0 });
  assert.equal(mask(12345), '12345');
});

test('maskValue masks every string in nested objects and arrays', () => {
  const r = maskValue({ query: 'ada@kanu.ng', n: 5, ok: true, z: null, list: ['0803 123 4567', { deep: 'wa.me/2348031234567' }] });
  assert.deepEqual(r.value, { query: 'a***@kanu.ng', n: 5, ok: true, z: null, list: ['*******567', { deep: '[social link hidden]' }] });
  assert.equal(r.matches, 3);
  assert.deepEqual(maskValue(null), { value: null, matches: 0 });
});

test('logError prints the code and a masked message only', (t) => {
  const lines = [];
  t.mock.method(console, 'error', (...a) => lines.push(a.join(' ')));
  const err = new Error('lookup failed for ada@kanu.ng at 0803 123 4567');
  err.code = '23505';
  logError('X:', err);
  logError('Y:', 'plain text ada@kanu.ng');
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^X: \[23505\] lookup failed for a\*\*\*@kanu\.ng at \*\*\*\*\*\*\*567$/);
  assert.ok(!lines.join('\n').includes('ada@kanu.ng'));
  assert.ok(!/at .*\.js:\d+/.test(lines[0]), 'no stack trace');
});
