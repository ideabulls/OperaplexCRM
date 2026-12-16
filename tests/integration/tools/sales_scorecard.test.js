// Phase 2B tool: sales_scorecard. Fixed date 2026-12-15; last_30_days is
// 16 November to 15 December.
const TOOL = 'sales_scorecard';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup, runner } = require('../../helpers/context');
const { expectOk, expectError } = require('../../helpers/mcp');

let app, tok;
const ok = (args) => expectOk(app.base, tok, TOOL, args);
const byId = (d) => Object.fromEntries(d.people.map((p) => [p.person.id, p]));
before(async () => { app = await setup(); tok = (await app.conn('test_super')).access_token; });
after(async () => { await app.stop(); });

test('each person matches the fixture, credited to who did it', async () => {
  const { data } = await ok({});
  assert.deepEqual(data.period, { from: '2026-11-16', to: '2026-12-15', label: 'last_30_days' });
  const p = byId(data);
  const chidi = p[4];
  assert.deepEqual(chidi.actions_by_type, { Call: 1, Email: 1 }, 'demo action on lead 9 never counts');
  assert.deepEqual([chidi.leads_touched, chidi.deals_created, chidi.stage_moves, chidi.wins, chidi.overdue_tasks], [1, 3, 1, 2, 1]);
  // leads 1, 2, 5 created by Chidi: first action after 1 and 15 days; lead 5 has none
  assert.deepEqual([chidi.new_leads_created, chidi.new_leads_without_action, chidi.median_days_to_first_action], [3, 1, 8]);
  assert.deepEqual(p[2].actions_by_type, { Meeting: 1 });
  assert.equal(p[5].active, false, 'inactive users still show their overdue tasks');
  assert.equal(p[5].overdue_tasks, 1);
  assert.deepEqual(data.people.map((x) => x.person.id).slice(0, 2), [4, 2], 'most wins, then most actions');
});

test('the people (and unattributed) add up to the team totals', async () => {
  await app.sql(`INSERT INTO audit_log (table_name, row_id, action, before, after, at, actor_user_id, actor_source) VALUES
    ('deals_all', '3', 'update', '{"currency": "EUR", "amount_paid": 0}',    '{"currency": "EUR", "amount_paid": 4000}', '2026-12-12T10:00:00Z', 3, 'app'),
    ('deals_all', '4', 'update', '{"currency": "USD", "amount_paid": 0}',    '{"currency": "USD", "amount_paid": 8000}', '2026-12-11T10:00:00Z', 4, 'app'),
    ('deals_all', '6', 'insert', null,                                       '{"currency": "USD", "amount_paid": 1500}', '2026-12-07T10:00:00Z', null, 'sql'),
    ('deals_all', '9', 'update', '{"currency": "USD", "amount_paid": 0}',    '{"currency": "USD", "amount_paid": 7777}', '2026-12-13T10:00:00Z', 4, 'app')`);
  try {
    const { data } = await ok({ period: 'last_90_days' });
    const p = byId(data);
    assert.deepEqual(p[3].collected, [{ currency: 'EUR', amount: '4000.00' }]);
    assert.deepEqual(p[4].collected, [{ currency: 'USD', amount: '8000.00' }], 'demo deal 9 never counts');
    assert.deepEqual(data.unattributed.collected, [{ currency: 'USD', amount: '1500.00' }]);
    assert.deepEqual(data.team.collected, [{ currency: 'EUR', amount: '4000.00' }, { currency: 'USD', amount: '9500.00' }]);
    const parts = [...data.people, data.unattributed];
    for (const k of ['actions_total', 'leads_touched', 'deals_created', 'stage_moves', 'wins', 'overdue_tasks', 'new_leads_created', 'new_leads_without_action']) {
      assert.equal(parts.reduce((s, x) => s + x[k], 0), data.team[k], k);
    }
    // and the team equals a direct count
    const direct = (await app.sql(`SELECT
        (SELECT count(*)::int FROM lead_actions a JOIN leads l ON l.id = a.lead_id WHERE NOT l.is_demo AND a.action_date >= '2026-09-16T23:00:00Z') AS actions,
        (SELECT count(*)::int FROM deals WHERE NOT is_demo AND created_at >= '2026-09-16T23:00:00Z') AS deals`))[0];
    assert.deepEqual([data.team.actions_total, data.team.deals_created], [direct.actions, direct.deals]);
  } finally {
    await app.sql(`DELETE FROM audit_log WHERE table_name = 'deals_all'`);
  }
});

test('one person, and non-admins see only themselves', async () => {
  const one = (await ok({ user_id: 2 })).data;
  assert.deepEqual(one.people.map((x) => x.person.id), [2]);
  assert.equal(one.team, undefined);
  const nobody = (await ok({ user_id: 6 })).data;
  assert.deepEqual([nobody.people[0].person.full_name, nobody.people[0].actions_total], ['Efe Nolead', 0], 'a person with no activity gets zeros');

  const run = runner(app.pool, { userId: 4 });
  const mine = (await run(TOOL, { period: 'last_30_days' })).data;
  assert.deepEqual(mine.people.map((x) => x.person.id), [4]);
  assert.equal(mine.team, undefined);
  await assert.rejects(run(TOOL, { period: 'last_30_days', user_id: 2 }), (e) => e.code === 'FORBIDDEN');
});

test('invalid inputs', async () => {
  await expectError(app.base, tok, TOOL, { period: 'year' }, 'INVALID_ARGUMENT', 'period');
  await expectError(app.base, tok, TOOL, { user_id: 0 }, 'INVALID_ARGUMENT', 'user_id');
  await expectError(app.base, tok, TOOL, { user_id: 999 }, 'NOT_FOUND', 'user_id');
  await expectError(app.base, tok, TOOL, { owner_id: 2 }, 'UNKNOWN_FIELD', 'owner_id');
});
