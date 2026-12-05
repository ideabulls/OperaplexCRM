const express = require('express');
const path = require('path');
const session = require('express-session');

// Import routes
const authRoutes = require('./routes/auth');
const leadsRoutes = require('./routes/leads');
const usersRoutes = require('./routes/users');
const dbRecordsRoutes = require('./routes/dbrecords');
const dealsRoutes = require('./routes/deals');
const todosRoutes = require('./routes/todos');

// Import DB initializer
const { initDb } = require('./db/init');

const app = express();
const PORT = 3001;

// Middleware
app.use(express.json());

// ✅ Session setup (fixed)
app.use(session({
  secret: 'super-secret-key',
  resave: false,
  saveUninitialized: false
}));

// Serve frontend
app.use(express.static(path.join(__dirname, 'public')));

// API routes — never cache API responses (prevents cross-user data leaking
// from the browser/PWA HTTP cache when accounts are switched on one device)
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.set('Pragma', 'no-cache');
  res.set('Expires', '0');
  next();
});
app.use('/api/auth', authRoutes);
app.use('/api/leads', leadsRoutes);
app.use('/api/users', usersRoutes);
app.use('/api/dbrecords', dbRecordsRoutes);
app.use('/api/deals', dealsRoutes);
app.use('/api/todos', todosRoutes);

// Default route
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Start server
initDb().then(() => {
  app.listen(PORT, () => {
    console.log(`✅ Server running on http://localhost:${PORT}`);
  });
}).catch(err => {
  console.error('❌ Failed to start server:', err);
});