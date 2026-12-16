// lib/actor.js: the actor passed to the audit trigger is always clean.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const actor = require('../../lib/actor');

test('clean keeps positive whole ids and known sources only', () => {
  assert.deepEqual(actor.clean({ userId: 3, connectionId: '7', source: 'ai' }), { userId: '3', connectionId: '7', source: 'ai' });
  assert.deepEqual(actor.clean({ userId: "1'; drop table users;--", source: 'root' }), { userId: '', connectionId: '', source: 'sql' });
  assert.deepEqual(actor.clean(null), { userId: '', connectionId: '', source: 'sql' });
  assert.equal(actor.clean({ userId: -4 }).userId, '');
});

test('setSql only ever inlines digits and a fixed word', () => {
  const s = actor.setSql(actor.clean({ userId: '5x', source: 'app' }));
  assert.match(s, /operaplex\.actor_user_id', '', true/);
  assert.match(s, /operaplex\.actor_source', 'app', true/);
});

test('runAs scopes the actor to the callback only', async () => {
  assert.equal(actor.current(), null);
  await actor.runAs({ userId: 2, source: 'system' }, async () => {
    await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual(actor.current(), { userId: '2', connectionId: '', source: 'system' });
  });
  assert.equal(actor.current(), null);
});
