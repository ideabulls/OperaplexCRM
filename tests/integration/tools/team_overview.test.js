// Tool 11: team_overview (admin connections only).
const TOOL = 'team_overview';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('../../helpers/context');
const { expectOk, expectError } = require('../../helpers/mcp');

let app, tok;
const ok = (args) => expectOk(app.base, tok, TOOL, args);
const bad = (args, code, field) => expectError(app.base, tok, TOOL, args, code, field);
before(async () => { app = await setup(); tok = (await app.conn('test_super')).access_token; });
after(async () => { await app.stop(); });

test('valid call: active members with roles, leads, deals, tasks, activity', async () => {
  const { data } = await ok({});
  assert.deepEqual(data.members.map((m) => m.id), [2, 3, 4, 6, 1], 'sorted by name, inactive left out');
  const chidi = data.members.find((m) => m.id === 4);
  assert.equal(chidi.open_leads, 2);
  assert.equal(chidi.hot_leads, 2);
  assert.deepEqual(chidi.tasks, { open: 2, overdue: 1 });
  assert.equal(chidi.last_active_at, '2026-12-14T09:00:00Z');
});

test('include_inactive adds inactive users', async () => {
  const { data } = await ok({ include_inactive: true });
  const dayo = data.members.find((m) => m.id === 5);
  assert.equal(dayo.is_active, false);
});

test('period changes the activity window', async () => {
  const week = (await ok({ period: 'last_7_days' })).data.members.find((m) => m.id === 4).activity;
  const month = (await ok({ period: 'month_to_date' })).data.members.find((m) => m.id === 4).activity;
  assert.ok(month.lead_actions >= week.lead_actions);
});

test('invalid inputs', async () => {
  await bad({ period: 'quarter_to_date' }, 'INVALID_ARGUMENT', 'period');
  await bad({ include_inactive: 'yes' }, 'INVALID_ARGUMENT', 'include_inactive');
});
