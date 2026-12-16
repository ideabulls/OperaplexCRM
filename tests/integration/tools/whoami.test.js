// Phase 2 tool: whoami.
const TOOL = 'whoami';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup, runner } = require('../../helpers/context');
const { expectOk, expectError } = require('../../helpers/mcp');

let app;
before(async () => { app = await setup(); });
after(async () => { await app.stop(); });

test('describes a masked Superadmin connection', async () => {
  const tok = (await app.conn('test_super')).access_token;
  const { data, meta } = await expectOk(app.base, tok, TOOL, {});
  assert.deepEqual(data.user, { id: 1, full_name: 'Tess Super', initials: 'TS' });
  assert.deepEqual(data.roles, ['Superadmin']);
  assert.equal(data.connection.name, 'Test connection');
  assert.equal(data.visibility, 'all_records');
  assert.equal(data.contact_details, 'masked');
  assert.match(data.contact_details_note, /masked for this connection/);
  assert.equal(data.include_demo_default, false);
  assert.equal(data.contract, meta.contract);
  assert.equal(data.today, '2026-12-15');
  assert.equal(data.time_zone, 'Africa/Lagos');
  assert.deepEqual(data.limits, { calls_per_minute: 60, calls_per_day: 2000, max_rows: 500, timeout_seconds: 10 });
  assert.ok(data.data_last_changed_at);
});

test('a connection with contact details says so', async () => {
  const tok = (await app.conn('test_super', { contacts: true })).access_token;
  const { data } = await expectOk(app.base, tok, TOOL, {});
  assert.equal(data.contact_details, 'shown');
});

test('an Admin with the AI Assistant role sees their own roles', async () => {
  const tok = (await app.conn('test_admin_ai')).access_token;
  const { data } = await expectOk(app.base, tok, TOOL, {});
  assert.equal(data.user.id, 2);
  assert.ok(data.roles.includes('AI Assistant'));
});

test('a non-admin is described as own leads only', async () => {
  const run = runner(app.pool, { userId: 4 });
  const out = await run(TOOL, {});
  assert.equal(out.data.visibility, 'own_leads_only');
});

test('takes no arguments', async () => {
  const tok = (await app.conn('test_super')).access_token;
  await expectError(app.base, tok, TOOL, { verbose: true }, 'UNKNOWN_FIELD', 'verbose');
});
