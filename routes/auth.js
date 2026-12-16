const express = require('express');
const bcrypt = require('bcryptjs');
const { getDb } = require('../db');
const throttle = require('../lib/throttle');

const router = express.Router();

function requireAuth(req, res, next) {
  if (!req.session.userId) {
    return res.status(401).json({ error: 'Not authenticated' });
  }
  next();
}

// Superadmin can always download; anyone else needs the "Data Export" role.
function canExport(roles) {
  return roles.includes('Superadmin') || roles.includes('Data Export');
}

function hasAdminAccess(session) {
  const roles = session.roles || [];
  return roles.includes('Superadmin') || roles.includes('Admin');
}

// POST /api/auth/login
router.post('/login', async (req, res) => {
  try {
    const { username, password } = req.body;

    if (!username || !password) {
      return res.status(400).json({ error: 'Username and password required' });
    }

    const db = await getDb();

    const user = await db.get2(
      'SELECT * FROM users WHERE username = ? AND is_active = true',
      [username]
    );

    // B3: throttled; unknown usernames are answered exactly like wrong passwords.
    const check = await throttle.checkPassword('app', username, password, user, req);
    if (check.locked) {
      return res.status(429).json({ error: throttle.lockMessage(check.locked), lockedMinutes: check.locked });
    }
    if (!check.ok) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const roles = (await db.all2(
      `SELECT r.name
       FROM roles r
       JOIN user_roles ur ON ur.role_id = r.id
       WHERE ur.user_id = ?`,
      [user.id]
    )).map(r => r.name);

    // New session id after sign-in (session fixation).
    await new Promise((resolve, reject) => req.session.regenerate((e) => (e ? reject(e) : resolve())));
    req.session.userId = user.id;
    req.session.roles = roles;

    res.json({
      id: user.id,
      username: user.username,
      fullName: user.full_name,
      email: user.email,
      initials: user.initials,
      roles,
      isSuperadmin: roles.includes('Superadmin'),
      isAdmin: roles.includes('Admin') || roles.includes('Superadmin'),
      canExport: canExport(roles)
    });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/auth/logout
router.post('/logout', (req, res) => {
  req.session.destroy(() => res.json({ ok: true }));
});

// GET /api/auth/me
router.get('/me', requireAuth, async (req, res) => {
  try {
    const db = await getDb();

    const user = await db.get2(
      'SELECT * FROM users WHERE id = ?',
      [req.session.userId]
    );

    if (!user) {
      return res.status(401).json({ error: 'Not authenticated' });
    }

    const roles = (await db.all2(
      `SELECT r.name
       FROM roles r
       JOIN user_roles ur ON ur.role_id = r.id
       WHERE ur.user_id = ?`,
      [user.id]
    )).map(r => r.name);

    res.json({
      id: user.id,
      username: user.username,
      fullName: user.full_name,
      email: user.email,
      initials: user.initials,
      roles,
      isSuperadmin: roles.includes('Superadmin'),
      isAdmin: roles.includes('Admin') || roles.includes('Superadmin'),
      canExport: canExport(roles)
    });
  } catch (err) {
    console.error('/auth/me error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/auth/change-password  { currentPassword, newPassword }
// Any signed-in user can change their own password.
router.post('/change-password', requireAuth, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body || {};
    if (!currentPassword || !newPassword) {
      return res.status(400).json({ error: 'Current and new password are required' });
    }
    if (String(newPassword).length < 8) {
      return res.status(400).json({ error: 'New password must be at least 8 characters' });
    }
    const db = await getDb();
    const user = await db.get2('SELECT id, username, password FROM users WHERE id = ?', [req.session.userId]);
    const check = await throttle.checkPassword('change_password', user ? user.username : '', currentPassword, user, req);
    if (check.locked) {
      return res.status(429).json({ error: throttle.lockMessage(check.locked), lockedMinutes: check.locked });
    }
    if (!check.ok) {
      return res.status(400).json({ error: 'Current password is wrong' });
    }
    await db.exec2('UPDATE users SET password = ? WHERE id = ?', [bcrypt.hashSync(String(newPassword), 10), user.id]);
    res.json({ ok: true });
  } catch (err) {
    console.error('Change password error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

module.exports = router;
module.exports.requireAuth = requireAuth;
module.exports.hasAdminAccess = hasAdminAccess;
module.exports.canExport = canExport;