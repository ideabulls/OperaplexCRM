// Contact details: masked unless the Superadmin allowed them for the connection.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('../helpers/context');
const { login } = require('../helpers/server');
const { expectOk } = require('../helpers/mcp');

let app, masked, full;
before(async () => {
  app = await setup();
  masked = (await app.conn('test_admin_ai')).access_token;
  full = (await app.conn('test_super', { contacts: true })).access_token;
});
after(async () => { await app.stop(); });

test('pool contacts: masked email and phone, no social links, meta.masked true', async () => {
  const r = await expectOk(app.base, masked, 'list_pool_contacts', { email_status: 'can_email' });
  assert.equal(r.meta.masked, true);
  for (const i of r.data.items) {
    assert.match(i.email, /^.\*\*\*@/);
    assert.ok(i.phone === '' || /^\*{7}\d{3}$/.test(i.phone));
    assert.ok(!('linkedin_url' in i));
  }
  const one = await expectOk(app.base, masked, 'get_pool_contact', { id: 1 });
  assert.equal(one.data.email, 'i***@ikejabakers.example');
  assert.equal(one.data.phone, '*******222');
});

test('pool contacts with contact details allowed: full values and social links', async () => {
  const r = await expectOk(app.base, full, 'get_pool_contact', { id: 1 });
  assert.equal(r.meta.masked, false);
  assert.equal(r.data.email, 'info@ikejabakers.example');
  assert.equal(r.data.phone, '08021112222');
  assert.equal(r.data.linkedin_url, 'https://linkedin.example/ikeja');
});

test('leads: masked by default; social only with contact details', async () => {
  const m = await expectOk(app.base, masked, 'get_lead', { id: 1 });
  assert.equal(m.data.email, 'b***@kolafoods.example');
  assert.equal(m.data.social, undefined);
  const l = await expectOk(app.base, masked, 'list_leads', {});
  assert.ok(l.data.items.every((i) => i.email === '' || i.email.includes('***')));
  const f = await expectOk(app.base, full, 'get_lead', { id: 1 });
  assert.equal(f.data.email, 'buyer@kolafoods.example');
  assert.equal(f.data.social.linkedin_url, 'https://linkedin.example/kola');
});

test('search by email works only with contact details allowed', async () => {
  const s1 = await expectOk(app.base, masked, 'search', { query: 'ikejabakers.example', types: ['pool'] });
  const s2 = await expectOk(app.base, full, 'search', { query: 'ikejabakers.example', types: ['pool'] });
  assert.equal(s1.data.results.length, 0);
  assert.equal(s2.data.results[0].matched_on, 'email');
  const l1 = await expectOk(app.base, masked, 'search', { query: 'kolafoods.example', types: ['lead'] });
  const l2 = await expectOk(app.base, full, 'search', { query: 'kolafoods.example', types: ['lead'] });
  assert.equal(l1.data.results.length, 0);
  assert.equal(l2.data.results[0].matched_on, 'email');
});

test('opted-out contacts stay visible and flagged', async () => {
  const r = await expectOk(app.base, masked, 'get_pool_contact', { id: 6 });
  assert.equal(r.data.email_opt_out, true);
});

test('turning contact details on in the app takes effect at the next call', async () => {
  const { api } = await login(app.base, 'test_super');
  const conns = (await api('GET', '/api/ai/connections')).body;
  const c = conns.find((x) => x.user.id === 2 && !x.revokedAt);
  assert.equal((await api('PATCH', `/api/ai/connections/${c.id}`, { contactsRead: true })).status, 200);
  const r = await expectOk(app.base, masked, 'get_pool_contact', { id: 1 });
  assert.equal(r.data.email, 'info@ikejabakers.example');
  await api('PATCH', `/api/ai/connections/${c.id}`, { contactsRead: false });
  const r2 = await expectOk(app.base, masked, 'get_pool_contact', { id: 1 });
  assert.equal(r2.data.email, 'i***@ikejabakers.example');
});
