// Phase 1.1 D1: contact details typed into free text are masked for
// connections without contact details, and left alone for the others.
// The made-up details are written into a private copy of the fixture here.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('../helpers/context');
const { expectOk, expectError } = require('../helpers/mcp');

const NOTE = 'call 0803 123 4567 or ada@kanu.ng';
const NOTE_MASKED = 'call *******567 or a***@kanu.ng';
const PHONE = 'ring +234 803 123 4567';
const PHONE_MASKED = 'ring *******567';

let app, masked, full, since;
const both = async (tool, args) => [await expectOk(app.base, masked, tool, args), await expectOk(app.base, full, tool, args)];

before(async () => {
  app = await setup();
  masked = (await app.conn('test_admin_ai')).access_token;
  full = (await app.conn('test_super', { contacts: true })).access_token;
  since = new Date(Date.now() - 60 * 1000).toISOString();
  await app.sql(`UPDATE leads_all SET notes = $1 WHERE id = 1`, [NOTE]);
  await app.sql(`UPDATE db_records_all SET notes = $1 WHERE id = 1`, [NOTE]);
  await app.sql(`UPDATE lead_actions SET description = $1, next_action = $2 WHERE id = 1`, [NOTE, PHONE]);
  await app.sql(`UPDATE lead_responses SET summary = $1, counter_action = $2 WHERE id = 1`, [NOTE, PHONE]);
  await app.sql(`UPDATE deal_events SET detail = $1 WHERE id = 1`, ['Deal created — Quoted · USD 5,000 · ' + PHONE]);
  await app.sql(`UPDATE deals_all SET title = $1 WHERE id = 1`, ['Solar kit ' + PHONE]);
  await app.sql(`UPDATE todos_all SET title = $1 WHERE id = 1`, ['Call Kola ' + PHONE]);
  await app.sql(`UPDATE todos_all SET title = $1 WHERE id = 5`, ['Chase invoice ' + PHONE]);
});
after(async () => { await app.stop(); });

test('the D1 example: lead note masked, and unchanged with contact details allowed', async () => {
  const [m, f] = await both('get_lead', { id: 1 });
  assert.equal(m.data.notes, NOTE_MASKED);
  assert.equal(f.data.notes, NOTE);
  assert.equal(m.meta.masked, true);
  assert.equal(f.meta.masked, false);
});

test('meta.masked_matches counts replacements, and is 0 when contact details are allowed', async () => {
  const [m, f] = await both('get_pool_contact', { id: 1 });
  assert.equal(m.data.notes, NOTE_MASKED);
  assert.equal(f.data.notes, NOTE);
  assert.equal(m.meta.masked_matches, 2);
  assert.equal(f.meta.masked_matches, 0);
  const plain = await expectOk(app.base, masked, 'get_pool_contact', { id: 2 });
  assert.equal(plain.meta.masked_matches, 0, 'always present');
  const err = await expectError(app.base, masked, 'get_pool_contact', { id: 9999 }, 'NOT_FOUND');
  assert.ok(err);
});

test('get_lead: action description and next_action, response summary and counter_action, deal and task titles', async () => {
  const [m, f] = await both('get_lead', { id: 1 });
  const a = m.data.actions.find((x) => x.id === 1), af = f.data.actions.find((x) => x.id === 1);
  assert.equal(a.description, NOTE_MASKED); assert.equal(af.description, NOTE);
  assert.equal(a.next_action, PHONE_MASKED); assert.equal(af.next_action, PHONE);
  const r = m.data.responses.find((x) => x.id === 1), rf = f.data.responses.find((x) => x.id === 1);
  assert.equal(r.summary, NOTE_MASKED); assert.equal(rf.summary, NOTE);
  assert.equal(r.counter_action, PHONE_MASKED); assert.equal(rf.counter_action, PHONE);
  assert.equal(m.data.deals.find((d) => d.id === 1).title, 'Solar kit ' + PHONE_MASKED);
  assert.equal(f.data.deals.find((d) => d.id === 1).title, 'Solar kit ' + PHONE);
  assert.equal(m.data.tasks.find((t) => t.id === 1).title, 'Call Kola ' + PHONE_MASKED);
  assert.equal(f.data.tasks.find((t) => t.id === 1).title, 'Call Kola ' + PHONE);
  assert.equal(m.data.last_action.next_action, PHONE_MASKED);
});

test('list_leads: last_action.next_action', async () => {
  const [m, f] = await both('list_leads', {});
  assert.equal(m.data.items.find((l) => l.id === 1).last_action.next_action, PHONE_MASKED);
  assert.equal(f.data.items.find((l) => l.id === 1).last_action.next_action, PHONE);
});

test('deals: title in list_deals and get_deal; deal event detail keeps the money', async () => {
  const [m, f] = await both('list_deals', {});
  assert.equal(m.data.items.find((d) => d.id === 1).title, 'Solar kit ' + PHONE_MASKED);
  assert.equal(f.data.items.find((d) => d.id === 1).title, 'Solar kit ' + PHONE);
  const [gm, gf] = await both('get_deal', { id: 1 });
  assert.equal(gm.data.title, 'Solar kit ' + PHONE_MASKED);
  assert.equal(gm.data.events.find((e) => e.id === 1).detail, 'Deal created — Quoted · USD 5,000 · ' + PHONE_MASKED);
  assert.equal(gf.data.events.find((e) => e.id === 1).detail, 'Deal created — Quoted · USD 5,000 · ' + PHONE);
  assert.equal(gm.data.tasks.find((t) => t.id === 2).title, 'Send the solar quote');
});

test('list_tasks: title and the linked deal title', async () => {
  const [m, f] = await both('list_tasks', { state: 'any' });
  assert.equal(m.data.items.find((t) => t.id === 1).title, 'Call Kola ' + PHONE_MASKED);
  assert.equal(f.data.items.find((t) => t.id === 1).title, 'Call Kola ' + PHONE);
  assert.equal(m.data.items.find((t) => t.id === 2).deal.title, 'Solar kit ' + PHONE_MASKED);
  assert.equal(f.data.items.find((t) => t.id === 2).deal.title, 'Solar kit ' + PHONE);
});

test('ceo_brief: attention item titles', async () => {
  const [m, f] = await both('ceo_brief', { period: 'last_30_days' });
  const mt = m.data.attention.find((i) => i.kind === 'overdue_task' && i.id === 5);
  const ft = f.data.attention.find((i) => i.kind === 'overdue_task' && i.id === 5);
  assert.equal(mt.title, 'Chase invoice ' + PHONE_MASKED);
  assert.equal(ft.title, 'Chase invoice ' + PHONE);
});

test('stalled_items: last_next_action and deal title', async () => {
  const [m, f] = await both('stalled_items', { lead_days: 1, deal_days: 1 });
  assert.equal(m.data.leads.find((l) => l.id === 1).last_next_action, PHONE_MASKED);
  assert.equal(f.data.leads.find((l) => l.id === 1).last_next_action, PHONE);
  assert.equal(m.data.deals.find((d) => d.id === 1).title, 'Solar kit ' + PHONE_MASKED);
  assert.equal(f.data.deals.find((d) => d.id === 1).title, 'Solar kit ' + PHONE);
});

test('search: deal title and subtitle; money in the subtitle is kept', async () => {
  await app.sql(`UPDATE leads_all SET name = 'Kola Foods Ltd ada@kanu.ng' WHERE id = 1`);
  try {
    const [m, f] = await both('search', { query: 'Solar kit', types: ['deal'] });
    const d = m.data.results.find((r) => r.id === 1), df = f.data.results.find((r) => r.id === 1);
    assert.equal(d.title, 'Solar kit ' + PHONE_MASKED);
    assert.equal(df.title, 'Solar kit ' + PHONE);
    assert.equal(d.subtitle, 'Quoted · 5000.00 USD · Kola Foods Ltd a***@kanu.ng');
    assert.equal(df.subtitle, 'Quoted · 5000.00 USD · Kola Foods Ltd ada@kanu.ng');
    await app.sql(`UPDATE deals_all SET value = 1234567890 WHERE id = 1`);
    const big = (await expectOk(app.base, masked, 'search', { query: 'Solar kit', types: ['deal'] })).data.results.find((r) => r.id === 1);
    assert.match(big.subtitle, /^Quoted · 1234567890\.00 USD · /, 'a large value is not taken for a phone');
    const pool = (await expectOk(app.base, masked, 'search', { query: 'Bisi', types: ['pool'] })).data.results[0];
    assert.equal(pool.subtitle, 'Bisi Ade · Food · Nigeria');
  } finally {
    await app.sql(`UPDATE leads_all SET name = 'Kola Foods Ltd' WHERE id = 1`);
    await app.sql(`UPDATE deals_all SET value = 5000 WHERE id = 1`);
  }
});

test('recent_activity: entity_label', async () => {
  const [m, f] = await both('recent_activity', { since, entity: ['lead_action', 'task'] });
  const a = m.data.items.find((i) => i.entity === 'lead_action' && i.entity_id === 1);
  const af = f.data.items.find((i) => i.entity === 'lead_action' && i.entity_id === 1);
  assert.equal(a.entity_label, NOTE_MASKED);
  assert.equal(af.entity_label, NOTE);
  assert.equal(m.data.items.find((i) => i.entity === 'task' && i.entity_id === 1).entity_label, 'Call Kola ' + PHONE_MASKED);
});

test('a phone at the cut-off point is masked before the text is shortened', async () => {
  const long = 'x'.repeat(1995) + ' 0803 123 4567';
  await app.sql(`UPDATE db_records_all SET notes = $1 WHERE id = 2`, [long]);
  const m = await expectOk(app.base, masked, 'get_pool_contact', { id: 2 });
  assert.ok(!/\d{4}/.test(m.data.notes), 'no part of the number is shown');
  assert.ok(m.data.notes.endsWith('*******567') || m.data.notes.endsWith('…'));
});

test('names, designations and industries are not masked', async () => {
  const m = await expectOk(app.base, masked, 'get_pool_contact', { id: 1 });
  assert.equal(m.data.name, 'Ikeja Bakers');
  assert.equal(m.data.contact_person, 'Bisi Ade');
  assert.equal(m.data.designation, 'Owner');
  assert.equal(m.data.industry, 'Food');
});
