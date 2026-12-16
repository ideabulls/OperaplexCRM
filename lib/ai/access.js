// Phase 1.1 C2: which records each AI answer showed (ai_record_access).
// Ids only, one row per distinct record, written after a successful call.

const { query } = require('../../db');
const pii = require('./pii');

const ENTITIES = new Set(['pool', 'lead', 'deal', 'task', 'user']);

async function recordAccess({ requestId, connectionId, userId, seen }) {
  const uniq = new Map();
  for (const [e, id] of seen || []) {
    if (ENTITIES.has(e) && Number.isInteger(id) && id > 0) uniq.set(e + ':' + id, [e, id]);
  }
  if (!uniq.size) return 0;
  const rows = [...uniq.values()];
  try {
    await query(
      `INSERT INTO ai_record_access (request_id, connection_id, user_id, entity, entity_id)
       SELECT $1, $2, $3, e, i FROM unnest($4::text[], $5::bigint[]) AS x(e, i)`,
      [requestId, connectionId, userId, rows.map((r) => r[0]), rows.map((r) => r[1])]);
  } catch (err) {
    pii.logError('ai_record_access write failed:', err);
  }
  return rows.length;
}

module.exports = { recordAccess };
