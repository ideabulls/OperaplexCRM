const express = require('express');
const { getDb } = require('../db');
const authRouter = require('./auth');
const { socialValues } = require('../lib/social');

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
  d.added_by,
  d.created_at,
  u.full_name AS added_by_name
`;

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
    res.json(rows);
  } catch (err) {
    console.error('GET /dbrecords error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/dbrecords  — create a single record
router.post('/', requireAuth, async (req, res) => {
  try {
    const {
      name,
      email = '',
      phone = '',
      industry = '',
      contactPerson = '',
      designation = '',
      notes = ''
    } = req.body;

    if (!name || !name.trim()) {
      return res.status(400).json({ error: 'Name is required' });
    }

    const db = await getDb();
    await db.exec2(
      `INSERT INTO db_records (name, email, phone, industry, contact_person, designation, notes, added_by, linkedin_url, x_url, facebook_url)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        name.trim(),
        email.trim(),
        phone.trim(),
        industry.trim(),
        contactPerson.trim(),
        designation.trim(),
        notes.trim(),
        req.session.userId,
        ...socialValues(req.body)
      ]
    );

    res.json({ ok: true, id: db.insertId() });
  } catch (err) {
    console.error('POST /dbrecords error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/dbrecords/bulk  — CSV import: { records: [ {...}, ... ] }
router.post('/bulk', requireAuth, async (req, res) => {
  try {
    const records = Array.isArray(req.body.records) ? req.body.records : [];
    if (!records.length) {
      return res.status(400).json({ error: 'No records supplied' });
    }

    const db = await getDb();
    let inserted = 0;
    let skipped = 0;

    for (const r of records) {
      const name = (r.name || '').toString().trim();
      if (!name) { skipped++; continue; }
      await db.exec2(
        `INSERT INTO db_records (name, email, phone, industry, contact_person, designation, notes, added_by, linkedin_url, x_url, facebook_url)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          name,
          (r.email || '').toString().trim(),
          (r.phone || '').toString().trim(),
          (r.industry || '').toString().trim(),
          (r.contactPerson || '').toString().trim(),
          (r.designation || '').toString().trim(),
          (r.notes || '').toString().trim(),
          req.session.userId,
          ...socialValues(r)
        ]
      );
      inserted++;
    }

    res.json({ ok: true, inserted, skipped });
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
    const next = {
      name:           (b.name          ?? existing.name),
      email:          (b.email         ?? existing.email),
      phone:          (b.phone         ?? existing.phone),
      industry:       (b.industry      ?? existing.industry),
      contact_person: (b.contactPerson ?? existing.contact_person),
      designation:    (b.designation   ?? existing.designation),
      notes:          (b.notes         ?? existing.notes)
    };

    if (!next.name || !next.name.toString().trim()) {
      return res.status(400).json({ error: 'Name is required' });
    }

    await db.exec2(
      `UPDATE db_records
       SET name = ?, email = ?, phone = ?, industry = ?, contact_person = ?, designation = ?, notes = ?,
           linkedin_url = ?, x_url = ?, facebook_url = ?
       WHERE id = ?`,
      [
        next.name.toString().trim(),
        next.email.toString().trim(),
        next.phone.toString().trim(),
        next.industry.toString().trim(),
        next.contact_person.toString().trim(),
        next.designation.toString().trim(),
        next.notes.toString().trim(),
        ...socialValues(b, existing),
        id
      ]
    );

    res.json({ ok: true });
  } catch (err) {
    console.error('PUT /dbrecords/:id error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// DELETE /api/dbrecords/:id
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

    const product = (req.body.product || '').toString().trim();
    const temp    = req.body.temp   || 'Cold';
    const status  = req.body.status || 'Contacted';

    // Preserve contact + industry info inside the lead notes
    const notes = [
      row.notes ? `Notes: ${row.notes}` : '',
      row.industry ? `Industry: ${row.industry}` : '',
      row.contact_person ? `Contact: ${row.contact_person}` : '',
      row.designation ? `Designation: ${row.designation}` : ''
    ].filter(Boolean).join(' | ');

    const now = new Date().toISOString();

    await db.exec2(
      `INSERT INTO leads
       (name, email, phone, source, temp, status, product, notes, created_by, created_at, updated_at, linkedin_url, x_url, facebook_url)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        row.name,
        row.email || '',
        row.phone || '',
        'Database Conversion',
        temp,
        status,
        product,
        notes,
        req.session.userId,
        now,
        now,
        row.linkedin_url || '',
        row.x_url || '',
        row.facebook_url || ''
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
