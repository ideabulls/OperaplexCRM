// Phase 1.1 C1: who is making the current change. Set once per request (the
// signed-in user, source "app") and read by the data layer, which passes it
// to the audit trigger through transaction settings (operaplex.actor_*).
// AsyncLocalStorage keeps concurrent requests apart.

const { AsyncLocalStorage } = require('async_hooks');

const store = new AsyncLocalStorage();
const SOURCES = new Set(['app', 'ai', 'system', 'sql']);

function current() {
  return store.getStore() || null;
}

// Runs fn with the given actor { userId, source, connectionId }.
function runAs(actor, fn) {
  return store.run(clean(actor), fn);
}

// Express middleware: the signed-in user (if any) is the actor of the request.
function middleware(req, res, next) {
  const userId = req.session && req.session.userId;
  store.run(clean({ userId, source: 'app' }), next);
}

function clean(a) {
  const n = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 ? String(Number(v)) : '');
  return {
    userId: n(a && a.userId),
    connectionId: n(a && a.connectionId),
    source: a && SOURCES.has(a.source) ? a.source : 'sql',
  };
}

// The statement that sets the actor for the rest of the transaction. Values
// are cleaned above (digits or a fixed word), so they are safe to inline.
function setSql(a) {
  const x = a || clean(null);
  return `SELECT set_config('operaplex.actor_user_id', '${x.userId}', true), ` +
    `set_config('operaplex.actor_connection_id', '${x.connectionId}', true), ` +
    `set_config('operaplex.actor_source', '${x.source}', true)`;
}

module.exports = { current, runAs, middleware, setSql, clean };
