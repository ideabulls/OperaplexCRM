// Snapshot files under tests/snapshots. They change only when a person runs
// "npm run test:update-snapshots" on purpose (UPDATE_SNAPSHOTS=1).

const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');

const DIR = path.join(__dirname, '..', 'snapshots');

function matchSnapshot(file, actual, label) {
  const p = path.join(DIR, file);
  const text = JSON.stringify(actual, null, 2) + '\n';
  if (process.env.UPDATE_SNAPSHOTS === '1') {
    fs.mkdirSync(DIR, { recursive: true });
    const all = fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : {};
    all[label] = actual;
    fs.writeFileSync(p, JSON.stringify(all, null, 2) + '\n');
    return;
  }
  assert.ok(fs.existsSync(p), `snapshot ${file} is missing; run npm run test:update-snapshots`);
  const expected = JSON.parse(fs.readFileSync(p, 'utf8'))[label];
  assert.ok(expected !== undefined, `snapshot ${file} has no entry "${label}"; run npm run test:update-snapshots`);
  assert.deepStrictEqual(JSON.parse(text), expected,
    `${label} no longer matches ${file}. If this change is intended, raise the contract version and run npm run test:update-snapshots.`);
}

// The shape of a value: field names and types, not the values themselves.
function shapeOf(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return { '[]': v.length ? v.map(shapeOf).reduce(merge) : 'empty' };
  if (typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, shapeOf(v[k])]));
  return typeof v;
}

function merge(a, b) {
  if (JSON.stringify(a) === JSON.stringify(b)) return a;
  if (a === 'empty') return b;
  if (b === 'empty') return a;
  const isObj = (x) => x && typeof x === 'object';
  if (isObj(a) && isObj(b)) {
    if ('[]' in a && '[]' in b) return { '[]': merge(a['[]'], b['[]']) };
    const out = {};
    for (const k of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
      out[k] = k in a && k in b ? merge(a[k], b[k]) : (k in a ? a[k] : b[k]);
    }
    return out;
  }
  if (isObj(a) && b === 'null') return { ...a, '(nullable)': true };
  if (isObj(b) && a === 'null') return { ...b, '(nullable)': true };
  if (isObj(a) || isObj(b)) return isObj(a) ? { ...a, '(or)': b } : { ...b, '(or)': a };
  return [...new Set([...String(a).split('|'), ...String(b).split('|')])].sort().join('|');
}

module.exports = { matchSnapshot, shapeOf };
