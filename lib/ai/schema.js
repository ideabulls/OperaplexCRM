// A small JSON Schema checker for tool inputs. The same schema objects are
// published in tools/list, so what the AI is told and what is enforced can
// never drift apart. Supports only the keywords the tools use.

const { ToolError } = require('./util');

function isDate(s) {
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s + 'T00:00:00Z')) &&
    new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s;
}

function isDateTime(s) {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(s) && !isNaN(Date.parse(s));
}

function describe(enumList) {
  return enumList.join(', ');
}

function checkValue(name, v, s) {
  const bad = (msg) => new ToolError('INVALID_ARGUMENT', `${name} ${msg}`, name);

  switch (s.type) {
    case 'string': {
      if (typeof v !== 'string') throw bad('must be a string');
      v = v.trim();
      if (s.enum && !s.enum.includes(v)) throw bad(`must be one of: ${describe(s.enum)}`);
      if (s.minLength != null && v.length < s.minLength) throw bad(`must be at least ${s.minLength} characters`);
      if (s.maxLength != null && v.length > s.maxLength) throw bad(`must be at most ${s.maxLength} characters`);
      if (s.pattern && !new RegExp(s.pattern).test(v)) throw bad(s.patternMessage || 'has the wrong format');
      if (s.format === 'date' && !isDate(v)) throw bad('must be a date as YYYY-MM-DD');
      if (s.format === 'date-time' && !isDateTime(v)) throw bad('must be an ISO 8601 timestamp, for example 2026-12-15T14:00:00Z');
      return v;
    }
    case 'integer':
      if (typeof v !== 'number' || !Number.isInteger(v)) throw bad('must be a whole number');
      if (s.minimum != null && v < s.minimum) throw bad(`must be at least ${s.minimum}`);
      if (s.maximum != null && v > s.maximum) throw bad(`must be at most ${s.maximum}`);
      return v;
    case 'number':
      if (typeof v !== 'number' || !isFinite(v)) throw bad('must be a number');
      if (s.minimum != null && v < s.minimum) throw bad(`must be at least ${s.minimum}`);
      if (s.maximum != null && v > s.maximum) throw bad(`must be at most ${s.maximum}`);
      return v;
    case 'boolean':
      if (typeof v !== 'boolean') throw bad('must be true or false');
      return v;
    case 'array': {
      if (!Array.isArray(v)) throw bad('must be a list');
      if (s.minItems != null && v.length < s.minItems) throw bad(`must have at least ${s.minItems} item(s)`);
      if (s.maxItems != null && v.length > s.maxItems) throw bad(`must have at most ${s.maxItems} items`);
      const out = v.map((item) => {
        if (s.items.enum && !s.items.enum.includes(typeof item === 'string' ? item.trim() : item)) {
          throw bad(`items must be one of: ${describe(s.items.enum)}`);
        }
        return checkValue(name, item, s.items);
      });
      if (s.uniqueItems && new Set(out).size !== out.length) throw bad('must not repeat a value');
      return out;
    }
    default:
      return v;
  }
}

// Returns a cleaned copy of args with defaults filled in.
function validate(schema, args) {
  if (args == null) args = {};
  if (typeof args !== 'object' || Array.isArray(args)) {
    throw new ToolError('INVALID_ARGUMENT', 'arguments must be an object');
  }
  const props = schema.properties || {};
  for (const k of Object.keys(args)) {
    if (!props[k]) throw new ToolError('UNKNOWN_FIELD', `${k} is not an input of this tool; allowed: ${Object.keys(props).join(', ') || 'none'}`, k);
  }
  const out = {};
  for (const [k, s] of Object.entries(props)) {
    const v = args[k];
    if (v === undefined || v === null) {
      if ((schema.required || []).includes(k)) throw new ToolError('INVALID_ARGUMENT', `${k} is required`, k);
      if (s.default !== undefined) out[k] = s.default;
      continue;
    }
    out[k] = checkValue(k, v, s);
  }
  return out;
}

module.exports = { validate, isDate };
