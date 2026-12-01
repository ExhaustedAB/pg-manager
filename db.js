const { DatabaseSync } = require('node:sqlite');
const crypto = require('crypto');

const { DB_PATH } = require('./lib/paths');
const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');

// Detect a database created by the first version (no invoice line items) and refuse clearly.
const oldInvoices = db.prepare(`SELECT name FROM pragma_table_info('invoices')`).all().map(c => c.name);
if (oldInvoices.length && !oldInvoices.includes('is_rent')) {
  console.error('pg.db was created by an older version of PG Manager. Delete pg.db (demo data only) and restart.');
  process.exit(1);
}

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  phone TEXT,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner','guest')),
  owner_id INTEGER REFERENCES users(id),
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS properties (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id INTEGER NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  address TEXT,
  city TEXT,
  upi_id TEXT,
  due_day INTEGER NOT NULL DEFAULT 5,
  auto_invoice INTEGER NOT NULL DEFAULT 1,          -- create rent invoices automatically on the 1st
  late_fee_type TEXT NOT NULL DEFAULT 'none' CHECK (late_fee_type IN ('none','flat','per_day')),
  late_fee_amount INTEGER NOT NULL DEFAULT 0,
  late_fee_cap INTEGER NOT NULL DEFAULT 0,          -- 0 = no cap (per_day only)
  grace_days INTEGER NOT NULL DEFAULT 0,
  electricity_rate REAL NOT NULL DEFAULT 0,         -- ₹ per unit
  notice_period_days INTEGER NOT NULL DEFAULT 30,
  house_rules TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS rooms (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  room_no TEXT NOT NULL,
  capacity INTEGER NOT NULL DEFAULT 1,
  rent INTEGER NOT NULL,
  room_type TEXT DEFAULT 'Non-AC',
  UNIQUE (property_id, room_no)
);
CREATE TABLE IF NOT EXISTS tenancies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guest_id INTEGER NOT NULL REFERENCES users(id),
  room_id INTEGER NOT NULL REFERENCES rooms(id),
  start_date TEXT NOT NULL,
  end_date TEXT,
  rent INTEGER NOT NULL,
  deposit INTEGER DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','ended')),
  notice_given_on TEXT,
  planned_exit_date TEXT,
  agreement_accepted_at TEXT,
  agreement_signed_name TEXT,
  agreement_ip TEXT,
  deposit_deductions INTEGER,
  deduction_note TEXT,
  dues_adjusted INTEGER,
  deposit_refund INTEGER,
  refund_method TEXT,
  refund_ref TEXT
);
CREATE TABLE IF NOT EXISTS invoices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenancy_id INTEGER NOT NULL REFERENCES tenancies(id),
  month TEXT NOT NULL,
  is_rent INTEGER NOT NULL DEFAULT 1,               -- 0 = supplementary bill (charges added after rent was paid)
  amount INTEGER NOT NULL DEFAULT 0,                -- always = SUM(invoice_items.amount)
  due_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'due' CHECK (status IN ('due','pending_verification','paid')),
  method TEXT,
  payment_ref TEXT,
  paid_at TEXT,
  gateway_order_id TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS one_rent_invoice ON invoices (tenancy_id, month) WHERE is_rent = 1;
CREATE TABLE IF NOT EXISTS invoice_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('rent','electricity','late_fee','other')),
  description TEXT NOT NULL,
  amount INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS meter_readings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  month TEXT NOT NULL,
  prev_reading REAL NOT NULL,
  curr_reading REAL NOT NULL,
  rate REAL NOT NULL,
  amount INTEGER NOT NULL,
  created_at TEXT DEFAULT (datetime('now')),
  UNIQUE (room_id, month)
);
CREATE TABLE IF NOT EXISTS complaints (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guest_id INTEGER NOT NULL REFERENCES users(id),
  property_id INTEGER NOT NULL REFERENCES properties(id),
  category TEXT NOT NULL,
  description TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','resolved')),
  owner_note TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS notices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guest_id INTEGER NOT NULL REFERENCES users(id),
  doc_type TEXT NOT NULL,
  original_name TEXT NOT NULL,
  stored_name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','verified','rejected')),
  note TEXT,
  uploaded_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS menu (
  property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  day INTEGER NOT NULL CHECK (day BETWEEN 0 AND 6),  -- 0 = Sunday
  meal TEXT NOT NULL CHECK (meal IN ('breakfast','lunch','dinner')),
  items TEXT NOT NULL,
  PRIMARY KEY (property_id, day, meal)
);
CREATE TABLE IF NOT EXISTS meal_skips (
  guest_id INTEGER NOT NULL REFERENCES users(id),
  date TEXT NOT NULL,
  meal TEXT NOT NULL CHECK (meal IN ('breakfast','lunch','dinner')),
  PRIMARY KEY (guest_id, date, meal)
);
CREATE TABLE IF NOT EXISTS visitors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  property_id INTEGER NOT NULL REFERENCES properties(id),
  guest_id INTEGER REFERENCES users(id),
  visitor_name TEXT NOT NULL,
  phone TEXT,
  purpose TEXT,
  expected_on TEXT,
  in_time TEXT,
  out_time TEXT,
  status TEXT NOT NULL DEFAULT 'expected' CHECK (status IN ('expected','in','out','cancelled')),
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS staff (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id INTEGER NOT NULL REFERENCES users(id),
  property_id INTEGER REFERENCES properties(id),
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  phone TEXT,
  salary INTEGER NOT NULL DEFAULT 0,
  joined_on TEXT,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS expenses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id INTEGER NOT NULL REFERENCES users(id),
  property_id INTEGER REFERENCES properties(id),
  staff_id INTEGER REFERENCES staff(id),
  category TEXT NOT NULL,
  amount INTEGER NOT NULL,
  date TEXT NOT NULL,
  note TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  body TEXT,
  link TEXT,
  dedupe_key TEXT UNIQUE,
  read_at TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
`);

function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return salt + ':' + crypto.scryptSync(pw, salt, 64).toString('hex');
}
function verifyPassword(pw, stored) {
  const [salt, hash] = stored.split(':');
  const test = crypto.scryptSync(pw, salt, 64);
  return crypto.timingSafeEqual(test, Buffer.from(hash, 'hex'));
}

module.exports = { db, hashPassword, verifyPassword };
