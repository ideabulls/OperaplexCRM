const initSqlJs = require('sql.js');
const bcrypt    = require('bcryptjs');
const fs        = require('fs');
const path      = require('path');

const DB_PATH = path.join(__dirname, '..', 'crm.db');

let db = null;

// ── sql.js helpers: wrap in synchronous-style API ────────────────────────────
// sql.js is synchronous after init; we just need the async init once.
let _ready = null;

async function getDb() {
  if (db) return db;
  if (_ready) return _ready;
  _ready = initSqlJs().then(SQL => {
    if (fs.existsSync(DB_PATH)) {
      const buf = fs.readFileSync(DB_PATH);
      db = new SQL.Database(buf);
    } else {
      db = new SQL.Database();
    }
    // Patch: expose prepare/run/get/all in better-sqlite3 style
    patchDb(db);
    return db;
  });
  return _ready;
}

// Save DB to disk after every write
function persist() {
  const data = db.export();
  fs.writeFileSync(DB_PATH, Buffer.from(data));
}

// Wrap sql.js into a synchronous-friendly interface
function patchDb(d) {
  // Read the live last_insert_rowid (valid until the next db.export())
  const liveRowId = () => {
    const res = d.exec('SELECT last_insert_rowid() as id');
    return (res.length && res[0].values.length) ? res[0].values[0][0] : 0;
  };
  // run: execute SQL (INSERT/UPDATE/DELETE/CREATE)
  d.exec2 = (sql, params) => {
    d.run(sql, params || []);
    // Capture rowid BEFORE persist() — db.export() resets last_insert_rowid to 0
    d._lastId = liveRowId();
    persist();
  };
  // get: return first row as object
  d.get2 = (sql, params) => {
    const res = d.exec(sql, params || []);
    if (!res.length || !res[0].values.length) return undefined;
    return rowToObj(res[0].columns, res[0].values[0]);
  };
  // all: return all rows as objects
  d.all2 = (sql, params) => {
    const res = d.exec(sql, params || []);
    if (!res.length) return [];
    return res[0].values.map(v => rowToObj(res[0].columns, v));
  };
  // lastInsertRowid after a run.
  // After exec2(), the live value is 0 (export reset it) so fall back to the captured id.
  // After a raw d.run() (e.g. during seeding) the live value is still valid.
  d.insertId = () => liveRowId() || d._lastId || 0;
}

function rowToObj(cols, vals) {
  const obj = {};
  cols.forEach((c, i) => obj[c] = vals[i]);
  return obj;
}

// ── Schema ───────────────────────────────────────────────────────────────────
const SCHEMA = `
CREATE TABLE IF NOT EXISTS roles (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL UNIQUE,
  description TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS users (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  username   TEXT NOT NULL UNIQUE,
  full_name  TEXT NOT NULL,
  email      TEXT NOT NULL UNIQUE,
  password   TEXT NOT NULL,
  initials   TEXT NOT NULL DEFAULT '',
  is_active  INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS user_roles (
  user_id INTEGER NOT NULL REFERENCES users(id),
  role_id INTEGER NOT NULL REFERENCES roles(id),
  PRIMARY KEY (user_id, role_id)
);
CREATE TABLE IF NOT EXISTS leads (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL,
  email      TEXT DEFAULT '',
  phone      TEXT DEFAULT '',
  source     TEXT DEFAULT 'Other',
  temp       TEXT NOT NULL DEFAULT 'Cold',
  status     TEXT NOT NULL DEFAULT 'Contacted',
  product    TEXT DEFAULT '',
  notes      TEXT DEFAULT '',
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS lead_owners (
  lead_id INTEGER NOT NULL REFERENCES leads(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  PRIMARY KEY (lead_id, user_id)
);
CREATE TABLE IF NOT EXISTS lead_actions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  lead_id     INTEGER NOT NULL REFERENCES leads(id),
  action_type TEXT NOT NULL,
  description TEXT NOT NULL,
  next_action TEXT DEFAULT '',
  done_by     INTEGER,
  action_date TEXT NOT NULL DEFAULT (datetime('now')),
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS lead_responses (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  lead_id        INTEGER NOT NULL REFERENCES leads(id),
  summary        TEXT NOT NULL,
  counter_action TEXT DEFAULT '',
  response_date  TEXT NOT NULL DEFAULT (datetime('now')),
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS db_records (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  name           TEXT NOT NULL,
  email          TEXT DEFAULT '',
  phone          TEXT DEFAULT '',
  industry       TEXT DEFAULT '',
  contact_person TEXT DEFAULT '',
  designation    TEXT DEFAULT '',
  notes          TEXT DEFAULT '',
  added_by       INTEGER,
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS deals (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  lead_id        INTEGER NOT NULL REFERENCES leads(id),
  title          TEXT DEFAULT '',
  product        TEXT DEFAULT '',
  value          REAL NOT NULL DEFAULT 0,
  currency       TEXT NOT NULL DEFAULT 'USD',
  stage          TEXT NOT NULL DEFAULT 'Quoted',
  payment_status TEXT NOT NULL DEFAULT 'Unpaid',
  amount_paid    REAL NOT NULL DEFAULT 0,
  deal_date      TEXT NOT NULL DEFAULT (datetime('now')),
  created_by     INTEGER,
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS deal_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  deal_id     INTEGER NOT NULL REFERENCES deals(id),
  event_type  TEXT NOT NULL,
  detail      TEXT DEFAULT '',
  done_by     INTEGER,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS todos (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  title        TEXT NOT NULL,
  lead_id      INTEGER,
  deal_id      INTEGER,
  user_id      INTEGER NOT NULL,
  due_date     TEXT,
  priority     TEXT NOT NULL DEFAULT 'Normal',
  done         INTEGER NOT NULL DEFAULT 0,
  created_by   INTEGER,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  completed_at TEXT
);
`;

// ── Init ─────────────────────────────────────────────────────────────────────
async function initDb() {
  const d = await getDb();
  d.run(SCHEMA);
  persist();

  // ── Migrations: add new columns to pre-existing databases ──────────────────
  ensureColumn(d, 'leads',      'product',        "TEXT DEFAULT ''");
  ensureColumn(d, 'db_records', 'contact_person', "TEXT DEFAULT ''");
  ensureColumn(d, 'db_records', 'designation',    "TEXT DEFAULT ''");
  persist();

  // Seed roles
  const roles = [
  ['Superadmin', 'Full system access including user management'],
  ['Admin', 'Administrative access including user management and password resets'],
  ['CRM Executive', 'Manage own/assigned leads'],
  ['Presales', 'View and act on assigned leads'],
  ['Tech Lead', 'Technical stakeholder on assigned leads'],
  ['Account Manager', 'Account ownership and lead actions'],
  ['Lead Collector', 'Add new leads from external sources'],
  ['Database Collector', 'Add records to the database pool'],
  ['Project Lead', 'Project-level stakeholder on assigned leads'],
];

  roles.forEach(([name, desc]) =>
    d.run(`INSERT OR IGNORE INTO roles (name, description) VALUES (?,?)`, [name, desc])
  );
  persist();

  // Seed users (once)
  const userCount = d.get2('SELECT COUNT(*) as c FROM users').c;
  if (userCount === 0) {
    seedUsers(d);
    seedLeads(d);
    seedDbRecords(d);
    seedDeals(d);
    seedTodos(d);
    persist();
    console.log('✅ Seeded users, leads, and database records');
  }

  console.log('✅ Database ready');
  return d;
}

function getRole(d, name) {
  return d.get2('SELECT id FROM roles WHERE name = ?', [name])?.id;
}

// Add a column to a table only if it does not already exist (safe migration)
function ensureColumn(d, table, col, decl) {
  const cols = d.all2(`PRAGMA table_info(${table})`);
  if (!cols.some(c => c.name === col)) {
    d.run(`ALTER TABLE ${table} ADD COLUMN ${col} ${decl}`);
  }
}

function seedUsers(d) {
  const users = [
    { username:'superadmin', fullName:'Super Admin',    email:'admin@nexuscrm.com', password:'admin123', initials:'SA', roles:['Superadmin','CRM Executive'] },
    { username:'john',       fullName:'John Martinez',  email:'john@nexuscrm.com',  password:'john123',  initials:'JM', roles:['CRM Executive'] },
    { username:'sarah',      fullName:'Sarah Chen',     email:'sarah@nexuscrm.com', password:'sarah123', initials:'SC', roles:['Presales','Account Manager'] },
    { username:'mike',       fullName:'Mike Thompson',  email:'mike@nexuscrm.com',  password:'mike123',  initials:'MT', roles:['Tech Lead','Project Lead'] },
    { username:'emma',       fullName:'Emma Wilson',    email:'emma@nexuscrm.com',  password:'emma123',  initials:'EW', roles:['Account Manager'] },
    { username:'david',      fullName:'David Park',     email:'david@nexuscrm.com', password:'david123', initials:'DP', roles:['Lead Collector'] },
    { username:'lisa',       fullName:'Lisa Nguyen',    email:'lisa@nexuscrm.com',  password:'lisa123',  initials:'LN', roles:['Database Collector'] },
  ];
  users.forEach(u => {
    const hash = bcrypt.hashSync(u.password, 10);
    d.run(`INSERT INTO users (username,full_name,email,password,initials) VALUES (?,?,?,?,?)`,
      [u.username, u.fullName, u.email, hash, u.initials]);
    const uid = d.insertId();
    u.roles.forEach(rName => {
      const rid = getRole(d, rName);
      if (rid) d.run(`INSERT OR IGNORE INTO user_roles VALUES (?,?)`, [uid, rid]);
    });
  });
}

function daysAgo(n) {
  return new Date(Date.now() - n * 86400000).toISOString();
}

function seedLeads(d) {
  const insLead = (name,email,phone,source,temp,status,product,notes,createdBy,createdAt) => {
    d.run(`INSERT INTO leads (name,email,phone,source,temp,status,product,notes,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      [name,email,phone,source,temp,status,product,notes,createdBy,createdAt,createdAt]);
    return d.insertId();
  };
  const insOwner  = (lid,uid) => d.run(`INSERT OR IGNORE INTO lead_owners VALUES (?,?)`, [lid,uid]);
  const insAction = (lid,type,desc,next,by,date) =>
    d.run(`INSERT INTO lead_actions (lead_id,action_type,description,next_action,done_by,action_date) VALUES (?,?,?,?,?,?)`,
      [lid,type,desc,next,by,date]);
  const insResp   = (lid,sum,counter,date) =>
    d.run(`INSERT INTO lead_responses (lead_id,summary,counter_action,response_date) VALUES (?,?,?,?)`,
      [lid,sum,counter,date]);

  // Lead 1 — Acme Corporation
  let lid = insLead('Acme Corporation','contact@acme.com','+1-555-0101','Cold Call','Hot','Progressing','CRM Software','Large enterprise deal, potential 5-year contract',2,daysAgo(15));
  insOwner(lid,2); insOwner(lid,3);
  insAction(lid,'Called','Initial outreach call. Very receptive, asked for proposal.','Send proposal by next week',2,daysAgo(14));
  insAction(lid,'Proposal Sent','Sent detailed proposal with pricing tiers.','Follow up in 3 days',3,daysAgo(10));
  insAction(lid,'Meeting','Demo meeting with CTO and procurement team. Very positive feedback.','Address technical questions',2,daysAgo(7));
  insResp(lid,'Client reviewed proposal, wants to discuss pricing on Tier 2.','Prepare revised pricing sheet',daysAgo(9));

  // Lead 2 — Brightwave Solutions
  lid = insLead('Brightwave Solutions','ceo@brightwave.io','+1-555-0202','Referral','Warm','Qualified','Cloud Hosting','Mid-size company, referred by existing client TechBase.',2,daysAgo(20));
  insOwner(lid,2); insOwner(lid,5);
  insAction(lid,'Emailed','Introduction email with company brochure.','Schedule discovery call',5,daysAgo(18));
  insAction(lid,'Called','Discovery call – identified key pain points in current workflow.','Send tailored solution doc',2,daysAgo(12));
  insResp(lid,'Very interested. Asked for case studies from similar industry.','Share 2 relevant case studies',daysAgo(11));

  // Lead 3 — Nexon Retail Group
  lid = insLead('Nexon Retail Group','ops@nexonretail.com','+1-555-0303','Cold Email','Cold','Contacted','Data Analytics','Retail chain, early stage outreach.',6,daysAgo(5));
  insOwner(lid,6);
  insAction(lid,'Emailed','Cold email campaign – sent intro and value prop.','Follow up if no reply in 3 days',6,daysAgo(5));

  // Lead 4 — PinnacleTech Ltd
  lid = insLead('PinnacleTech Ltd','bd@pinnacletech.co','+1-555-0404','Website','Hot','Quoted','CRM Software','Inbound lead from website demo request. High urgency.',2,daysAgo(30));
  insOwner(lid,2); insOwner(lid,3); insOwner(lid,4);
  insAction(lid,'Called','Rapid response call. Very urgent need, Q4 deadline.','Schedule technical deep-dive',2,daysAgo(28));
  insAction(lid,'Demo','Full product demo with technical team.','Submit formal quotation',4,daysAgo(25));
  insAction(lid,'Proposal Sent','Formal quotation submitted – Q4 enterprise package.','Await board approval',3,daysAgo(20));
  insResp(lid,'Board reviewing. Minor concern on SLA terms.','Prepare SLA addendum',daysAgo(18));
  insResp(lid,'Board approved in principle. Legal review underway.','Loop in legal team',daysAgo(3));

  // Lead 5 — Sunrise Media Co.
  lid = insLead('Sunrise Media Co.','hello@sunrisemedia.net','+1-555-0505','Event','Warm','Lost','Mobile App Development','Met at TechSummit 2024. Lost to competitor on price.',5,daysAgo(60));
  insOwner(lid,5);
  insAction(lid,'Meeting','Event networking meeting – exchanged details.','Follow up email',5,daysAgo(58));
  insAction(lid,'Proposal Sent','Sent competitive proposal.','Follow up call',5,daysAgo(50));
  insResp(lid,'Went with a competitor – budget constraint and existing relationship.','Mark for revisit in 6 months',daysAgo(45));
}

function seedDbRecords(d) {
  const ins = (name,email,phone,industry,contact,designation,notes,addedBy) =>
    d.run(`INSERT INTO db_records (name,email,phone,industry,contact_person,designation,notes,added_by) VALUES (?,?,?,?,?,?,?,?)`,
      [name,email,phone,industry,contact,designation,notes,addedBy]);
  ins('Horizon Logistics',    'info@horizonlog.com',      '+1-555-1001','Logistics',     'Raj Mehta',    'Procurement Head',     'Found via LinkedIn prospecting.',7);
  ins('Vertex Analytics',     'sales@vertexai.com',       '+1-555-1002','Analytics/AI',  'Priya Sharma', 'VP Sales',             'Conference contact from DataWorld 2024.',7);
  ins('BluePeak Manufacturing','procurement@bluepeak.com', '+1-555-1003','Manufacturing','Daniel Cruz',  'Operations Manager',   'From industry directory scrape.',6);
}

function seedDeals(d) {
  // Lead ids are 1..5 in seed order. Demonstrates reuse, multi-currency,
  // every stage, and partial / full payment.
  const ins = (leadId, product, value, currency, stage, pay, paid, by, ago) => {
    d.run(`INSERT INTO deals (lead_id, product, value, currency, stage, payment_status, amount_paid, deal_date, created_by, created_at, updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      [leadId, product, value, currency, stage, pay, paid, daysAgo(ago), by, daysAgo(ago), daysAgo(ago)]);
    return d.insertId();
  };
  const ev = (dealId, type, detail, by, ago) =>
    d.run(`INSERT INTO deal_events (deal_id, event_type, detail, done_by, created_at) VALUES (?,?,?,?,?)`,
      [dealId, type, detail, by, daysAgo(ago)]);

  let id;
  // Lead 1 (Acme – CRM Software) — reused for TWO deals
  id = ins(1, 'CRM Software', 120000, 'USD', 'Negotiated', 'Unpaid', 0, 2, 8);
  ev(id,'Created','Deal created — Quoted · USD 120,000',2,8);
  ev(id,'Stage','Stage changed: Quoted → Negotiated',2,5);

  id = ins(1, 'CRM Software – Add-on', 9500000, 'NGN', 'Invoiced', 'Partially Paid', 4000000, 2, 3);
  ev(id,'Created','Deal created — Quoted · NGN 9,500,000',2,3);
  ev(id,'Stage','Stage changed: Quoted → Invoiced (invoice raised)',2,2);
  ev(id,'Payment','Payment recorded: collected NGN 4,000,000 — Partially Paid (42%)',2,1);

  // Lead 2 (Brightwave – Cloud Hosting)
  id = ins(2, 'Cloud Hosting', 30000, 'EUR', 'Quoted', 'Unpaid', 0, 2, 6);
  ev(id,'Created','Deal created — Quoted · EUR 30,000',2,6);

  // Lead 4 (PinnacleTech – CRM Software)
  id = ins(4, 'CRM Software', 1800000, 'INR', 'Invoice Paid', 'Fully Paid', 1800000, 2, 12);
  ev(id,'Created','Deal created — Quoted · INR 1,800,000',2,12);
  ev(id,'Stage','Stage changed: Quoted → Negotiated',2,10);
  ev(id,'Stage','Stage changed: Negotiated → Invoiced (invoice raised)',2,7);
  ev(id,'Payment','Payment recorded: collected INR 1,800,000 — Fully Paid (100%)',3,2);
  ev(id,'Stage','Stage changed: Invoiced → Invoice Paid',3,2);

  // Lead 4 second deal (reuse)
  id = ins(4, 'Consulting Services', 75000, 'USD', 'Invoiced', 'Partially Paid', 25000, 3, 4);
  ev(id,'Created','Deal created — Quoted · USD 75,000',3,4);
  ev(id,'Stage','Stage changed: Quoted → Invoiced (invoice raised)',3,3);
  ev(id,'Payment','Payment recorded: collected USD 25,000 — Partially Paid (33%)',3,1);
}

function seedTodos(d) {
  // due offset in days: negative = overdue, 0 = today, positive = upcoming
  const dateOff = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
  const ins = (title, leadId, dealId, userId, dueOff, priority, done) =>
    d.run(`INSERT INTO todos (title, lead_id, deal_id, user_id, due_date, priority, done, created_by, created_at, completed_at)
           VALUES (?,?,?,?,?,?,?,?,?,?)`,
      [title, leadId, dealId, userId, dueOff===null?null:dateOff(dueOff), priority, done?1:0, userId,
       daysAgo(2), done ? daysAgo(1) : null]);

  // John (2)
  ins('Call Acme CTO about pricing tier 2', 1, null, 2, 0,  'High',   false);
  ins('Send revised quotation to PinnacleTech', 4, null, 2, -1, 'High', false);
  ins('Prepare NGN add-on invoice follow-up', 1, 2, 2, 1,  'Normal', false);
  ins('Update CRM notes after Acme demo', 1, null, 2, null, 'Low',   true);
  // Sarah (3)
  ins('Share 2 case studies with Brightwave', 2, null, 3, 0,  'Normal', false);
  ins('Collect balance payment on Consulting deal', 4, 5, 3, 2, 'High', false);
  // Mike (4)
  ins('Technical deep-dive prep for PinnacleTech', 4, null, 4, 0, 'Normal', false);
  ins('Review SLA addendum', 4, null, 4, 3, 'Low', false);
  // Emma (5)
  ins('Schedule discovery call with Brightwave', 2, null, 5, -2, 'Normal', false);
}

module.exports = { getDb, initDb };