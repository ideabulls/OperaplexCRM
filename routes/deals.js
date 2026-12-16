const express = require('express');
const { getDb } = require('../db');
const authModule = require('./auth');

const router = express.Router();
const requireAuth = authModule.requireAuth;

const STAGES = ['Quoted', 'Negotiated', 'Invoiced', 'Invoice Paid', 'Lost'];
const PAY    = ['Unpaid', 'Partially Paid', 'Fully Paid'];

function isInvoiced(stage) { return stage === 'Invoiced' || stage === 'Invoice Paid'; }

async function logEvent(db, dealId, type, detail, userId) {
  await db.exec2(
    `INSERT INTO deal_events (deal_id, event_type, detail, done_by, created_at) VALUES (?,?,?,?,?)`,
    [dealId, type, detail, userId || null, new Date().toISOString()]
  );
}

async function fetchEvents(db, dealId) {
  return await db.all2(
    `SELECT e.id, e.deal_id, e.event_type, e.detail, e.done_by, e.created_at, u.full_name AS done_by_name
     FROM deal_events e
     LEFT JOIN users u ON u.id = e.done_by
     WHERE e.deal_id = ?
     ORDER BY e.created_at ASC, e.id ASC`,
    [dealId]
  );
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

async function hydrate(db, deal) {
  const lead = await db.get2('SELECT name FROM leads WHERE id = ?', [deal.lead_id]);
  return {
    ...deal,
    lead_name: lead ? lead.name : '(deleted lead)',
    owners: await fetchOwners(db, deal.lead_id),
    isDemo: !!deal.is_demo
  };
}

// Normalise a deal payload. Payment status is DERIVED from the collected amount
// vs the deal value (so "Partially Paid" is reachable just by entering an amount).
function normalise(body, existing = {}) {
  const stage = STAGES.includes(body.stage) ? body.stage : (existing.stage || 'Quoted');
  const value = body.value != null ? Number(body.value) : Number(existing.value || 0);
  const currency = (body.currency || existing.currency || 'USD').toString().trim().toUpperCase();
  const invoiced = isInvoiced(stage);

  let amountPaid = body.amountPaid != null ? Number(body.amountPaid) : Number(existing.amount_paid || 0);
  if (isNaN(amountPaid)) amountPaid = 0;

  if (!invoiced) amountPaid = 0;
  if (amountPaid < 0) amountPaid = 0;
  if (value > 0 && amountPaid > value) amountPaid = value;

  let paymentStatus = 'Unpaid';
  if (invoiced) {
    if (value > 0 && amountPaid >= value) paymentStatus = 'Fully Paid';
    else if (amountPaid > 0)              paymentStatus = 'Partially Paid';
    else                                  paymentStatus = 'Unpaid';
  }

  return { value: isNaN(value) ? 0 : value, currency, stage, paymentStatus, amountPaid };
}

// Expected close date (migration 0011): 'YYYY-MM-DD', or '' / null to clear.
// Returns undefined when the field was not sent, so the old value stays.
function closeDate(body) {
  if (!('expectedCloseDate' in body)) return undefined;
  const v = body.expectedCloseDate;
  if (v == null || v === '') return null;
  const s = String(v).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || isNaN(Date.parse(s + 'T00:00:00Z')) || new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) !== s) return false;
  return s;
}

function money(v, c) {
  return `${c} ${Number(v||0).toLocaleString('en-US',{maximumFractionDigits:2})}`;
}

// GET /api/deals  (optional ?from=YYYY-MM-DD&to=YYYY-MM-DD on deal_date)
router.get('/', requireAuth, async (req, res) => {
  try {
    const db = await getDb();
    let sql = 'SELECT * FROM deals';
    const where = [];
    const params = [];
    if (req.query.from) { where.push('deal_date >= ?'); params.push(req.query.from); }
    if (req.query.to)   { where.push('deal_date <= ?'); params.push(req.query.to + 'T23:59:59'); }
    if (where.length) sql += ' WHERE ' + where.join(' AND ');
    sql += ' ORDER BY deal_date DESC, id DESC';

    const deals = await db.all2(sql, params);
    res.json(await Promise.all(deals.map(x => hydrate(db, x))));
  } catch (err) {
    console.error('GET /deals error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /api/deals/:id  — single deal with its timeline
router.get('/:id', requireAuth, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const db = await getDb();
    const deal = await db.get2('SELECT * FROM deals WHERE id = ?', [id]);
    if (!deal) return res.status(404).json({ error: 'Deal not found' });
    const out = await hydrate(db, deal);
    out.events = await fetchEvents(db, id);
    res.json(out);
  } catch (err) {
    console.error('GET /deals/:id error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/deals
router.post('/', requireAuth, async (req, res) => {
  try {
    const leadId = Number(req.body.leadId);
    if (!leadId) return res.status(400).json({ error: 'A lead is required' });

    const db = await getDb();
    const lead = await db.get2('SELECT * FROM leads WHERE id = ?', [leadId]);
    if (!lead) return res.status(404).json({ error: 'Lead not found' });

    const n = normalise(req.body);
    if (!(n.value > 0)) return res.status(400).json({ error: 'Deal value must be greater than 0' });
    const close = closeDate(req.body);
    if (close === false) return res.status(400).json({ error: 'Expected close date must be a date like 2027-03-31' });

    const product = (req.body.product || lead.product || '').toString().trim();
    const title   = (req.body.title || '').toString().trim();
    const dealDate = req.body.dealDate || new Date().toISOString();
    const now = new Date().toISOString();

    await db.exec2(
      `INSERT INTO deals (lead_id, title, product, value, currency, stage, payment_status, amount_paid, deal_date, expected_close_date, created_by, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [leadId, title, product, n.value, n.currency, n.stage, n.paymentStatus, n.amountPaid, dealDate, close || null, req.session.userId, now, now]
    );

    const newId = db.insertId();
    await logEvent(db, newId, 'Created', `Deal created — ${n.stage} · ${money(n.value, n.currency)}`, req.session.userId);
    if (n.amountPaid > 0) {
      await logEvent(db, newId, 'Payment', `Payment recorded: collected ${money(n.amountPaid, n.currency)} — ${n.paymentStatus}`, req.session.userId);
    }

    res.json({ ok: true, id: newId });
  } catch (err) {
    console.error('POST /deals error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// PUT /api/deals/:id
router.put('/:id', requireAuth, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const db = await getDb();
    const existing = await db.get2('SELECT * FROM deals WHERE id = ?', [id]);
    if (!existing) return res.status(404).json({ error: 'Deal not found' });

    const n = normalise(req.body, existing);
    if (!(n.value > 0)) return res.status(400).json({ error: 'Deal value must be greater than 0' });
    let close = closeDate(req.body);
    if (close === false) return res.status(400).json({ error: 'Expected close date must be a date like 2027-03-31' });
    if (close === undefined) close = existing.expected_close_date || null;

    const product  = (req.body.product  ?? existing.product).toString().trim();
    const title    = (req.body.title    ?? existing.title).toString().trim();
    const dealDate = req.body.dealDate || existing.deal_date;

    await db.exec2(
      `UPDATE deals
       SET title = ?, product = ?, value = ?, currency = ?, stage = ?, payment_status = ?, amount_paid = ?, deal_date = ?, expected_close_date = ?, updated_at = ?
       WHERE id = ?`,
      [title, product, n.value, n.currency, n.stage, n.paymentStatus, n.amountPaid, dealDate, close, new Date().toISOString(), id]
    );

    // Timeline events for meaningful changes
    const uid = req.session.userId;
    if (existing.stage !== n.stage) {
      const extra = n.stage === 'Invoiced' ? ' (invoice raised)' : '';
      await logEvent(db, id, 'Stage', `Stage changed: ${existing.stage} → ${n.stage}${extra}`, uid);
    }
    if (Number(existing.value) !== n.value || (existing.currency || '') !== n.currency) {
      await logEvent(db, id, 'Value', `Value updated: ${money(n.value, n.currency)}`, uid);
    }
    if (Number(existing.amount_paid) !== n.amountPaid || (existing.payment_status || '') !== n.paymentStatus) {
      const pct = n.value > 0 ? Math.round(n.amountPaid / n.value * 100) : 0;
      await logEvent(db, id, 'Payment', `Payment updated: collected ${money(n.amountPaid, n.currency)} — ${n.paymentStatus} (${pct}%)`, uid);
    }
    const before = existing.expected_close_date ? String(existing.expected_close_date).slice(0, 10) : null;
    if (before !== close) {
      await logEvent(db, id, 'Close date', close ? `Expected close date set: ${close}` : 'Expected close date cleared', uid);
    }

    res.json({ ok: true });
  } catch (err) {
    console.error('PUT /deals/:id error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// DELETE /api/deals/:id
router.delete('/:id', requireAuth, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const db = await getDb();
    const existing = await db.get2('SELECT id FROM deals WHERE id = ?', [id]);
    if (!existing) return res.status(404).json({ error: 'Deal not found' });

    // Hides the deal (see migration 0003); its event history stays.
    await db.exec2('DELETE FROM deals WHERE id = ?', [id]);
    res.json({ ok: true });
  } catch (err) {
    console.error('DELETE /deals/:id error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

module.exports = router;
