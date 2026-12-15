// POST /api/export  { panel: 'database' | 'leads' | 'deals', ids?: [1, 2, ...] }
//
// Returns a CSV file (UTF-8 with BOM, so Excel keeps accents) of the rows the
// person picked, or of everything they can see when no ids are sent. Only
// Superadmin and people with the "Data Export" role may download. Every
// download is written to the exports table.

const express = require('express');
const { getDb } = require('../db');
const { requireAuth, canExport } = require('./auth');

const router = express.Router();

function isAdmin(roles) {
  return roles.includes('Superadmin') || roles.includes('Admin');
}

function day(v) {
  return v ? String(v).slice(0, 10) : '';
}

// Quote every cell, and stop spreadsheet formulas: a cell that starts with
// = + - @ (or a tab/return) gets a leading apostrophe so Excel shows it as text.
function cell(v) {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return '"' + s.replace(/"/g, '""') + '"';
}

function toCsv(headers, rows) {
  return '﻿' + [headers, ...rows].map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}

async function ownersByLead(db, leadIds) {
  if (!leadIds.length) return {};
  const rows = await db.all2(
    `SELECT lo.lead_id, u.full_name FROM lead_owners lo JOIN users u ON u.id = lo.user_id
     WHERE lo.lead_id = ANY(?::bigint[]) ORDER BY u.full_name`,
    [leadIds]
  );
  const map = {};
  for (const r of rows) (map[r.lead_id] = map[r.lead_id] || []).push(r.full_name);
  return map;
}

const PANELS = {
  async database(db, ids) {
    const rows = await db.all2(
      `SELECT d.*, u.full_name AS added_by_name FROM db_records d LEFT JOIN users u ON u.id = d.added_by
       ${ids ? 'WHERE d.id = ANY(?::bigint[])' : ''} ORDER BY d.created_at DESC, d.id DESC`,
      ids ? [ids] : []
    );
    return {
      name: 'database-pool',
      headers: ['ID', 'Name / Company', 'Contact Person', 'Designation', 'Email', 'Phone', 'Country', 'Industry',
        'LinkedIn', 'X', 'Facebook', 'Tags', 'Email Opt-out', 'Consent Source', 'Consent Date',
        'Notes', 'Added By', 'Date Added'],
      rows: rows.map((r) => [r.id, r.name, r.contact_person, r.designation, r.email, r.phone, r.country, r.industry,
        r.linkedin_url, r.x_url, r.facebook_url, (r.tags || []).join('; '), r.email_opt_out ? 'Yes' : 'No',
        r.consent_source, r.consent_date || '', r.notes, r.added_by_name, day(r.created_at)]),
    };
  },

  async leads(db, ids, req, roles) {
    const where = [];
    const params = [];
    if (ids) { where.push('l.id = ANY(?::bigint[])'); params.push(ids); }
    // Same rule as the Leads page: non-admins only see leads they own.
    if (!isAdmin(roles)) {
      where.push('EXISTS (SELECT 1 FROM lead_owners lo WHERE lo.lead_id = l.id AND lo.user_id = ?)');
      params.push(req.session.userId);
    }
    const rows = await db.all2(
      `SELECT l.*,
         (SELECT count(*) FROM lead_actions a WHERE a.lead_id = l.id) AS action_count,
         (SELECT max(a.action_date) FROM lead_actions a WHERE a.lead_id = l.id) AS last_action
       FROM leads l ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
       ORDER BY l.created_at DESC, l.id DESC`,
      params
    );
    const owners = await ownersByLead(db, rows.map((r) => r.id));
    return {
      name: 'leads',
      headers: ['ID', 'Name', 'Contact Person', 'Designation', 'Industry', 'Email', 'Phone', 'Country', 'Source',
        'Temperature', 'Status', 'Product / Services', 'LinkedIn', 'X', 'Facebook', 'Tags', 'Email Opt-out',
        'Consent Source', 'Consent Date', 'Owners', 'Actions', 'Last Action', 'Notes', 'Created', 'Updated'],
      rows: rows.map((r) => [r.id, r.name, r.contact_person, r.designation, r.industry, r.email, r.phone,
        r.country, r.source, r.temp, r.status, r.product, r.linkedin_url, r.x_url, r.facebook_url,
        (r.tags || []).join('; '), r.email_opt_out ? 'Yes' : 'No', r.consent_source, r.consent_date || '',
        (owners[r.id] || []).join('; '), r.action_count, day(r.last_action), r.notes,
        day(r.created_at), day(r.updated_at)]),
    };
  },

  async deals(db, ids) {
    const rows = await db.all2(
      `SELECT d.*, l.name AS lead_name FROM deals d LEFT JOIN leads l ON l.id = d.lead_id
       ${ids ? 'WHERE d.id = ANY(?::bigint[])' : ''} ORDER BY d.deal_date DESC, d.id DESC`,
      ids ? [ids] : []
    );
    const owners = await ownersByLead(db, [...new Set(rows.map((r) => r.lead_id))]);
    return {
      name: 'deals',
      headers: ['ID', 'Lead', 'Title', 'Product / Services', 'Value', 'Currency', 'Stage',
        'Payment Status', 'Amount Paid', 'Contributors', 'Deal Date', 'Created'],
      rows: rows.map((r) => [r.id, r.lead_name || '(deleted lead)', r.title, r.product, r.value, r.currency,
        r.stage, r.payment_status, r.amount_paid, (owners[r.lead_id] || []).join('; '),
        day(r.deal_date), day(r.created_at)]),
    };
  },
};

router.post('/', requireAuth, async (req, res) => {
  try {
    const db = await getDb();
    // Roles are read fresh, so a role given or taken away counts at once.
    const roles = (await db.all2(
      'SELECT r.name FROM roles r JOIN user_roles ur ON ur.role_id = r.id WHERE ur.user_id = ?',
      [req.session.userId]
    )).map((r) => r.name);
    if (!canExport(roles)) {
      return res.status(403).json({ error: 'You need the Data Export role to download data' });
    }

    const panel = String((req.body || {}).panel || '');
    if (!PANELS[panel]) return res.status(400).json({ error: 'Unknown panel' });

    let ids = null;
    if (Array.isArray(req.body.ids)) {
      ids = req.body.ids.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0).slice(0, 100000);
      if (!ids.length) return res.status(400).json({ error: 'Nothing selected' });
    }

    const out = await PANELS[panel](db, ids, req, roles);
    await db.exec2('INSERT INTO exports (user_id, panel, row_count) VALUES (?, ?, ?)',
      [req.session.userId, panel, out.rows.length]);

    const file = `operaplex-${out.name}-${new Date().toISOString().slice(0, 10)}.csv`;
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="${file}"`);
    res.set('Cache-Control', 'no-store');
    res.send(toCsv(out.headers, out.rows));
  } catch (err) {
    console.error('POST /export error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

module.exports = router;
