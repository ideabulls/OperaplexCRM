const express = require('express');
const { getDb } = require('../db/init');
const authModule = require('./auth');

const router = express.Router();
const requireAuth = authModule.requireAuth;

function isAdminSession(req) {
  const roles = req.session.roles || [];
  return roles.includes('Superadmin') || roles.includes('Admin');
}

function fetchOwners(db, leadId) {
  return db.all2(
    `SELECT u.id, u.full_name, u.initials
     FROM lead_owners lo
     JOIN users u ON u.id = lo.user_id
     WHERE lo.lead_id = ?`,
    [leadId]
  );
}

function fetchActions(db, leadId) {
  return db.all2(
    `SELECT
        a.id,
        a.lead_id,
        a.action_type,
        a.description,
        a.next_action,
        a.done_by,
        a.action_date,
        a.created_at,
        u.full_name AS done_by_name
     FROM lead_actions a
     LEFT JOIN users u ON u.id = a.done_by
     WHERE a.lead_id = ?
     ORDER BY a.action_date ASC, a.id ASC`,
    [leadId]
  );
}

function fetchResponses(db, leadId) {
  return db.all2(
    `SELECT
        id,
        lead_id,
        summary,
        counter_action,
        response_date,
        created_at
     FROM lead_responses
     WHERE lead_id = ?
     ORDER BY response_date ASC, id ASC`,
    [leadId]
  );
}

function fetchDeals(db, leadId) {
  return db.all2(
    `SELECT *
     FROM deals
     WHERE lead_id = ?
     ORDER BY deal_date DESC, id DESC`,
    [leadId]
  );
}

function hydrateLead(db, lead) {
  const deals = fetchDeals(db, lead.id);
  return {
    ...lead,
    owners: fetchOwners(db, lead.id),
    actions: fetchActions(db, lead.id),
    responses: fetchResponses(db, lead.id),
    deals,
    matured: deals.length > 0
  };
}

function userCanAccessLead(req, db, leadId) {
  if (isAdminSession(req)) return true;
  const owner = db.get2(
    'SELECT 1 as ok FROM lead_owners WHERE lead_id = ? AND user_id = ?',
    [leadId, req.session.userId]
  );
  return !!owner;
}

// GET /api/leads
router.get('/', requireAuth, async (req, res) => {
  try {
    const db = await getDb();

    let leads;
    if (isAdminSession(req)) {
      leads = db.all2(`SELECT * FROM leads ORDER BY created_at DESC, id DESC`);
    } else {
      leads = db.all2(
        `SELECT l.*
         FROM leads l
         JOIN lead_owners lo ON lo.lead_id = l.id
         WHERE lo.user_id = ?
         ORDER BY l.created_at DESC, l.id DESC`,
        [req.session.userId]
      );
    }

    res.json(leads.map(l => hydrateLead(db, l)));
  } catch (err) {
    console.error('GET /leads error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /api/leads/:id
router.get('/:id', requireAuth, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const db = await getDb();

    const lead = db.get2('SELECT * FROM leads WHERE id = ?', [id]);
    if (!lead) {
      return res.status(404).json({ error: 'Lead not found' });
    }

    if (!userCanAccessLead(req, db, id)) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    res.json(hydrateLead(db, lead));
  } catch (err) {
    console.error('GET /leads/:id error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/leads
router.post('/', requireAuth, async (req, res) => {
  try {
    const {
      name,
      email = '',
      phone = '',
      source = 'Other',
      temp = 'Cold',
      status = 'Contacted',
      product = '',
      notes = '',
      ownerIds = []
    } = req.body;

    if (!name || !name.trim()) {
      return res.status(400).json({ error: 'Name is required' });
    }

    const db = await getDb();
    const now = new Date().toISOString();

    db.exec2(
      `INSERT INTO leads
       (name, email, phone, source, temp, status, product, notes, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        name.trim(),
        email.trim(),
        phone.trim(),
        source,
        temp,
        status,
        (product || '').trim(),
        notes.trim(),
        req.session.userId,
        now,
        now
      ]
    );

    const leadId = db.insertId();

    let finalOwnerIds = [req.session.userId];
    if (isAdminSession(req) && Array.isArray(ownerIds) && ownerIds.length) {
      finalOwnerIds = ownerIds;
    }

    for (const userId of finalOwnerIds) {
      db.exec2(
        'INSERT OR IGNORE INTO lead_owners (lead_id, user_id) VALUES (?, ?)',
        [leadId, userId]
      );
    }

    res.json({ ok: true, id: leadId });
  } catch (err) {
    console.error('POST /leads error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// PUT /api/leads/:id
router.put('/:id', requireAuth, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const db = await getDb();

    const existing = db.get2('SELECT * FROM leads WHERE id = ?', [id]);
    if (!existing) {
      return res.status(404).json({ error: 'Lead not found' });
    }

    if (!userCanAccessLead(req, db, id)) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    const body = req.body;
    const next = {
      name: body.name ?? existing.name,
      email: body.email ?? existing.email,
      phone: body.phone ?? existing.phone,
      source: body.source ?? existing.source,
      temp: body.temp ?? existing.temp,
      status: body.status ?? existing.status,
      product: body.product ?? existing.product,
      notes: body.notes ?? existing.notes
    };

    db.exec2(
      `UPDATE leads
       SET name = ?, email = ?, phone = ?, source = ?, temp = ?, status = ?, product = ?, notes = ?, updated_at = ?
       WHERE id = ?`,
      [
        next.name,
        next.email,
        next.phone,
        next.source,
        next.temp,
        next.status,
        next.product,
        next.notes,
        new Date().toISOString(),
        id
      ]
    );

    // Only Admin/Superadmin can reassign owners
    if (isAdminSession(req) && Array.isArray(body.ownerIds)) {
      db.exec2('DELETE FROM lead_owners WHERE lead_id = ?', [id]);
      for (const userId of body.ownerIds) {
        db.exec2(
          'INSERT OR IGNORE INTO lead_owners (lead_id, user_id) VALUES (?, ?)',
          [id, userId]
        );
      }
    }

    res.json({ ok: true });
  } catch (err) {
    console.error('PUT /leads/:id error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// DELETE /api/leads/:id
router.delete('/:id', requireAuth, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const db = await getDb();

    const existing = db.get2('SELECT id FROM leads WHERE id = ?', [id]);
    if (!existing) {
      return res.status(404).json({ error: 'Lead not found' });
    }

    if (!isAdminSession(req)) {
      return res.status(403).json({ error: 'Only Admin/Superadmin can delete leads' });
    }

    db.exec2('DELETE FROM lead_owners WHERE lead_id = ?', [id]);
    db.exec2('DELETE FROM lead_actions WHERE lead_id = ?', [id]);
    db.exec2('DELETE FROM lead_responses WHERE lead_id = ?', [id]);
    db.exec2('DELETE FROM leads WHERE id = ?', [id]);

    res.json({ ok: true });
  } catch (err) {
    console.error('DELETE /leads/:id error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/leads/:id/owners/:userId
router.post('/:id/owners/:userId', requireAuth, async (req, res) => {
  try {
    if (!isAdminSession(req)) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    const id = Number(req.params.id);
    const userId = Number(req.params.userId);
    const db = await getDb();

    db.exec2(
      'INSERT OR IGNORE INTO lead_owners (lead_id, user_id) VALUES (?, ?)',
      [id, userId]
    );

    res.json({ ok: true });
  } catch (err) {
    console.error('POST /leads/:id/owners/:userId error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// DELETE /api/leads/:id/owners/:userId
router.delete('/:id/owners/:userId', requireAuth, async (req, res) => {
  try {
    if (!isAdminSession(req)) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    const id = Number(req.params.id);
    const userId = Number(req.params.userId);
    const db = await getDb();

    db.exec2(
      'DELETE FROM lead_owners WHERE lead_id = ? AND user_id = ?',
      [id, userId]
    );

    res.json({ ok: true });
  } catch (err) {
    console.error('DELETE /leads/:id/owners/:userId error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/leads/:id/actions
router.post('/:id/actions', requireAuth, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!userCanAccessLead(req, db = await getDb(), id)) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    const db2 = await getDb();
    const {
      actionType = 'Other',
      description,
      nextAction = '',
      actionDate
    } = req.body;

    if (!description || !description.trim()) {
      return res.status(400).json({ error: 'Description is required' });
    }

    const when = actionDate || new Date().toISOString();

    db2.exec2(
      `INSERT INTO lead_actions
       (lead_id, action_type, description, next_action, done_by, action_date, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [id, actionType, description.trim(), nextAction.trim(), req.session.userId, when, when]
    );

    db2.exec2(
      'UPDATE leads SET updated_at = ? WHERE id = ?',
      [new Date().toISOString(), id]
    );

    res.json({ ok: true, id: db2.insertId() });
  } catch (err) {
    console.error('POST /leads/:id/actions error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/leads/:id/responses
router.post('/:id/responses', requireAuth, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const db = await getDb();

    if (!userCanAccessLead(req, db, id)) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    const {
      summary,
      counterAction = '',
      responseDate
    } = req.body;

    if (!summary || !summary.trim()) {
      return res.status(400).json({ error: 'Summary is required' });
    }

    const when = responseDate || new Date().toISOString();

    db.exec2(
      `INSERT INTO lead_responses
       (lead_id, summary, counter_action, response_date, created_at)
       VALUES (?, ?, ?, ?, ?)`,
      [id, summary.trim(), counterAction.trim(), when, when]
    );

    db.exec2(
      'UPDATE leads SET updated_at = ? WHERE id = ?',
      [new Date().toISOString(), id]
    );

    res.json({ ok: true, id: db.insertId() });
  } catch (err) {
    console.error('POST /leads/:id/responses error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

module.exports = router;