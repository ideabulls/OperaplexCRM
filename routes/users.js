const express = require('express');
const bcrypt = require('bcryptjs');
const { getDb } = require('../db');
const authModule = require('./auth');
const throttle = require('../lib/throttle');

const router = express.Router();
const requireAuth = authModule.requireAuth;

function isAdminSession(req) {
  const roles = req.session.roles || [];
  return roles.includes('Superadmin') || roles.includes('Admin');
}

function makeInitials(fullName) {
  return String(fullName || '')
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map(p => p[0]?.toUpperCase() || '')
    .join('');
}

async function mapUser(db, u) {
  return {
    id: u.id,
    username: u.username,
    fullName: u.full_name,
    email: u.email,
    initials: u.initials,
    isActive: !!u.is_active,
    createdAt: u.created_at,
    roles: await db.all2(
      `SELECT r.id, r.name
       FROM roles r
       JOIN user_roles ur ON ur.role_id = r.id
       WHERE ur.user_id = ?`,
      [u.id]
    )
  };
}

// GET /api/users
router.get('/', requireAuth, async (req, res) => {
  try {
    const db = await getDb();

    if (isAdminSession(req)) {
      const users = await Promise.all((await db.all2(`
        SELECT id, username, full_name, email, initials, is_active, created_at
        FROM users
        ORDER BY created_at DESC, id DESC
      `)).map(u => mapUser(db, u)));
      // B3: the Superadmin sees who is locked out of sign-in.
      if ((req.session.roles || []).includes('Superadmin')) {
        for (const u of users) u.loginLockedMinutes = await throttle.userLockedMinutes(u.username);
      }

      return res.json(users);
    }

    const me = await db.get2(
      `SELECT id, username, full_name, email, initials, is_active, created_at
       FROM users
       WHERE id = ?`,
      [req.session.userId]
    );

    return res.json(me ? [await mapUser(db, me)] : []);
  } catch (err) {
    console.error('GET /users error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /api/users/roles/all
router.get('/roles/all', requireAuth, async (req, res) => {
  try {
    if (!isAdminSession(req)) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    const db = await getDb();
    const roles = await db.all2(`
      SELECT id, name, description
      FROM roles
      ORDER BY id ASC
    `);

    res.json(roles);
  } catch (err) {
    console.error('GET /users/roles/all error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/users
router.post('/', requireAuth, async (req, res) => {
  try {
    if (!isAdminSession(req)) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    const {
      username,
      fullName,
      email,
      password,
      initials,
      isActive = true,
      roleIds = []
    } = req.body;

    if (!username || !fullName || !email || !password) {
      return res.status(400).json({ error: 'username, fullName, email and password are required' });
    }

    if (!Array.isArray(roleIds) || !roleIds.length) {
      return res.status(400).json({ error: 'At least one role is required' });
    }

    const db = await getDb();

    const existing = await db.get2(
      'SELECT id FROM users WHERE username = ? OR email = ?',
      [username, email]
    );
    if (existing) {
      return res.status(400).json({ error: 'Username or email already exists' });
    }

    const finalInitials = initials?.trim() || makeInitials(fullName);
    const hash = bcrypt.hashSync(password, 10);

    await db.exec2(
      `INSERT INTO users (username, full_name, email, password, initials, is_active)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [username, fullName, email, hash, finalInitials, isActive ? 1 : 0]
    );

    const userId = db.insertId();

    for (const roleId of roleIds) {
      await db.exec2(
        'INSERT OR IGNORE INTO user_roles (user_id, role_id) VALUES (?, ?)',
        [userId, roleId]
      );
    }

    res.json({ ok: true, id: userId });
  } catch (err) {
    console.error('POST /users error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// PUT /api/users/:id
router.put('/:id', requireAuth, async (req, res) => {
  try {
    const targetId = Number(req.params.id);
    const admin = isAdminSession(req);
    const selfEdit = targetId === req.session.userId;

    if (!admin && !selfEdit) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    const db = await getDb();
    const existing = await db.get2('SELECT * FROM users WHERE id = ?', [targetId]);
    if (!existing) {
      return res.status(404).json({ error: 'User not found' });
    }

    const {
      fullName = existing.full_name,
      email = existing.email,
      initials = existing.initials,
      isActive = !!existing.is_active,
      password,
      roleIds
    } = req.body;

    const dup = await db.get2(
      'SELECT id FROM users WHERE email = ? AND id != ?',
      [email, targetId]
    );
    if (dup) {
      return res.status(400).json({ error: 'Email already exists' });
    }

    const finalInitials = initials?.trim() || makeInitials(fullName);

    if (password && String(password).trim()) {
      const hash = bcrypt.hashSync(password, 10);
      await db.exec2(
        `UPDATE users
         SET full_name = ?, email = ?, initials = ?, is_active = ?, password = ?
         WHERE id = ?`,
        [fullName, email, finalInitials, admin ? (isActive ? 1 : 0) : existing.is_active, hash, targetId]
      );
    } else {
      await db.exec2(
        `UPDATE users
         SET full_name = ?, email = ?, initials = ?, is_active = ?
         WHERE id = ?`,
        [fullName, email, finalInitials, admin ? (isActive ? 1 : 0) : existing.is_active, targetId]
      );
    }

    if (admin && Array.isArray(roleIds)) {
      await db.exec2('DELETE FROM user_roles WHERE user_id = ?', [targetId]);
      for (const roleId of roleIds) {
        await db.exec2(
          'INSERT OR IGNORE INTO user_roles (user_id, role_id) VALUES (?, ?)',
          [targetId, roleId]
        );
      }
    }

    res.json({ ok: true });
  } catch (err) {
    console.error('PUT /users/:id error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/users/:id/reset-password
router.post('/:id/reset-password', requireAuth, async (req, res) => {
  try {
    if (!isAdminSession(req)) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    const targetId = Number(req.params.id);
    const { password } = req.body;

    if (!password || String(password).trim().length < 4) {
      return res.status(400).json({ error: 'A valid new password is required' });
    }

    const db = await getDb();
    const user = await db.get2('SELECT id FROM users WHERE id = ?', [targetId]);

    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    const hash = bcrypt.hashSync(password, 10);

    await db.exec2(
      'UPDATE users SET password = ? WHERE id = ?',
      [hash, targetId]
    );

    res.json({ ok: true });
  } catch (err) {
    console.error('POST /users/:id/reset-password error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// DELETE /api/users/:id
router.delete('/:id', requireAuth, async (req, res) => {
  try {
    if (!isAdminSession(req)) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    const userId = Number(req.params.id);
    const db = await getDb();

    const existing = await db.get2('SELECT id FROM users WHERE id = ?', [userId]);
    if (!existing) {
      return res.status(404).json({ error: 'User not found' });
    }

    await db.exec2('DELETE FROM user_roles WHERE user_id = ?', [userId]);
    await db.exec2('DELETE FROM lead_owners WHERE user_id = ?', [userId]);
    await db.exec2('UPDATE leads SET created_by = NULL WHERE created_by = ?', [userId]);
    await db.exec2('UPDATE db_records SET added_by = NULL WHERE added_by = ?', [userId]);
    await db.exec2('UPDATE lead_actions SET done_by = NULL WHERE done_by = ?', [userId]);
    await db.exec2('DELETE FROM users WHERE id = ?', [userId]);

    res.json({ ok: true });
  } catch (err) {
    console.error('DELETE /users/:id error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/users/:id/unlock-login — Superadmin: clear a sign-in lock (B3)
router.post('/:id/unlock-login', requireAuth, async (req, res) => {
  if (!(req.session.roles || []).includes('Superadmin')) return res.status(403).json({ error: 'Only the Superadmin can unlock sign-in' });
  try {
    const db = await getDb();
    const u = await db.get2('SELECT username FROM users WHERE id = ?', [Number(req.params.id)]);
    if (!u) return res.status(404).json({ error: 'User not found' });
    await throttle.unlock(u.username);
    res.json({ ok: true });
  } catch (err) {
    console.error('Unlock login error:', err.code || err.message);
    res.status(500).json({ error: 'Internal server error' });
  }
});

module.exports = router;