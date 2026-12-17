// "Imperium Research" (migration 0012): an append-only research history on
// pool records, leads and deals, that follows the contact from pool to lead to
// deal.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('../helpers/context');
const { login } = require('../helpers/server');

let app, sup, sales;
before(async () => {
  app = await setup();
  sup = (await login(app.base, 'test_super')).api;
  sales = (await login(app.base, 'test_sales')).api;
});
after(async () => { await app.stop(); });

test('add to a pool record: entries kept newest first, with who and when', async () => {
  let r = await sales('POST', '/api/research/pool/1', { title: 'Company profile', content: 'Bakery chain, 4 outlets in Ikeja.', source: 'Imperium' });
  assert.equal(r.status, 200);
  assert.ok(r.body.id);
  r = await sales('POST', '/api/research/pool/1', { content: 'Now 5 outlets. Owner open to solar.\nSecond line.' });
  assert.equal(r.status, 200);
  const h = (await sup('GET', '/api/research/pool/1')).body;
  assert.deepEqual(h.record, { type: 'pool', id: 1, name: 'Ikeja Bakers' });
  assert.deepEqual(h.entries.map((e) => [e.content, e.title, e.source, e.addedBy, e.inherited]), [
    ['Now 5 outlets. Owner open to solar.\nSecond line.', '', '', 'Chidi Eze', false],
    ['Bakery chain, 4 outlets in Ikeja.', 'Company profile', 'Imperium', 'Chidi Eze', false],
  ]);
});

test('entries can never be changed or removed, even in SQL', async () => {
  await assert.rejects(app.sql(`UPDATE research_notes SET content = 'x'`), /append-only/);
  await assert.rejects(app.sql(`DELETE FROM research_notes`), /append-only/);
  const n = (await app.sql(`SELECT count(*)::int AS n FROM research_notes`))[0].n;
  assert.equal(n, 2);
  assert.equal((await sup('PUT', '/api/research/pool/1', { content: 'x' })).status, 404);
  assert.equal((await sup('DELETE', '/api/research/pool/1')).status, 404);
});

test('adding is audited with the actor', async () => {
  const a = (await app.sql(`SELECT action, actor_user_id, actor_source, after FROM audit_log WHERE table_name = 'research_notes' ORDER BY id DESC LIMIT 1`))[0];
  assert.deepEqual([a.action, Number(a.actor_user_id), a.actor_source, a.after.record_type], ['insert', 4, 'app', 'pool']);
});

test('research follows the contact: pool -> lead -> deal', async () => {
  const conv = await sales('POST', '/api/dbrecords/1/convert', { product: 'Solar Kits' });
  assert.equal(conv.status, 200);
  const leadId = conv.body.leadId;
  assert.equal((await sales('POST', `/api/research/lead/${leadId}`, { content: 'Lead stage note' })).status, 200);
  const deal = await sales('POST', '/api/deals', { leadId, title: 'Bakery solar', product: 'Solar Kits', value: 1000, currency: 'USD', stage: 'Quoted' });
  assert.equal(deal.status, 200, JSON.stringify(deal.body));
  const dealId = deal.body.id;
  assert.equal((await sales('POST', `/api/research/deal/${dealId}`, { content: 'Deal stage note' })).status, 200);

  const lead = (await sup('GET', `/api/research/lead/${leadId}`)).body.entries;
  assert.deepEqual(lead.map((e) => [e.content.slice(0, 15), e.from, e.inherited]),
    [['Lead stage note', 'Lead', false], ['Now 5 outlets. ', 'Database Pool', true], ['Bakery chain, 4', 'Database Pool', true]]);
  const d = (await sup('GET', `/api/research/deal/${dealId}`)).body;
  assert.equal(d.entries.length, 4);
  assert.deepEqual(d.entries.map((e) => e.from), ['Deal', 'Lead', 'Database Pool', 'Database Pool']);
  assert.match(d.record.name, /Ikeja Bakers/);

  const s = (await sup('GET', '/api/research/summary')).body;
  assert.equal(s.pool[1].count, 2);
  assert.equal(s.lead[leadId].count, 3);
  assert.equal(s.deal[dealId].count, 4);
  assert.equal(s.deal[dealId].preview, 'Deal stage note');
  assert.equal(s.lead[1], undefined, 'records with no research are left out');
});

test('summary preview is short and on one line', async () => {
  const long = 'Word '.repeat(100) + '\n\nEnd';
  await sup('POST', '/api/research/pool/2', { content: long, title: 'Long one' });
  const p = (await sup('GET', '/api/research/summary')).body.pool[2];
  assert.equal(p.latestTitle, 'Long one');
  assert.ok(p.preview.length <= 161);
  assert.ok(p.preview.endsWith('…'));
  assert.ok(!p.preview.includes('\n'));
});

test('bulk add for Imperium: good rows saved, bad rows reported', async () => {
  const r = await sup('POST', '/api/research/bulk', { entries: [
    { type: 'pool', id: 3, content: 'Bulk one', source: 'Imperium' },
    { type: 'lead', id: 2, content: 'Bulk two', source: 'Imperium' },
    { type: 'pool', id: 99999, content: 'Nobody' },
    { type: 'task', id: 1, content: 'Wrong type' },
    { type: 'lead', id: 2, content: '   ' },
  ] });
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.inserted, r.body.failed], [2, 3]);
  assert.deepEqual(r.body.results.map((x) => x.ok ? 'ok' : x.error),
    ['ok', 'ok', 'Record not found', 'Type must be pool, lead or deal', 'Research text is required']);
  assert.equal((await sup('POST', '/api/research/bulk', { entries: [] })).status, 400);
  assert.equal((await sup('POST', '/api/research/bulk', { entries: Array(201).fill({ type: 'pool', id: 3, content: 'x' }) })).status, 400);
});

test('invalid inputs are refused with a plain message', async () => {
  const bad = async (path, body, status, msg) => {
    const r = body ? await sup('POST', path, body) : await sup('GET', path);
    assert.equal(r.status, status, path);
    assert.match(r.body.error, msg);
  };
  await bad('/api/research/pool/2', { content: '' }, 400, /required/);
  await bad('/api/research/pool/2', { content: 'x'.repeat(200001) }, 400, /too long/);
  await bad('/api/research/pool/2', { content: 'ok', title: 't'.repeat(201) }, 400, /Title/);
  await bad('/api/research/pool/2', { content: 'ok', source: 's'.repeat(101) }, 400, /Source/);
  await bad('/api/research/pool/abc', { content: 'ok' }, 400, /whole number/);
  await bad('/api/research/users/1', { content: 'ok' }, 400, /pool, lead or deal/);
  await bad('/api/research/lead/99999', { content: 'ok' }, 404, /not found/);
  await bad('/api/research/deal/99999', null, 404, /not found/);
  await bad('/api/research/thing/1', null, 400, /pool, lead or deal/);
});

test('sign-in is required', async () => {
  const r = await fetch(app.base + '/api/research/summary');
  assert.equal(r.status, 401);
  const w = await fetch(app.base + '/api/research/pool/2', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"content":"x"}' });
  assert.equal(w.status, 401);
});

test('imperiumResearch field on pool insert, bulk insert and edit', async () => {
  let r = await sup('POST', '/api/dbrecords', { name: 'Field Co', imperiumResearch: 'Single insert research' });
  assert.deepEqual([r.status, r.body.researchAdded], [200, true]);
  const id = r.body.id;
  let h = (await sup('GET', `/api/research/pool/${id}`)).body.entries;
  assert.deepEqual(h.map((e) => [e.content, e.source]), [['Single insert research', 'Imperium']]);

  r = await sup('PUT', `/api/dbrecords/${id}`, { imperiumResearch: { title: 'Update', content: 'Second entry', source: 'Imperium v2' } });
  assert.deepEqual([r.status, r.body.researchAdded], [200, true]);
  h = (await sup('GET', `/api/research/pool/${id}`)).body.entries;
  assert.deepEqual(h.map((e) => [e.title, e.content, e.source]), [['Update', 'Second entry', 'Imperium v2'], ['', 'Single insert research', 'Imperium']]);
  r = await sup('PUT', `/api/dbrecords/${id}`, { notes: 'no research this time' });
  assert.equal(r.body.researchAdded, false);

  r = await sup('POST', '/api/dbrecords/bulk', { records: [
    { name: 'Bulk Research A', email: 'a@bulkres.example', imperiumResearch: 'A research' },
    { name: 'Bulk Research B', email: 'b@bulkres.example' },
    { name: 'Bulk Research C', email: 'c@bulkres.example', imperiumResearch: { content: 'x'.repeat(200001) } },
    { name: 'Bulk Research D', email: 'd@bulkres.example', imperiumResearch: ['wrong'] },
  ] });
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.inserted, r.body.skipped, r.body.researchAdded], [2, 2, 1]);
  assert.deepEqual(r.body.errors.map((e) => [e.index, e.name]), [[2, 'Bulk Research C'], [3, 'Bulk Research D']]);
  assert.match(r.body.errors[0].error, /imperiumResearch: .*too long/);
  const a = (await app.sql(`SELECT id FROM db_records WHERE name = 'Bulk Research A'`))[0].id;
  assert.equal((await sup('GET', `/api/research/pool/${a}`)).body.entries[0].content, 'A research');

  r = await sup('POST', '/api/dbrecords', { name: 'Bad Co', imperiumResearch: 42 });
  assert.equal(r.status, 400);
  assert.equal((await app.sql(`SELECT count(*)::int AS n FROM db_records WHERE name = 'Bad Co'`))[0].n, 0);
});
