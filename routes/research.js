// "Imperium Research": an append-only research history on pool records,
// leads and deals (migration 0012). Entries are never changed or removed;
// new information is a new entry, so the whole history stays readable.
//
//   GET  /api/research/summary            per record: entry count, latest date, short preview
//   GET  /api/research/:type/:id          the record's full history, newest first
//   POST /api/research/:type/:id          { content, title?, source? }  add one entry
//   POST /api/research/bulk               { entries: [{ type, id, content, title?, source? }, ...] }
//
// :type is pool, lead or deal. Anyone signed in may read and add.
// Research follows the contact: a lead also shows the research of the pool
// record it came from, and a deal shows its lead's (and that pool record's).

const express = require('express');
const { query } = require('../db');
const { requireAuth } = require('./auth');
const pii = require('../lib/ai/pii');

const router = express.Router();
const q = async (sql, params) => (await query(sql, params)).rows;
const fail = (label) => (err, res) => { pii.logError(label, err); res.status(500).json({ error: 'Internal server error' }); };

const TYPES = { pool: 'db_records', lead: 'leads', deal: 'deals' };
const LABELS = { pool: 'Database Pool', lead: 'Lead', deal: 'Deal' };
const MAX_CONTENT = 200000;
const MAX_BULK = 200;
const PREVIEW = 160;

// Every entry, attached to the record it was written on and to the records
// that record became: pool -> its lead -> that lead's deals; lead -> its deals.
const LINKED = `
  SELECT n.id AS note_id, n.record_type AS target_type, n.record_id AS target_id FROM research_notes n
  UNION ALL
  SELECT n.id, 'lead', p.converted_lead_id FROM research_notes n
    JOIN db_records_all p ON n.record_type = 'pool' AND p.id = n.record_id AND p.converted_lead_id IS NOT NULL
  UNION ALL
  SELECT n.id, 'deal', d.id FROM research_notes n
    JOIN db_records_all p ON n.record_type = 'pool' AND p.id = n.record_id
    JOIN deals_all d ON d.lead_id = p.converted_lead_id
  UNION ALL
  SELECT n.id, 'deal', d.id FROM research_notes n
    JOIN deals_all d ON n.record_type = 'lead' AND d.lead_id = n.record_id`;

const str = (v) => (v == null ? '' : String(v));

// Checks one entry; returns { error } or the clean values.
function clean(type, id, body) {
  if (!TYPES[type]) return { error: 'Type must be pool, lead or deal' };
  const rid = Number(id);
  if (!Number.isInteger(rid) || rid <= 0) return { error: 'Record id must be a positive whole number' };
  const content = str(body.content);
  if (!content.trim()) return { error: 'Research text is required' };
  if (content.length > MAX_CONTENT) return { error: `Research text is too long (at most ${MAX_CONTENT.toLocaleString('en-US')} characters)` };
  const title = str(body.title).trim();
  if (title.length > 200) return { error: 'Title is too long (at most 200 characters)' };
  const source = str(body.source).trim();
  if (source.length > 100) return { error: 'Source is too long (at most 100 characters)' };
  return { type, id: rid, content, title, source };
}

async function recordName(type, id) {
  const row = (await q(
    type === 'deal'
      ? `SELECT d.id, COALESCE(l.name, '') AS name, d.product FROM deals d LEFT JOIN leads_all l ON l.id = d.lead_id WHERE d.id = $1`
      : `SELECT id, name FROM ${TYPES[type]} WHERE id = $1`,
    [id]))[0];
  if (!row) return null;
  return type === 'deal' && row.product ? `${row.name} · ${row.product}` : row.name;
}

// The "imperiumResearch" field on pool inserts and edits: a string (the
// research text) or { content, title, source }. Source defaults to Imperium.
// Returns null when the field is absent or empty, { error }, or clean values.
function fromField(v) {
  if (v == null || v === '') return null;
  const body = typeof v === 'string' ? { content: v } : (typeof v === 'object' && !Array.isArray(v) ? v : null);
  if (!body) return { error: 'imperiumResearch must be text or { content, title, source }' };
  if (!str(body.content).trim()) return null;
  const e = clean('pool', 1, { ...body, source: body.source == null ? 'Imperium' : body.source });
  if (e.error) return { error: 'imperiumResearch: ' + e.error };
  return { content: e.content, title: e.title, source: e.source };
}

const insert = (e, userId) => q(
  `INSERT INTO research_notes (record_type, record_id, title, content, source, created_by)
   VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, created_at`,
  [e.type, e.id, e.title, e.content, e.source, userId]);

router.get('/summary', requireAuth, async (req, res) => {
  try {
    const rows = await q(`
      WITH t AS (${LINKED})
      SELECT DISTINCT ON (t.target_type, t.target_id)
             t.target_type, t.target_id,
             count(*) OVER (PARTITION BY t.target_type, t.target_id) AS n,
             n.created_at, n.title, left(n.content, ${PREVIEW + 1}) AS preview
      FROM t JOIN research_notes n ON n.id = t.note_id
      ORDER BY t.target_type, t.target_id, n.created_at DESC, n.id DESC`);
    const out = { pool: {}, lead: {}, deal: {} };
    for (const r of rows) {
      let p = r.preview.replace(/\s+/g, ' ').trim();
      if (p.length > PREVIEW) p = p.slice(0, PREVIEW).trimEnd() + '…';
      out[r.target_type][r.target_id] = { count: r.n, latestAt: r.created_at, latestTitle: r.title, preview: p };
    }
    res.json(out);
  } catch (err) { fail('GET /research/summary')(err, res); }
});

router.get('/:type/:id', requireAuth, async (req, res) => {
  try {
    const { type } = req.params;
    if (!TYPES[type]) return res.status(400).json({ error: 'Type must be pool, lead or deal' });
    const id = Number(req.params.id);
    const name = Number.isInteger(id) && id > 0 ? await recordName(type, id) : null;
    if (name == null) return res.status(404).json({ error: 'Record not found' });
    const rows = await q(`
      WITH t AS (${LINKED})
      SELECT n.id, n.record_type, n.record_id, n.title, n.content, n.source, n.created_at, u.full_name
      FROM t JOIN research_notes n ON n.id = t.note_id LEFT JOIN users u ON u.id = n.created_by
      WHERE t.target_type = $1 AND t.target_id = $2
      ORDER BY n.created_at DESC, n.id DESC`, [type, id]);
    res.json({
      record: { type, id, name },
      entries: rows.map((r) => ({
        id: r.id,
        recordType: r.record_type,
        recordId: r.record_id,
        inherited: !(r.record_type === type && r.record_id === id),
        from: LABELS[r.record_type],
        title: r.title,
        content: r.content,
        source: r.source,
        addedBy: r.full_name || '',
        createdAt: r.created_at,
      })),
    });
  } catch (err) { fail('GET /research/:type/:id')(err, res); }
});

router.post('/bulk', requireAuth, async (req, res) => {
  try {
    const list = Array.isArray(req.body.entries) ? req.body.entries : [];
    if (!list.length) return res.status(400).json({ error: 'No entries supplied' });
    if (list.length > MAX_BULK) return res.status(400).json({ error: `At most ${MAX_BULK} entries per call` });
    const results = [];
    let inserted = 0;
    for (let i = 0; i < list.length; i++) {
      const raw = list[i] || {};
      const e = clean(str(raw.type), raw.id, raw);
      if (e.error) { results.push({ index: i, ok: false, error: e.error }); continue; }
      if ((await recordName(e.type, e.id)) == null) { results.push({ index: i, ok: false, error: 'Record not found' }); continue; }
      const row = (await insert(e, req.session.userId))[0];
      inserted++;
      results.push({ index: i, ok: true, id: row.id });
    }
    res.json({ ok: true, inserted, failed: list.length - inserted, results });
  } catch (err) { fail('POST /research/bulk')(err, res); }
});

router.post('/:type/:id', requireAuth, async (req, res) => {
  try {
    const e = clean(req.params.type, req.params.id, req.body || {});
    if (e.error) return res.status(400).json({ error: e.error });
    if ((await recordName(e.type, e.id)) == null) return res.status(404).json({ error: 'Record not found' });
    const row = (await insert(e, req.session.userId))[0];
    res.json({ ok: true, id: row.id, createdAt: row.created_at });
  } catch (err) { fail('POST /research/:type/:id')(err, res); }
});

module.exports = router;
module.exports.fromField = fromField;
// Adds one entry to a record the caller has just written.
module.exports.add = (type, id, r, userId) => insert({ ...r, type, id }, userId);
