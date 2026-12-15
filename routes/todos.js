const express = require('express');
const { getDb } = require('../db');
const authModule = require('./auth');

const router = express.Router();
const requireAuth = authModule.requireAuth;

const PRIORITIES = ['Low', 'Normal', 'High'];

// Admin = Superadmin/Admin, derived from the DB (not trusting the session blob)
async function userIsAdmin(db, userId) {
  const rows = await db.all2(
    `SELECT r.name FROM roles r
     JOIN user_roles ur ON ur.role_id = r.id
     WHERE ur.user_id = ?`,
    [userId]
  );
  return rows.some(r => r.name === 'Superadmin' || r.name === 'Admin');
}

const SELECT = `
  SELECT t.id, t.title, t.lead_id, t.deal_id, t.user_id, t.due_date, t.priority,
         t.done, t.created_by, t.created_at, t.completed_at, t.is_demo,
         u.full_name AS user_name, u.initials AS user_initials,
         l.name AS lead_name,
         d.product AS deal_product, d.currency AS deal_currency, d.value AS deal_value
  FROM todos t
  LEFT JOIN users u ON u.id = t.user_id
  LEFT JOIN leads l ON l.id = t.lead_id
  LEFT JOIN deals d ON d.id = t.deal_id
`;

// GET /api/todos?scope=mine|all|user&userId=&leadId=&dealId=
router.get('/', requireAuth, async (req, res) => {
  try {
    const db = await getDb();
    const me = req.session.userId;
    const admin = await userIsAdmin(db, req.session.userId);
    const scope = req.query.scope || 'mine';

    const where = [];
    const params = [];

    if (admin && scope === 'all') {
      // no user filter — everyone's todos
    } else if (admin && scope === 'user' && req.query.userId) {
      where.push('t.user_id = ?'); params.push(Number(req.query.userId));
    } else {
      // default: only the current user's own todos
      where.push('t.user_id = ?'); params.push(me);
    }

    if (req.query.leadId) { where.push('t.lead_id = ?'); params.push(Number(req.query.leadId)); }
    if (req.query.dealId) { where.push('t.deal_id = ?'); params.push(Number(req.query.dealId)); }

    let sql = SELECT;
    if (where.length) sql += ' WHERE ' + where.join(' AND ');
    sql += ` ORDER BY t.done ASC,
             CASE WHEN t.due_date IS NULL THEN 1 ELSE 0 END ASC,
             t.due_date ASC, t.id DESC`;

    const rows = await db.all2(sql, params);
    res.json(rows.map(t => ({ ...t, isDemo: !!t.is_demo })));
  } catch (err) {
    console.error('GET /todos error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/todos
router.post('/', requireAuth, async (req, res) => {
  try {
    const db = await getDb();
    const me = req.session.userId;
    const admin = await userIsAdmin(db, req.session.userId);

    const title = (req.body.title || '').toString().trim();
    if (!title) return res.status(400).json({ error: 'Title is required' });

    // A todo belongs to its owner; only admins may assign to someone else
    let userId = me;
    if (admin && req.body.userId) userId = Number(req.body.userId);

    const leadId   = req.body.leadId ? Number(req.body.leadId) : null;
    const dealId   = req.body.dealId ? Number(req.body.dealId) : null;
    const dueDate  = (req.body.dueDate || '').toString().trim() || null;
    const priority = PRIORITIES.includes(req.body.priority) ? req.body.priority : 'Normal';

    await db.exec2(
      `INSERT INTO todos (title, lead_id, deal_id, user_id, due_date, priority, done, created_by, created_at)
       VALUES (?,?,?,?,?,?,false,?,?)`,
      [title, leadId, dealId, userId, dueDate, priority, me, new Date().toISOString()]
    );

    res.json({ ok: true, id: db.insertId() });
  } catch (err) {
    console.error('POST /todos error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// PUT /api/todos/:id  (toggle done / edit)
router.put('/:id', requireAuth, async (req, res) => {
  try {
    const db = await getDb();
    const id = Number(req.params.id);
    const me = req.session.userId;
    const admin = await userIsAdmin(db, req.session.userId);

    const t = await db.get2('SELECT * FROM todos WHERE id = ?', [id]);
    if (!t) return res.status(404).json({ error: 'Task not found' });
    if (!admin && t.user_id !== me && t.created_by !== me) {
      return res.status(403).json({ error: 'Not allowed' });
    }

    const b = req.body;
    const title    = (b.title ?? t.title).toString().trim() || t.title;
    const dueDate  = b.dueDate !== undefined ? ((b.dueDate || '').toString().trim() || null) : t.due_date;
    const priority = PRIORITIES.includes(b.priority) ? b.priority : t.priority;
    let done = t.done;
    let completedAt = t.completed_at;
    if (b.done !== undefined) {
      done = b.done ? 1 : 0;
      completedAt = done ? new Date().toISOString() : null;
    }

    await db.exec2(
      `UPDATE todos SET title = ?, due_date = ?, priority = ?, done = ?, completed_at = ? WHERE id = ?`,
      [title, dueDate, priority, done, completedAt, id]
    );

    res.json({ ok: true });
  } catch (err) {
    console.error('PUT /todos/:id error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// DELETE /api/todos/:id
router.delete('/:id', requireAuth, async (req, res) => {
  try {
    const db = await getDb();
    const id = Number(req.params.id);
    const me = req.session.userId;
    const admin = await userIsAdmin(db, req.session.userId);

    const t = await db.get2('SELECT * FROM todos WHERE id = ?', [id]);
    if (!t) return res.status(404).json({ error: 'Task not found' });
    if (!admin && t.user_id !== me && t.created_by !== me) {
      return res.status(403).json({ error: 'Not allowed' });
    }

    await db.exec2('DELETE FROM todos WHERE id = ?', [id]);
    res.json({ ok: true });
  } catch (err) {
    console.error('DELETE /todos/:id error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

module.exports = router;
