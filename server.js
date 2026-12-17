const express = require('express');
const path = require('path');
const session = require('express-session');
const PgSession = require('connect-pg-simple')(session);
const { getPool, describeDatabaseUrl } = require('./db');

const authRoutes = require('./routes/auth');
const leadsRoutes = require('./routes/leads');
const usersRoutes = require('./routes/users');
const dbRecordsRoutes = require('./routes/dbrecords');
const dealsRoutes = require('./routes/deals');
const todosRoutes = require('./routes/todos');
const exportRoutes = require('./routes/export');
const aiRoutes = require('./routes/ai');
const demoRoutes = require('./routes/demo');
const planningRoutes = require('./routes/planning');
const researchRoutes = require('./routes/research');
const actor = require('./lib/actor');
const aiOauth = require('./lib/ai/oauth');
const aiMcp = require('./lib/ai/mcp');

const app = express();
const isProd = process.env.NODE_ENV === 'production' || !!process.env.VERCEL;

if (isProd && !process.env.SESSION_SECRET) {
  throw new Error('SESSION_SECRET must be set in production');
}

app.set('trust proxy', 1); // Vercel terminates HTTPS in front of the app
// B2: framing protection on every response (static files on Vercel: vercel.json).
app.use(require('./lib/security-headers').securityHeaders);
// The MCP endpoint parses its own (smaller) bodies; everything else gets JSON
// up to 5 MB (CSV imports) and HTML-form bodies (the AI sign-in pages).
const jsonBody = express.json({ limit: '5mb' });
app.use((req, res, next) => (req.path === '/mcp' ? next() : jsonBody(req, res, next)));
app.use(express.urlencoded({ extended: false, limit: '100kb' }));

// Sessions live in Postgres (table "session"), so logins survive restarts and
// work across Vercel's many short-lived instances.
// If DATABASE_URL can't be read, keep the app up (so /api/health can say
// why) instead of crashing every request with FUNCTION_INVOCATION_FAILED.
let sessionStore;
try {
  sessionStore = new PgSession({ pool: getPool(), tableName: 'session' });
} catch (err) {
  console.error('Session store not started:', err.message);
}

app.use(session({
  store: sessionStore,
  secret: process.env.SESSION_SECRET || 'local-dev-only-secret',
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: isProd,
    maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
  },
}));
// C1: the signed-in user is the actor of every database change this request makes.
app.use(actor.middleware);

// Locally Express serves the front end; on Vercel the public/ folder is
// served directly and only /api/* reaches this app.
app.use(express.static(path.join(__dirname, 'public')));

// Never cache API responses (prevents cross-user data leaking from the
// browser/PWA cache when accounts are switched on one device).
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.set('Pragma', 'no-cache');
  res.set('Expires', '0');
  next();
});
// Health check: says whether settings are present and the database answers.
// Shows no secrets, only yes/no and an error code, so it is safe to share.
app.get('/api/health', async (req, res) => {
  const out = {
    databaseUrl: describeDatabaseUrl(),
    sessionSecretSet: !!process.env.SESSION_SECRET,
    database: 'unknown',
  };
  try {
    const r = await getPool().query('select count(*)::int as users from users');
    out.database = 'ok';
    out.users = r.rows[0].users;
    const s = await getPool().query("select to_regclass('public.session') is not null as ok");
    out.sessionTable = s.rows[0].ok ? 'ok' : 'missing';
  } catch (err) {
    out.database = 'error';
    out.errorCode = err.code || null;
    out.errorMessage = String(err.message || err).replace(/postgres(ql)?:\/\/[^\s]+/g, '[hidden]').slice(0, 200);
  }
  res.status(out.database === 'ok' ? 200 : 500).json(out);
});
app.use('/api/auth', authRoutes);
app.use('/api/leads', leadsRoutes);
app.use('/api/users', usersRoutes);
app.use('/api/dbrecords', dbRecordsRoutes);
app.use('/api/deals', dealsRoutes);
app.use('/api/todos', todosRoutes);
app.use('/api/export', exportRoutes);
app.use('/api/ai', aiRoutes);
app.use('/api/demo', demoRoutes);
app.use('/api/planning', planningRoutes);
app.use('/api/research', researchRoutes);

// AI access (MCP tool specification v1.0): OAuth sign-in and the MCP endpoint.
// The MCP endpoint uses bearer tokens, never the session cookie.
app.use(aiOauth.router);
app.use(aiMcp.router);

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Our own 404, so the framing headers (B2) stay on it too (Express's default
// replaces the Content-Security-Policy).
app.use((req, res) => res.status(404).type('text').send('Not found'));

module.exports = app;

if (require.main === module) {
  const PORT = Number(process.env.PORT || 3001);
  app.listen(PORT, () => console.log(`OperaplexCRM running on http://localhost:${PORT}`));
}
