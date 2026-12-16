// Phase 2B data (PR 5, migration 0011): expected close date on deals, win
// chance per stage, monthly targets and exchange rates, all audited.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('../helpers/context');
const { login } = require('../helpers/server');

let app, sup;
before(async () => { app = await setup(); sup = (await login(app.base, 'test_super')).api; });
after(async () => { await app.stop(); });

const lastAudit = async (table) => (await app.sql(`SELECT action, actor_user_id, actor_source, before, after FROM audit_log WHERE table_name = $1 ORDER BY id DESC LIMIT 1`, [table]))[0];

test('migration: default win chances, empty targets and rates, old deals have no close date', async () => {
  const r = await sup('GET', '/api/planning');
  assert.equal(r.status, 200);
  assert.equal(r.body.canEdit, true);
  assert.deepEqual(r.body.stageProbabilities.map((s) => [s.stage, s.probabilityPct]),
    [['Quoted', 20], ['Negotiated', 50], ['Invoiced', 90], ['Invoice Paid', 100], ['Lost', 0]]);
  assert.deepEqual([r.body.targets, r.body.fxRates], [[], []]);
  const d = (await app.sql(`SELECT count(*)::int AS n FROM deals WHERE expected_close_date IS NOT NULL`))[0];
  assert.equal(d.n, 0);
});

test('targets: save, update in place, remove; audited with the actor', async () => {
  let r = await sup('PUT', '/api/planning/targets', { month: '2026-12', metric: 'revenue_usd', value: 25000 });
  assert.equal(r.status, 200);
  const id = r.body.id;
  r = await sup('PUT', '/api/planning/targets', { month: '2026-12', metric: 'revenue_usd', value: 30000.5 });
  assert.equal(r.body.id, id, 'same month and metric updates the row');
  await sup('PUT', '/api/planning/targets', { month: '2026-12', metric: 'new_leads', value: 12 });
  const list = (await sup('GET', '/api/planning')).body.targets;
  assert.deepEqual(list.map((t) => [t.month, t.metric, t.value, t.updatedBy]),
    [['2026-12', 'new_leads', 12, 'Tess Super'], ['2026-12', 'revenue_usd', 30000.5, 'Tess Super']]);
  const a = await lastAudit('monthly_targets');
  assert.deepEqual([a.action, Number(a.actor_user_id), a.actor_source], ['insert', 1, 'app']);
  assert.equal((await sup('DELETE', `/api/planning/targets/${id}`)).status, 200);
  assert.equal((await sup('DELETE', `/api/planning/targets/${id}`)).status, 404);
  assert.equal((await lastAudit('monthly_targets')).action, 'delete');
});

test('exchange rates: units per 1 USD, upper-cased, one per month and currency', async () => {
  let r = await sup('PUT', '/api/planning/fx-rates', { month: '2026-12', currency: 'ngn', unitsPerUsd: 1550 });
  assert.equal(r.status, 200);
  r = await sup('PUT', '/api/planning/fx-rates', { month: '2026-12', currency: 'NGN', unitsPerUsd: 1560 });
  const rates = (await sup('GET', '/api/planning')).body.fxRates;
  assert.deepEqual(rates.map((x) => [x.month, x.currency, x.unitsPerUsd]), [['2026-12', 'NGN', 1560]]);
  const a = await lastAudit('fx_rates');
  assert.deepEqual([a.action, Number(a.before.units_per_usd), Number(a.after.units_per_usd)], ['update', 1550, 1560]);
});

test('win chances: Superadmin edits, audited', async () => {
  assert.equal((await sup('PUT', '/api/planning/stage-probabilities', { stage: 'Negotiated', probabilityPct: 60 })).status, 200);
  const s = (await sup('GET', '/api/planning')).body.stageProbabilities.find((x) => x.stage === 'Negotiated');
  assert.deepEqual([s.probabilityPct, s.updatedBy], [60, 'Tess Super']);
  assert.equal((await lastAudit('stage_probabilities')).action, 'update');
  await sup('PUT', '/api/planning/stage-probabilities', { stage: 'Negotiated', probabilityPct: 50 });
});

test('invalid inputs are refused with a plain message', async () => {
  const cases = [
    ['/api/planning/targets', { month: '2026-13', metric: 'new_leads', value: 1 }, /Month/],
    ['/api/planning/targets', { month: '2026-12-01', metric: 'new_leads', value: 1 }, /Month/],
    ['/api/planning/targets', { month: '2026-12', metric: 'profit', value: 1 }, /Metric/],
    ['/api/planning/targets', { month: '2026-12', metric: 'new_leads', value: -1 }, /0 or more/],
    ['/api/planning/targets', { month: '2026-12', metric: 'new_leads', value: 2.5 }, /whole numbers/],
    ['/api/planning/targets', { month: '2026-12', metric: 'new_leads', value: '' }, /0 or more/],
    ['/api/planning/fx-rates', { month: '2026-12', currency: 'NAIRA', unitsPerUsd: 1 }, /3-letter/],
    ['/api/planning/fx-rates', { month: '2026-12', currency: 'USD', unitsPerUsd: 1 }, /USD needs no rate/],
    ['/api/planning/fx-rates', { month: '2026-12', currency: 'EUR', unitsPerUsd: 0 }, /above 0/],
    ['/api/planning/fx-rates', { month: 'Dec', currency: 'EUR', unitsPerUsd: 1 }, /Month/],
    ['/api/planning/stage-probabilities', { stage: 'Won', probabilityPct: 10 }, /Stage/],
    ['/api/planning/stage-probabilities', { stage: 'Quoted', probabilityPct: 101 }, /0 to 100/],
  ];
  for (const [path, body, msg] of cases) {
    const r = await sup('PUT', path, body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.match(r.body.error, msg);
  }
});

test('only the Superadmin can change them; anyone signed in can read them', async () => {
  for (const who of ['test_admin', 'test_sales']) {
    const { api } = await login(app.base, who);
    assert.equal((await api('GET', '/api/planning')).body.canEdit, false);
    assert.equal((await api('PUT', '/api/planning/targets', { month: '2026-12', metric: 'new_leads', value: 1 })).status, 403);
    assert.equal((await api('PUT', '/api/planning/fx-rates', { month: '2026-12', currency: 'EUR', unitsPerUsd: 0.9 })).status, 403);
    assert.equal((await api('PUT', '/api/planning/stage-probabilities', { stage: 'Quoted', probabilityPct: 1 })).status, 403);
    assert.equal((await api('DELETE', '/api/planning/fx-rates/1')).status, 403);
  }
  const anon = await fetch(app.base + '/api/planning');
  assert.equal(anon.status, 401);
});

test('deals: expected close date on create and edit, cleared with an empty value, logged on the timeline', async () => {
  let r = await sup('POST', '/api/deals', { leadId: 1, product: 'Solar Kits', value: 100, currency: 'USD', stage: 'Quoted', expectedCloseDate: '2027-02-28' });
  assert.equal(r.status, 200);
  const id = r.body.id;
  let d = (await sup('GET', `/api/deals/${id}`)).body;
  assert.equal(d.expected_close_date, '2027-02-28');
  r = await sup('PUT', `/api/deals/${id}`, { value: 150 });
  d = (await sup('GET', `/api/deals/${id}`)).body;
  assert.equal(d.expected_close_date, '2027-02-28', 'kept when not sent');
  await sup('PUT', `/api/deals/${id}`, { expectedCloseDate: '2027-03-31' });
  await sup('PUT', `/api/deals/${id}`, { expectedCloseDate: '' });
  d = (await sup('GET', `/api/deals/${id}`)).body;
  assert.equal(d.expected_close_date, null);
  assert.deepEqual(d.events.filter((e) => e.event_type === 'Close date').map((e) => e.detail),
    ['Expected close date set: 2027-03-31', 'Expected close date cleared']);
  for (const bad of ['2027-02-30', '31/03/2027', 'soon']) {
    r = await sup('PUT', `/api/deals/${id}`, { expectedCloseDate: bad });
    assert.equal(r.status, 400, bad);
    assert.match(r.body.error, /Expected close date/);
  }
  r = await sup('POST', '/api/deals', { leadId: 1, product: 'X', value: 1, expectedCloseDate: 'tomorrow' });
  assert.equal(r.status, 400);
  const a = (await app.sql(`SELECT after->>'expected_close_date' AS c FROM audit_log WHERE table_name = 'deals_all' AND row_id = $1 ORDER BY id DESC LIMIT 1`, [String(id)]))[0];
  assert.equal(a.c, null);
  // the re-created view still hides a deleted deal instead of erasing it
  assert.equal((await sup('DELETE', `/api/deals/${id}`)).status, 200);
  const row = (await app.sql(`SELECT deleted_at FROM deals_all WHERE id = $1`, [id]))[0];
  assert.ok(row && row.deleted_at, 'soft-deleted');
});

test('the Targets & rates screen is in the app for the Superadmin', async () => {
  const html = await (await fetch(app.base + '/')).text();
  for (const s of ['id="page-planning"', 'id="nav-planning"', 'id="deal-close-date"', 'async function renderPlanning()']) assert.ok(html.includes(s), s);
});
