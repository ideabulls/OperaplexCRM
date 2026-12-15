// Shared set-up for integration test files: the app plus OAuth connections,
// made on first use and reused within the file.

const { startApp } = require('./server');
const { connect } = require('./oauth');

async function setup() {
  const app = await startApp();
  const cache = {};
  const conn = async (who, opts = {}) => {
    const key = who + (opts.contacts ? '+contacts' : '');
    if (!cache[key]) cache[key] = await connect(app.base, who, opts);
    return cache[key];
  };
  return { ...app, conn };
}

// Runs a tool directly, as a given user, the way /mcp does (input check, then
// a read-only transaction). Used for non-admin row visibility: the sign-in
// page never lets a non-admin connect, but the tools must still hide rows.
function runner(pool, { userId, isAdmin = false, contacts = false }) {
  const { TOOL_MAP } = require('../../lib/ai/tools');
  const { validate } = require('../../lib/ai/schema');
  return async (name, args) => {
    const tool = TOOL_MAP[name];
    const client = await pool.connect();
    try {
      await client.query('BEGIN READ ONLY');
      const ctx = { userId, isAdmin, contacts, team: isAdmin, q: async (s, v) => (await client.query(s, v)).rows };
      return await tool.run(ctx, validate(tool.inputSchema, args));
    } finally {
      await client.query('ROLLBACK').catch(() => {});
      client.release();
    }
  };
}

module.exports = { setup, runner };
