// Input validator (lib/ai/schema.js): every keyword the 14 tools use.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validate, isDate } = require('../../lib/ai/schema');

const fails = (schema, args, code, field) => {
  assert.throws(() => validate(schema, args), (e) => {
    assert.equal(e.code, code);
    if (field !== undefined) assert.equal(e.field, field);
    return true;
  });
};
const obj = (properties, required) => ({ type: 'object', properties, ...(required ? { required } : {}) });

test('missing arguments become an empty object with defaults filled in', () => {
  assert.deepEqual(validate(obj({ limit: { type: 'integer', default: 25 } }), undefined), { limit: 25 });
  assert.deepEqual(validate(obj({ limit: { type: 'integer', default: 25 } }), null), { limit: 25 });
});

test('arguments that are not an object are refused', () => {
  fails(obj({}), [], 'INVALID_ARGUMENT');
  fails(obj({}), 'text', 'INVALID_ARGUMENT');
});

test('unknown fields are refused with UNKNOWN_FIELD and the field name', () => {
  fails(obj({ a: { type: 'string' } }), { b: 1 }, 'UNKNOWN_FIELD', 'b');
  fails(obj({}), { b: 1 }, 'UNKNOWN_FIELD', 'b');
});

test('required fields', () => {
  fails(obj({ q: { type: 'string' } }, ['q']), {}, 'INVALID_ARGUMENT', 'q');
  fails(obj({ q: { type: 'string' } }, ['q']), { q: null }, 'INVALID_ARGUMENT', 'q');
});

test('null counts as not given', () => {
  assert.deepEqual(validate(obj({ s: { type: 'string', default: 'x' } }), { s: null }), { s: 'x' });
});

test('strings: type, trimming, enum, length, pattern', () => {
  const s = obj({ s: { type: 'string', minLength: 2, maxLength: 4 } });
  assert.deepEqual(validate(s, { s: '  ab  ' }), { s: 'ab' });
  fails(s, { s: 5 }, 'INVALID_ARGUMENT', 's');
  fails(s, { s: ' a ' }, 'INVALID_ARGUMENT', 's');
  fails(s, { s: 'abcde' }, 'INVALID_ARGUMENT', 's');
  const e = obj({ e: { type: 'string', enum: ['a', 'b'] } });
  assert.deepEqual(validate(e, { e: ' a' }), { e: 'a' });
  fails(e, { e: 'c' }, 'INVALID_ARGUMENT', 'e');
  const p = obj({ c: { type: 'string', pattern: '^[A-Z]{3}$', patternMessage: 'must be 3 uppercase letters' } });
  assert.deepEqual(validate(p, { c: 'USD' }), { c: 'USD' });
  assert.throws(() => validate(p, { c: 'usd' }), /3 uppercase letters/);
  const p2 = obj({ c: { type: 'string', pattern: '^x$' } });
  assert.throws(() => validate(p2, { c: 'y' }), /wrong format/);
});

test('dates: real calendar days only', () => {
  const d = obj({ d: { type: 'string', format: 'date' } });
  assert.deepEqual(validate(d, { d: '2026-12-15' }), { d: '2026-12-15' });
  assert.deepEqual(validate(d, { d: '2028-02-29' }), { d: '2028-02-29' });
  for (const bad of ['2026-02-30', '2026-13-01', '15-12-2026', '2026-12-15T00:00:00Z', '']) fails(d, { d: bad }, 'INVALID_ARGUMENT', 'd');
  assert.equal(isDate('2026-04-31'), false);
});

test('date-times: ISO 8601 with a time zone', () => {
  const d = obj({ t: { type: 'string', format: 'date-time' } });
  for (const ok of ['2026-12-15T14:00:00Z', '2026-12-15T14:00Z', '2026-12-15T14:00:00.123+01:00']) assert.equal(validate(d, { t: ok }).t, ok);
  for (const bad of ['2026-12-15', '2026-12-15T14:00:00', 'yesterday']) fails(d, { t: bad }, 'INVALID_ARGUMENT', 't');
});

test('integers: whole numbers within range', () => {
  const i = obj({ n: { type: 'integer', minimum: 1, maximum: 100 } });
  assert.deepEqual(validate(i, { n: 100 }), { n: 100 });
  for (const bad of [0, 101, 1.5, '5', true]) fails(i, { n: bad }, 'INVALID_ARGUMENT', 'n');
});

test('numbers: finite within range', () => {
  const n = obj({ v: { type: 'number', minimum: 0, maximum: 10 } });
  assert.deepEqual(validate(n, { v: 2.5 }), { v: 2.5 });
  for (const bad of [-1, 11, '2', Infinity, NaN]) fails(n, { v: bad }, 'INVALID_ARGUMENT', 'v');
});

test('booleans: true or false only', () => {
  const b = obj({ b: { type: 'boolean', default: true } });
  assert.deepEqual(validate(b, { b: false }), { b: false });
  assert.deepEqual(validate(b, {}), { b: true });
  for (const bad of [1, 'true', 0]) fails(b, { b: bad }, 'INVALID_ARGUMENT', 'b');
});

test('arrays: list, item enum, size, no repeats', () => {
  const a = obj({ a: { type: 'array', items: { type: 'string', enum: ['x', 'y', 'z'] }, minItems: 1, maxItems: 2, uniqueItems: true } });
  assert.deepEqual(validate(a, { a: [' x', 'y'] }), { a: ['x', 'y'] });
  fails(a, { a: 'x' }, 'INVALID_ARGUMENT', 'a');
  fails(a, { a: [] }, 'INVALID_ARGUMENT', 'a');
  fails(a, { a: ['x', 'y', 'z'] }, 'INVALID_ARGUMENT', 'a');
  fails(a, { a: ['x', 'q'] }, 'INVALID_ARGUMENT', 'a');
  fails(a, { a: ['x', 'x'] }, 'INVALID_ARGUMENT', 'a');
  fails(a, { a: [1] }, 'INVALID_ARGUMENT', 'a');
});

test('array defaults are used when the field is left out', () => {
  const a = obj({ g: { type: 'array', items: { type: 'string', enum: ['month'] }, default: ['month'] } });
  assert.deepEqual(validate(a, {}), { g: ['month'] });
});

test('unknown schema types pass the value through', () => {
  assert.deepEqual(validate(obj({ x: {} }), { x: { y: 1 } }), { x: { y: 1 } });
});

test('every tool input schema is accepted by the validator with no arguments or with its required ones', () => {
  const { TOOLS } = require('../../lib/ai/tools');
  const sample = { query: 'kola', id: 1, since: '2026-12-01T00:00:00Z', from: '2026-12-01', to: '2026-12-15', metric: 'new_leads' };
  for (const t of TOOLS) {
    const args = {};
    for (const k of t.inputSchema.required || []) args[k] = sample[k];
    assert.doesNotThrow(() => validate(t.inputSchema, args), t.name);
    assert.equal(t.inputSchema.additionalProperties, false, `${t.name} must refuse unknown fields`);
  }
});
