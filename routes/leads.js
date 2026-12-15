const express = require('express');
const { getDb } = require('../db');
const authModule = require('./auth');
const { socialValues } = require('../lib/social');
const { contactValues, COUNTRY_SQL, countryValues } = require('../lib/contact');

const str = (v) => (v == null ? '' : String(v)).trim();

const router = express.Router();
const requireAuth = authModule.requireAuth;

function isAdminSession(req) {
  const roles = req.session.roles || [];
  return roles.includes('Superadmin') || roles.includes('Admin');
}

async function fetchOwners(db, leadId) {
  return await db.all2(
    `SELECT u.id, u.full_name, u.initials
     FROM lead_owners lo
     JOIN users u ON u.id = lo.user_id
     WHERE lo.lead_id = ?`,
    [leadId]
  );
}

async function fetchActions(db, leadId) {
  return await db.all2(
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

async function fetchResponses(db, leadId) {
  return await db.all2(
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

async function fetchDeals(db, leadId) {
  return await db.all2(
    `SELECT *
     FROM deals
     WHERE lead_id = ?
     ORDER BY deal_date DESC, id DESC`,
    [leadId]
  );
}

async function hydrateLead(db, lead) {
  const deals = await fetchDeals(db, lead.id);
  return {
    ...lead,
    owners: await fetchOwners(db, lead.id),
    actions: await fetchActions(db, lead.id),
    responses: await fetchResponses(db, lead.id),
    deals,
    matured: deals.length > 0,
    isDemo: !!lead.is_demo
  };
}

async function userCanAccessLead(req, db, leadId) {
  if (isAdminSession(req)) return true;
  const owner = await db.get2(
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
      leads = await db.all2(`SELECT * FROM leads ORDER BY created_at DESC, id DESC`);
    } else {
      leads = await db.all2(
        `SELECT l.*
         FROM leads l
         JOIN lead_owners lo ON lo.lead_id = l.id
         WHERE lo.user_id = ?
         ORDER BY l.created_at DESC, l.id DESC`,
        [req.session.userId]
      );
    }

    res.json(await Promise.all(leads.map(l => hydrateLead(db, l))));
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

    const lead = await db.get2('SELECT * FROM leads WHERE id = ?', [id]);
    if (!lead) {
      return res.status(404).json({ error: 'Lead not found' });
    }

    if (!await userCanAccessLead(req, db, id)) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    res.json(await hydrateLead(db, lead));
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

    await db.exec2(
      `INSERT INTO leads
       (name, email, phone, source, temp, status, product, notes, created_by, created_at, updated_at, linkedin_url, x_url, facebook_url,
        contact_person, designation, industry, tags, email_opt_out, consent_source, consent_date, country)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${COUNTRY_SQL})`,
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
        now,
        ...socialValues(req.body),
        str(req.body.contactPerson),
        str(req.body.designation),
        str(req.body.industry),
        ...contactValues(req.body),
        ...countryValues(req.body.country, phone)
      ]
    );

    const leadId = db.insertId();

    let finalOwnerIds = [req.session.userId];
    if (isAdminSession(req) && Array.isArray(ownerIds) && ownerIds.length) {
      finalOwnerIds = ownerIds;
    }

    for (const userId of finalOwnerIds) {
      await db.exec2(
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

    const existing = await db.get2('SELECT * FROM leads WHERE id = ?', [id]);
    if (!existing) {
      return res.status(404).json({ error: 'Lead not found' });
    }

    if (!await userCanAccessLead(req, db, id)) {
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

    await db.exec2(
      `UPDATE leads
       SET name = ?, email = ?, phone = ?, source = ?, temp = ?, status = ?, product = ?, notes = ?, updated_at = ?,
           linkedin_url = ?, x_url = ?, facebook_url = ?,
           contact_person = ?, designation = ?, industry = ?,
           tags = ?, email_opt_out = ?, consent_source = ?, consent_date = ?,
           country = ${COUNTRY_SQL}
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
        ...socialValues(body, existing),
        str(body.contactPerson ?? existing.contact_person),
        str(body.designation ?? existing.designation),
        str(body.industry ?? existing.industry),
        ...contactValues(body, existing),
        ...countryValues(body.country ?? existing.country, next.phone),
        id
      ]
    );

    // Only Admin/Superadmin can reassign owners
    if (isAdminSession(req) && Array.isArray(body.ownerIds)) {
      await db.exec2('DELETE FROM lead_owners WHERE lead_id = ?', [id]);
      for (const userId of body.ownerIds) {
        await db.exec2(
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

    const existing = await db.get2('SELECT id FROM leads WHERE id = ?', [id]);
    if (!existing) {
      return res.status(404).json({ error: 'Lead not found' });
    }

    if (!isAdminSession(req)) {
      return res.status(403).json({ error: 'Only Admin/Superadmin can delete leads' });
    }

    // Hides the lead (see migration 0003). Its owners, actions and responses
    // stay in place, so restoring the lead brings its whole history back.
    await db.exec2('DELETE FROM leads WHERE id = ?', [id]);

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

    await db.exec2(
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

    await db.exec2(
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
    const db = await getDb();
    if (!await userCanAccessLead(req, db, id)) {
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

    await db2.exec2(
      `INSERT INTO lead_actions
       (lead_id, action_type, description, next_action, done_by, action_date, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [id, actionType, description.trim(), nextAction.trim(), req.session.userId, when, when]
    );

    await db2.exec2(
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

    if (!await userCanAccessLead(req, db, id)) {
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

    await db.exec2(
      `INSERT INTO lead_responses
       (lead_id, summary, counter_action, response_date, created_at)
       VALUES (?, ?, ?, ?, ?)`,
      [id, summary.trim(), counterAction.trim(), when, when]
    );

    await db.exec2(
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