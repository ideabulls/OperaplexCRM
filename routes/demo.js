// POST /api/demo/:type/:id  { isDemo: true | false }
//
// Marks a record as demo (sample data from the old CRM) or not demo.
// Superadmin only; roles are read fresh from the database, not the session.
// Tagging a lead also tags its deals and tasks (trigger in migration 0007).
// The change is written to audit_log by the existing audit triggers.

const express = require('express');
const { getDb } = require('../db');
const { requireAuth } = require('./auth');

const router = express.Router();

const TABLES = {
  lead: 'leads_all',
  deal: 'deals_all',
  task: 'todos_all',
  pool: 'db_records_all',
};

async function isSuperadmin(db, userId) {
  const row = await db.get2(
    `SELECT 1 AS ok FROM user_roles ur JOIN roles r ON r.id = ur.role_id
     JOIN users u ON u.id = ur.user_id
     WHERE ur.user_id = ? AND r.name = 'Superadmin' AND u.is_active`,
    [userId]
  );
  return !!row;
}

router.post('/:type/:id', requireAuth, async (req, res) => {
  try {
    const table = TABLES[req.params.type];
    if (!table) return res.status(400).json({ error: 'Type must be lead, deal, task or pool' });
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'Invalid id' });
    const body = req.body || {};
    if (typeof body.isDemo !== 'boolean') return res.status(400).json({ error: 'isDemo must be true or false' });

    const db = await getDb();
    if (!(await isSuperadmin(db, req.session.userId))) {
      return res.status(403).json({ error: 'Only Superadmin can change demo tags' });
    }
    const row = await db.get2(
      `UPDATE ${table} SET is_demo = ? WHERE id = ? AND deleted_at IS NULL RETURNING id, is_demo`,
      [body.isDemo, id]
    );
    if (!row) return res.status(404).json({ error: 'Not found' });
    res.json({ type: req.params.type, id: row.id, isDemo: !!row.is_demo });
  } catch (err) {
    console.error('POST /demo error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

module.exports = router;
