// Phase 2B planning data (spec v1.0, PR 5, migration 0011).
//   GET    /api/planning                    win chances, targets, exchange rates (anyone signed in)
//   PUT    /api/planning/stage-probabilities { stage, probabilityPct }       Superadmin only
//   PUT    /api/planning/targets            { month: 'YYYY-MM', metric, value } Superadmin only
//   DELETE /api/planning/targets/:id                                          Superadmin only
//   PUT    /api/planning/fx-rates           { month: 'YYYY-MM', currency, unitsPerUsd } Superadmin only
//   DELETE /api/planning/fx-rates/:id                                         Superadmin only
// Every change is written to audit_log with the actor (triggers from 0011).

const express = require('express');
const { query } = require('../db');
const { requireAuth } = require('./auth');
const pii = require('../lib/ai/pii');

const router = express.Router();
const q = async (sql, params) => (await query(sql, params)).rows;

const STAGES = ['Quoted', 'Negotiated', 'Invoiced', 'Invoice Paid', 'Lost'];
const METRICS = ['revenue_usd', 'new_leads', 'conversions'];
const isSuper = (req) => (req.session.roles || []).includes('Superadmin');
const superOnly = (req, res) => (isSuper(req) ? false : (res.status(403).json({ error: 'Only the Superadmin can change targets, exchange rates and win chances' }), true));

// 'YYYY-MM' -> 'YYYY-MM-01', or null when not a real month.
function monthStart(v) {
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(String(v || '').trim());
  return m ? `${m[1]}-${m[2]}-01` : null;
}
const num = (v) => (v === '' || v == null ? NaN : Number(v));
const fail = (label) => (err, res) => { pii.logError(label, err); res.status(500).json({ error: 'Internal server error' }); };

router.get('/', requireAuth, async (req, res) => {
  try {
    const [stages, targets, rates] = await Promise.all([
      q(`SELECT s.stage, s.probability_pct, s.updated_at, u.full_name FROM stage_probabilities s LEFT JOIN users u ON u.id = s.updated_by`),
      q(`SELECT t.id, to_char(t.month, 'YYYY-MM') AS month, t.metric, t.value, t.updated_at, u.full_name
         FROM monthly_targets t LEFT JOIN users u ON u.id = t.updated_by ORDER BY t.month DESC, t.metric`),
      q(`SELECT r.id, to_char(r.month, 'YYYY-MM') AS month, r.currency, r.units_per_usd, r.updated_at, u.full_name
         FROM fx_rates r LEFT JOIN users u ON u.id = r.updated_by ORDER BY r.month DESC, r.currency`),
    ]);
    stages.sort((a, b) => STAGES.indexOf(a.stage) - STAGES.indexOf(b.stage));
    res.json({
      canEdit: isSuper(req),
      stageProbabilities: stages.map((s) => ({ stage: s.stage, probabilityPct: Number(s.probability_pct), updatedAt: s.updated_at, updatedBy: s.full_name || null })),
      targets: targets.map((t) => ({ id: t.id, month: t.month, metric: t.metric, value: Number(t.value), updatedAt: t.updated_at, updatedBy: t.full_name || null })),
      fxRates: rates.map((r) => ({ id: r.id, month: r.month, currency: r.currency, unitsPerUsd: Number(r.units_per_usd), updatedAt: r.updated_at, updatedBy: r.full_name || null })),
    });
  } catch (err) { fail('GET /planning error:')(err, res); }
});

router.put('/stage-probabilities', requireAuth, async (req, res) => {
  if (superOnly(req, res)) return;
  const stage = String((req.body || {}).stage || '');
  const pct = num((req.body || {}).probabilityPct);
  if (!STAGES.includes(stage)) return res.status(400).json({ error: `Stage must be one of: ${STAGES.join(', ')}` });
  if (!(pct >= 0 && pct <= 100)) return res.status(400).json({ error: 'Win chance must be a number from 0 to 100' });
  try {
    await q(`UPDATE stage_probabilities SET probability_pct = $1, updated_at = now(), updated_by = $2 WHERE stage = $3`, [pct, req.session.userId, stage]);
    res.json({ ok: true });
  } catch (err) { fail('PUT /planning/stage-probabilities error:')(err, res); }
});

router.put('/targets', requireAuth, async (req, res) => {
  if (superOnly(req, res)) return;
  const b = req.body || {};
  const month = monthStart(b.month);
  const value = num(b.value);
  if (!month) return res.status(400).json({ error: 'Month must look like 2027-01' });
  if (!METRICS.includes(b.metric)) return res.status(400).json({ error: `Metric must be one of: ${METRICS.join(', ')}` });
  if (!(value >= 0)) return res.status(400).json({ error: 'Target must be a number of 0 or more' });
  if (b.metric !== 'revenue_usd' && !Number.isInteger(value)) return res.status(400).json({ error: 'Lead and conversion targets must be whole numbers' });
  try {
    const r = (await q(
      `INSERT INTO monthly_targets (month, metric, value, updated_by) VALUES ($1, $2, $3, $4)
       ON CONFLICT (month, metric) DO UPDATE SET value = excluded.value, updated_at = now(), updated_by = excluded.updated_by
       RETURNING id`, [month, b.metric, value, req.session.userId]))[0];
    res.json({ ok: true, id: r.id });
  } catch (err) { fail('PUT /planning/targets error:')(err, res); }
});

router.put('/fx-rates', requireAuth, async (req, res) => {
  if (superOnly(req, res)) return;
  const b = req.body || {};
  const month = monthStart(b.month);
  const currency = String(b.currency || '').trim().toUpperCase();
  const rate = num(b.unitsPerUsd);
  if (!month) return res.status(400).json({ error: 'Month must look like 2027-01' });
  if (!/^[A-Z]{3}$/.test(currency)) return res.status(400).json({ error: 'Currency must be a 3-letter code, for example NGN' });
  if (currency === 'USD') return res.status(400).json({ error: 'USD needs no rate: 1 USD is always 1 USD' });
  if (!(rate > 0)) return res.status(400).json({ error: 'Rate must be a number above 0 (how many of this currency buy 1 USD)' });
  try {
    const r = (await q(
      `INSERT INTO fx_rates (month, currency, units_per_usd, updated_by) VALUES ($1, $2, $3, $4)
       ON CONFLICT (month, currency) DO UPDATE SET units_per_usd = excluded.units_per_usd, updated_at = now(), updated_by = excluded.updated_by
       RETURNING id`, [month, currency, rate, req.session.userId]))[0];
    res.json({ ok: true, id: r.id });
  } catch (err) { fail('PUT /planning/fx-rates error:')(err, res); }
});

for (const [path, table] of [['targets', 'monthly_targets'], ['fx-rates', 'fx_rates']]) {
  router.delete(`/${path}/:id`, requireAuth, async (req, res) => {
    if (superOnly(req, res)) return;
    try {
      const r = await q(`DELETE FROM ${table} WHERE id = $1 RETURNING id`, [Number(req.params.id) || 0]);
      if (!r.length) return res.status(404).json({ error: 'Not found' });
      res.json({ ok: true });
    } catch (err) { fail(`DELETE /planning/${path} error:`)(err, res); }
  });
}

module.exports = router;
