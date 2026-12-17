const express = require('express');
const { getDb } = require('../db');
const authRouter = require('./auth');
const { socialValues } = require('../lib/social');
const { contactValues, COUNTRY_SQL, countryValues } = require('../lib/contact');
const research = require('./research');

const router = express.Router();
const requireAuth = authRouter.requireAuth;

const SELECT_COLS = `
  d.id,
  d.name,
  d.email,
  d.phone,
  d.industry,
  d.contact_person,
  d.designation,
  d.notes,
  d.linkedin_url,
  d.x_url,
  d.facebook_url,
  d.tags,
  d.email_opt_out,
  d.consent_source,
  d.consent_date,
  d.country,
  d.is_demo,
  d.added_by,
  d.created_at,
  u.full_name AS added_by_name
`;

const INSERT_SQL = `INSERT INTO db_records
  (name, email, phone, industry, contact_person, designation, notes, added_by,
   linkedin_url, x_url, facebook_url, tags, email_opt_out, consent_source, consent_date, country)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${COUNTRY_SQL})`;

const str = (v) => (v == null ? '' : String(v)).trim();

function insertValues(r, userId) {
  return [
    str(r.name), str(r.email), str(r.phone), str(r.industry), str(r.contactPerson),
    str(r.designation), str(r.notes), userId, ...socialValues(r), ...contactValues(r),
    ...countryValues(r.country, r.phone),
  ];
}

// GET /api/dbrecords
router.get('/', requireAuth, async (req, res) => {
  try {
    const db = await getDb();
    const rows = await db.all2(`
      SELECT ${SELECT_COLS}
      FROM db_records d
      LEFT JOIN users u ON u.id = d.added_by
      ORDER BY d.created_at DESC, d.id DESC
    `);
    res.json(rows.map(r => ({ ...r, isDemo: !!r.is_demo })));
  } catch (err) {
    console.error('GET /dbrecords error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /api/dbrecords/countries  — country names for the Country fields
router.get('/countries', requireAuth, async (req, res) => {
  try {
    const db = await getDb();
    const rows = await db.all2(
      `SELECT country FROM dial_codes
       UNION SELECT country FROM db_records WHERE country <> ''
       UNION SELECT country FROM leads WHERE country <> ''
       ORDER BY 1`
    );
    res.json(rows.map((r) => r.country));
  } catch (err) {
    console.error('GET /dbrecords/countries error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/dbrecords  — create a single record
router.post('/', requireAuth, async (req, res) => {
  try {
    if (!str(req.body.name)) {
      return res.status(400).json({ error: 'Name is required' });
    }
    const rs = research.fromField(req.body.imperiumResearch);
    if (rs && rs.error) return res.status(400).json({ error: rs.error });
    const db = await getDb();
    await db.exec2(INSERT_SQL, insertValues(req.body, req.session.userId));
    const id = db.insertId();
    if (rs) await research.add('pool', id, rs, req.session.userId);
    res.json({ ok: true, id, researchAdded: !!rs });
  } catch (err) {
    console.error('POST /dbrecords error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/dbrecords/bulk  — CSV import: { records: [ {...}, ... ] }
// A row is skipped as a duplicate when its email is already in the pool or in
// leads, or, for a row with no email, when the pool already has that name.
// Repeats inside the same file count as duplicates too.
router.post('/bulk', requireAuth, async (req, res) => {
  try {
    const records = Array.isArray(req.body.records) ? req.body.records : [];
    if (!records.length) {
      return res.status(400).json({ error: 'No records supplied' });
    }

    const db = await getDb();
    const emails = new Set((await db.all2(
      `SELECT lower(email) AS e FROM db_records WHERE email <> ''
       UNION SELECT lower(email) FROM leads WHERE email <> ''`
    )).map((r) => r.e));
    const names = new Set((await db.all2(
      `SELECT lower(name) AS n FROM db_records`
    )).map((r) => r.n));

    let inserted = 0;
    let skipped = 0;
    let researchAdded = 0;
    const duplicates = [];
    const errors = [];

    for (let i = 0; i < records.length; i++) {
      const r = records[i] || {};
      const name = str(r.name);
      if (!name) { skipped++; continue; }
      const rs = research.fromField(r.imperiumResearch);
      if (rs && rs.error) { skipped++; errors.push({ index: i, name, error: rs.error }); continue; }
      const email = str(r.email).toLowerCase();
      const dup = email ? emails.has(email) : names.has(name.toLowerCase());
      if (dup) { duplicates.push(name); continue; }
      await db.exec2(INSERT_SQL, insertValues(r, req.session.userId));
      if (rs) { await research.add('pool', db.insertId(), rs, req.session.userId); researchAdded++; }
      if (email) emails.add(email);
      names.add(name.toLowerCase());
      inserted++;
    }

    res.json({ ok: true, inserted, skipped, duplicates: duplicates.length, duplicateNames: duplicates.slice(0, 10), researchAdded, errors });
  } catch (err) {
    console.error('POST /dbrecords/bulk error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// PUT /api/dbrecords/:id  — edit an existing record
router.put('/:id', requireAuth, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const db = await getDb();

    const existing = await db.get2('SELECT * FROM db_records WHERE id = ?', [id]);
    if (!existing) {
      return res.status(404).json({ error: 'Record not found' });
    }

    const b = req.body;
    const pick = (k, col) => str(b[k] ?? existing[col]);
    const name = pick('name', 'name');
    if (!name) {
      return res.status(400).json({ error: 'Name is required' });
    }
    const rs = research.fromField(b.imperiumResearch);
    if (rs && rs.error) return res.status(400).json({ error: rs.error });

    await db.exec2(
      `UPDATE db_records
       SET name = ?, email = ?, phone = ?, industry = ?, contact_person = ?, designation = ?, notes = ?,
           linkedin_url = ?, x_url = ?, facebook_url = ?,
           tags = ?, email_opt_out = ?, consent_source = ?, consent_date = ?,
           country = ${COUNTRY_SQL}
       WHERE id = ?`,
      [
        name,
        pick('email', 'email'),
        pick('phone', 'phone'),
        pick('industry', 'industry'),
        pick('contactPerson', 'contact_person'),
        pick('designation', 'designation'),
        pick('notes', 'notes'),
        ...socialValues(b, existing),
        ...contactValues(b, existing),
        ...countryValues(pick('country', 'country'), pick('phone', 'phone')),
        id
      ]
    );
    // Research is never overwritten: a value here is added as a new entry.
    if (rs) await research.add('pool', id, rs, req.session.userId);

    res.json({ ok: true, researchAdded: !!rs });
  } catch (err) {
    console.error('PUT /dbrecords/:id error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// DELETE /api/dbrecords/:id  (hides the record; see migration 0003)
router.delete('/:id', requireAuth, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const db = await getDb();

    const row = await db.get2('SELECT id FROM db_records WHERE id = ?', [id]);
    if (!row) {
      return res.status(404).json({ error: 'Record not found' });
    }

    await db.exec2('DELETE FROM db_records WHERE id = ?', [id]);
    res.json({ ok: true });
  } catch (err) {
    console.error('DELETE /dbrecords/:id error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/dbrecords/:id/convert  — convert a record into a lead
router.post('/:id/convert', requireAuth, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const db = await getDb();

    const row = await db.get2('SELECT * FROM db_records WHERE id = ?', [id]);
    if (!row) {
      return res.status(404).json({ error: 'Record not found' });
    }

    const product = str(req.body.product);
    const temp    = req.body.temp   || 'Cold';
    const status  = req.body.status || 'Contacted';
    const now = new Date().toISOString();

    // Contact person, designation, industry, tags and consent move to their
    // own lead fields (they used to be written into the notes).
    await db.exec2(
      `INSERT INTO leads
       (name, email, phone, source, temp, status, product, notes, created_by, created_at, updated_at,
        linkedin_url, x_url, facebook_url, contact_person, designation, industry,
        tags, email_opt_out, consent_source, consent_date, country)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${COUNTRY_SQL})`,
      [
        row.name,
        row.email || '',
        row.phone || '',
        'Database Conversion',
        temp,
        status,
        product,
        row.notes || '',
        req.session.userId,
        now,
        now,
        row.linkedin_url || '',
        row.x_url || '',
        row.facebook_url || '',
        row.contact_person || '',
        row.designation || '',
        row.industry || '',
        row.tags || [],
        !!row.email_opt_out,
        row.consent_source || '',
        row.consent_date || null,
        ...countryValues(row.country, row.phone)
      ]
    );

    const leadId = db.insertId();

    await db.exec2(
      'INSERT OR IGNORE INTO lead_owners (lead_id, user_id) VALUES (?, ?)',
      [leadId, req.session.userId]
    );

    // Keep the pool record (hidden) and remember which lead it became.
    await db.exec2('UPDATE db_records SET converted_lead_id = ? WHERE id = ?', [leadId, id]);
    await db.exec2('DELETE FROM db_records WHERE id = ?', [id]);

    res.json({ ok: true, leadId });
  } catch (err) {
    console.error('POST /dbrecords/:id/convert error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

module.exports = router;
