// Phase 2 tool: upcoming_commitments. Fixed date 2026-12-15.
const TOOL = 'upcoming_commitments';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup, runner } = require('../../helpers/context');
const { expectOk, expectError } = require('../../helpers/mcp');

let app, tok;
const ok = (args) => expectOk(app.base, tok, TOOL, args);
before(async () => { app = await setup(); tok = (await app.conn('test_super')).access_token; });
after(async () => { await app.stop(); });

test('fixture: one task due this week, overdue counted apart, undated next actions', async () => {
  const { data } = await ok({});
  assert.deepEqual([data.today, data.until, data.days, data.scope], ['2026-12-15', '2026-12-22', 7, 'everyone']);
  // open, not deleted, not demo: task 2 due 17 Dec; tasks 1, 5, 6 overdue; task 3 has no date
  assert.deepEqual(data.totals, { due: 1, overdue: 3, no_due_date: 1, undated_next_actions: 2 });
  assert.equal(data.people[0].person.full_name, 'Chidi Eze');
  assert.deepEqual(data.people[0].dates, [{ date: '2026-12-17', days_from_today: 2, tasks: [{ id: 2, title: 'Send the solar quote', priority: 'Normal', lead: null, deal: { id: 1, title: 'Solar kit order' } }] }]);
  assert.deepEqual(data.people.map((p) => [p.person.id, p.due, p.overdue]), [[4, 1, 1], [2, 0, 1], [5, 0, 1]]);
  assert.deepEqual(data.undated_next_actions.map((u) => [u.lead.id, u.next_action, u.days_since_action]), [[2, 'Price check', 10], [1, 'Send quote', 1]]);
  assert.deepEqual(data.undated_next_actions[0].owners.map((o) => o.id), [2, 4]);
  assert.equal(data.truncated, false);
});

test('the date window is inclusive and done tasks are excluded', async () => {
  await app.sql(`INSERT INTO todos_all (id, title, user_id, due_date, done, completed_at) OVERRIDING SYSTEM VALUE VALUES
    (201, 'Today task',     3, '2026-12-15', false, null),
    (202, 'Last day task',  3, '2026-12-18', false, null),
    (203, 'Day after',      3, '2026-12-19', false, null),
    (204, 'Done already',   3, '2026-12-16', true,  '2026-12-14T09:00:00Z')`);
  try {
    const { data } = await ok({ days: 3, owner_id: 3 });
    assert.deepEqual(data.owner, { id: 3, full_name: 'Bola Ade', initials: 'BA' });
    assert.equal(data.scope, 'one_person');
    assert.deepEqual(data.people[0].dates.map((d) => [d.date, d.tasks.map((t) => t.id)]), [['2026-12-15', [201]], ['2026-12-18', [202]]]);
    assert.deepEqual(data.totals, { due: 2, overdue: 0, no_due_date: 0, undated_next_actions: 0 });
    assert.equal((await ok({ days: 4, owner_id: 3 })).data.totals.due, 3);
  } finally {
    await app.sql(`DELETE FROM todos_all WHERE id > 200`);
  }
});

test('demo records, record access and non-admin visibility', async () => {
  const demo = (await ok({ include_demo: true })).data;
  assert.equal(demo.totals.overdue, 4, 'demo task 9 is overdue');
  assert.equal(demo.totals.undated_next_actions, 3, 'demo lead 9');

  const r = await ok({});
  const rows = await app.sql('SELECT entity, entity_id FROM ai_record_access WHERE request_id = $1 ORDER BY 1, 2', [r.meta.request_id]);
  assert.deepEqual(rows.map((x) => [x.entity, Number(x.entity_id)]), [['deal', 1], ['lead', 1], ['lead', 2], ['task', 2]]);

  const chidi = runner(app.pool, { userId: 4 });
  const mine = (await chidi(TOOL, {})).data;
  assert.equal(mine.scope, 'one_person');
  assert.deepEqual(mine.totals, { due: 1, overdue: 1, no_due_date: 0, undated_next_actions: 2 });
  assert.deepEqual((await chidi(TOOL, { owner_id: 4 })).data.totals, mine.totals);
  await assert.rejects(chidi(TOOL, { owner_id: 2 }), (e) => e.code === 'FORBIDDEN');
});

test('invalid inputs', async () => {
  await expectError(app.base, tok, TOOL, { days: 0 }, 'INVALID_ARGUMENT', 'days');
  await expectError(app.base, tok, TOOL, { days: 31 }, 'INVALID_ARGUMENT', 'days');
  await expectError(app.base, tok, TOOL, { owner_id: 999 }, 'NOT_FOUND', 'owner_id');
  await expectError(app.base, tok, TOOL, { state: 'open' }, 'UNKNOWN_FIELD', 'state');
});
