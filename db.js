// Database layer. One interface, two engines:
//  - DATABASE_URL set  → real PostgreSQL (e.g. Neon, Supabase, Render Postgres) via `pg`
//  - otherwise         → PGlite: full Postgres compiled to WebAssembly, stored in a local folder
//                        (zero setup for running on your own computer and for tests)
// Queries are written with `?` placeholders; they are converted to $1, $2… here.
const crypto = require('crypto');
const path = require('path');

let engine; // { query(text, params) → { rows, rowCount }, transaction(fn), close() }

function toPg(sql) {
  let i = 0;
  return sql.replace(/\?/g, () => '$' + ++i);
}

async function connect() {
  if (engine) return engine;
  if (process.env.DATABASE_URL) {
    const pg = require('pg');
    pg.types.setTypeParser(20, (v) => Number(v));      // bigint (COUNT, SUM) → number
    pg.types.setTypeParser(1700, (v) => Number(v));    // numeric → number
    const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: +process.env.DB_POOL || 5, idleTimeoutMillis: 30000 });
    pool.on('error', (e) => console.error('[db] idle client error', e.message));
    engine = {
      kind: 'postgres',
      query: (text, params) => pool.query(text, params),
      async transaction(fn) {
        const c = await pool.connect();
        try { await c.query('BEGIN'); const r = await fn((t, p) => c.query(t, p)); await c.query('COMMIT'); return r; }
        catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; }
        finally { c.release(); }
      },
      close: () => pool.end(),
    };
  } else {
    if (process.env.NODE_ENV === 'production') {
      console.warn('[db] DATABASE_URL is not set — using the built-in database. It needs ~500 MB of RAM and a persistent disk,\n' +
        '     so it will NOT work on free hosting (e.g. Render free). Set DATABASE_URL to a Postgres connection string (e.g. Neon).');
    }
    const { PGlite } = require('@electric-sql/pglite');
    const dir = process.env.DB_PATH || path.join(require('./lib/paths').DATA_DIR, 'pgdata');
    const lite = new PGlite(dir === 'memory' ? undefined : dir);
    await lite.waitReady;
    engine = {
      kind: 'pglite',
      query: (text, params) => lite.query(text, params).then(r => ({ rows: r.rows, rowCount: r.affectedRows ?? r.rows.length })),
      transaction: (fn) => lite.transaction(tx => fn((t, p) => tx.query(t, p).then(r => ({ rows: r.rows, rowCount: r.affectedRows ?? r.rows.length })))),
      close: () => lite.close(),
    };
  }
  return engine;
}

// Executor helpers bound to either the engine or a transaction
function helpers(exec) {
  const call = (sql, p) => exec(toPg(sql), p.map(v => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v)));
  return {
    q: async (sql, ...p) => (await call(sql, p)).rows,
    one: async (sql, ...p) => (await call(sql, p)).rows[0],
    run: async (sql, ...p) => ({ changes: (await call(sql, p)).rowCount }),
    /** INSERT … returning the new row's id */
    insert: async (sql, ...p) => (await call(sql + ' RETURNING id', p)).rows[0]?.id,
  };
}
const db = helpers((t, p) => engine.query(t, p));
db.tx = (fn) => engine.transaction(exec => fn(helpers(exec)));
db.connect = connect;
db.close = async () => { if (engine) { await engine.close(); engine = null; } };
db.kind = () => engine?.kind;

const NOW = `to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')`; // UTC text timestamps, same format everywhere

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  phone TEXT,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL,
  owner_id INTEGER REFERENCES users(id),
  created_at TEXT DEFAULT ${NOW}
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT DEFAULT ${NOW}
);
CREATE TABLE IF NOT EXISTS properties (
  id SERIAL PRIMARY KEY,
  owner_id INTEGER NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  address TEXT,
  city TEXT,
  upi_id TEXT,
  due_day INTEGER NOT NULL DEFAULT 5,
  auto_invoice INTEGER NOT NULL DEFAULT 1,
  late_fee_type TEXT NOT NULL DEFAULT 'none' CHECK (late_fee_type IN ('none','flat','per_day')),
  late_fee_amount INTEGER NOT NULL DEFAULT 0,
  late_fee_cap INTEGER NOT NULL DEFAULT 0,
  grace_days INTEGER NOT NULL DEFAULT 0,
  electricity_rate DOUBLE PRECISION NOT NULL DEFAULT 0,
  notice_period_days INTEGER NOT NULL DEFAULT 30,
  house_rules TEXT,
  created_at TEXT DEFAULT ${NOW}
);
CREATE TABLE IF NOT EXISTS rooms (
  id SERIAL PRIMARY KEY,
  property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  room_no TEXT NOT NULL,
  capacity INTEGER NOT NULL DEFAULT 1,
  rent INTEGER NOT NULL,
  room_type TEXT DEFAULT 'Non-AC',
  UNIQUE (property_id, room_no)
);
CREATE TABLE IF NOT EXISTS tenancies (
  id SERIAL PRIMARY KEY,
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
  id SERIAL PRIMARY KEY,
  tenancy_id INTEGER NOT NULL REFERENCES tenancies(id),
  month TEXT NOT NULL,
  is_rent INTEGER NOT NULL DEFAULT 1,
  amount INTEGER NOT NULL DEFAULT 0,
  due_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'due' CHECK (status IN ('due','pending_verification','paid')),
  method TEXT,
  payment_ref TEXT,
  paid_at TEXT,
  gateway_order_id TEXT,
  created_at TEXT DEFAULT ${NOW}
);
CREATE UNIQUE INDEX IF NOT EXISTS one_rent_invoice ON invoices (tenancy_id, month) WHERE is_rent = 1;
CREATE INDEX IF NOT EXISTS invoices_tenancy ON invoices (tenancy_id);
CREATE TABLE IF NOT EXISTS invoice_items (
  id SERIAL PRIMARY KEY,
  invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  description TEXT NOT NULL,
  amount INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS items_invoice ON invoice_items (invoice_id);
CREATE TABLE IF NOT EXISTS meter_readings (
  id SERIAL PRIMARY KEY,
  room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  month TEXT NOT NULL,
  prev_reading DOUBLE PRECISION NOT NULL,
  curr_reading DOUBLE PRECISION NOT NULL,
  rate DOUBLE PRECISION NOT NULL,
  amount INTEGER NOT NULL,
  created_at TEXT DEFAULT ${NOW},
  UNIQUE (room_id, month)
);
CREATE TABLE IF NOT EXISTS complaints (
  id SERIAL PRIMARY KEY,
  guest_id INTEGER NOT NULL REFERENCES users(id),
  property_id INTEGER NOT NULL REFERENCES properties(id),
  category TEXT NOT NULL,
  description TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','resolved')),
  owner_note TEXT,
  created_at TEXT DEFAULT ${NOW},
  updated_at TEXT DEFAULT ${NOW}
);
CREATE TABLE IF NOT EXISTS notices (
  id SERIAL PRIMARY KEY,
  property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT DEFAULT ${NOW}
);
CREATE TABLE IF NOT EXISTS documents (
  id SERIAL PRIMARY KEY,
  guest_id INTEGER NOT NULL REFERENCES users(id),
  doc_type TEXT NOT NULL,
  original_name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  content BYTEA NOT NULL,                             -- the file itself, so no separate file storage is needed
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','verified','rejected')),
  note TEXT,
  uploaded_at TEXT DEFAULT ${NOW}
);
CREATE TABLE IF NOT EXISTS menu (
  property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  day INTEGER NOT NULL CHECK (day BETWEEN 0 AND 6),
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
  id SERIAL PRIMARY KEY,
  property_id INTEGER NOT NULL REFERENCES properties(id),
  guest_id INTEGER REFERENCES users(id),
  visitor_name TEXT NOT NULL,
  phone TEXT,
  purpose TEXT,
  expected_on TEXT,
  in_time TEXT,
  out_time TEXT,
  status TEXT NOT NULL DEFAULT 'expected' CHECK (status IN ('expected','in','out','cancelled')),
  created_at TEXT DEFAULT ${NOW}
);
CREATE TABLE IF NOT EXISTS staff (
  id SERIAL PRIMARY KEY,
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
  id SERIAL PRIMARY KEY,
  owner_id INTEGER NOT NULL REFERENCES users(id),
  property_id INTEGER REFERENCES properties(id),
  staff_id INTEGER REFERENCES staff(id),
  category TEXT NOT NULL,
  amount INTEGER NOT NULL,
  date TEXT NOT NULL,
  note TEXT,
  created_at TEXT DEFAULT ${NOW}
);
CREATE TABLE IF NOT EXISTS notifications (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  body TEXT,
  link TEXT,
  dedupe_key TEXT UNIQUE,
  read_at TEXT,
  created_at TEXT DEFAULT ${NOW}
);
CREATE INDEX IF NOT EXISTS notifications_user ON notifications (user_id, id DESC);
`;

// Additive changes, safe to run on every start (existing databases are upgraded in place)
const MIGRATIONS = `
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('owner','guest','staff'));
ALTER TABLE users ADD COLUMN IF NOT EXISTS permissions TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS brand_name TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS brand_color TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS logo BYTEA;
ALTER TABLE users ADD COLUMN IF NOT EXISTS logo_mime TEXT;
ALTER TABLE invoice_items DROP CONSTRAINT IF EXISTS invoice_items_kind_check;
ALTER TABLE invoice_items ADD CONSTRAINT invoice_items_kind_check CHECK (kind IN ('rent','electricity','late_fee','food','advance','other'));
ALTER TABLE properties ADD COLUMN IF NOT EXISTS slug TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS properties_slug ON properties (slug) WHERE slug IS NOT NULL;
ALTER TABLE properties ADD COLUMN IF NOT EXISTS listed INTEGER NOT NULL DEFAULT 0;
ALTER TABLE properties ADD COLUMN IF NOT EXISTS description TEXT;
ALTER TABLE properties ADD COLUMN IF NOT EXISTS amenities TEXT;
ALTER TABLE properties ADD COLUMN IF NOT EXISTS contact_phone TEXT;
ALTER TABLE properties ADD COLUMN IF NOT EXISTS gender TEXT;
ALTER TABLE tenancies ADD COLUMN IF NOT EXISTS agreement_end TEXT;
ALTER TABLE tenancies ADD COLUMN IF NOT EXISTS food_charge INTEGER NOT NULL DEFAULT 0;
ALTER TABLE tenancies ADD COLUMN IF NOT EXISTS signature BYTEA;
ALTER TABLE complaints ADD COLUMN IF NOT EXISTS rating INTEGER;
ALTER TABLE complaints ADD COLUMN IF NOT EXISTS rating_comment TEXT;
ALTER TABLE complaints ADD COLUMN IF NOT EXISTS resolved_at TEXT;
ALTER TABLE staff ADD COLUMN IF NOT EXISTS user_id INTEGER REFERENCES users(id);
ALTER TABLE properties ADD COLUMN IF NOT EXISTS is_sample INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_sample INTEGER NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS property_photos (
  id SERIAL PRIMARY KEY,
  property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  mime TEXT NOT NULL,
  content BYTEA NOT NULL,
  created_at TEXT DEFAULT ${NOW}
);
CREATE TABLE IF NOT EXISTS leads (
  id SERIAL PRIMARY KEY,
  owner_id INTEGER NOT NULL REFERENCES users(id),
  property_id INTEGER REFERENCES properties(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  phone TEXT,
  email TEXT,
  source TEXT NOT NULL DEFAULT 'walk-in',
  room_pref TEXT,
  budget INTEGER,
  move_in_date TEXT,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','contacted','visit','booked','lost')),
  visit_on TEXT,
  guest_id INTEGER REFERENCES users(id),
  created_at TEXT DEFAULT ${NOW},
  updated_at TEXT DEFAULT ${NOW}
);
CREATE INDEX IF NOT EXISTS leads_owner ON leads (owner_id, status);
CREATE TABLE IF NOT EXISTS tasks (
  id SERIAL PRIMARY KEY,
  owner_id INTEGER NOT NULL REFERENCES users(id),
  property_id INTEGER REFERENCES properties(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  details TEXT,
  staff_id INTEGER REFERENCES staff(id) ON DELETE SET NULL,
  complaint_id INTEGER REFERENCES complaints(id) ON DELETE SET NULL,
  due_date TEXT,
  repeat_days INTEGER,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','done')),
  created_at TEXT DEFAULT ${NOW},
  done_at TEXT
);
CREATE INDEX IF NOT EXISTS tasks_owner ON tasks (owner_id, status);
CREATE TABLE IF NOT EXISTS outpasses (
  id SERIAL PRIMARY KEY,
  guest_id INTEGER NOT NULL REFERENCES users(id),
  property_id INTEGER NOT NULL REFERENCES properties(id),
  kind TEXT NOT NULL CHECK (kind IN ('outpass','leave')),
  from_date TEXT NOT NULL,
  to_date TEXT NOT NULL,
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','cancelled')),
  owner_note TEXT,
  created_at TEXT DEFAULT ${NOW},
  decided_at TEXT
);
CREATE TABLE IF NOT EXISTS attendance (
  guest_id INTEGER NOT NULL REFERENCES users(id),
  date TEXT NOT NULL,
  property_id INTEGER NOT NULL REFERENCES properties(id),
  status TEXT NOT NULL CHECK (status IN ('present','absent','leave')),
  marked_at TEXT DEFAULT ${NOW},
  PRIMARY KEY (guest_id, date)
);
CREATE TABLE IF NOT EXISTS feedback (
  id SERIAL PRIMARY KEY,
  guest_id INTEGER NOT NULL REFERENCES users(id),
  property_id INTEGER NOT NULL REFERENCES properties(id),
  month TEXT NOT NULL,
  overall INTEGER NOT NULL CHECK (overall BETWEEN 1 AND 5),
  food INTEGER CHECK (food BETWEEN 1 AND 5),
  cleanliness INTEGER CHECK (cleanliness BETWEEN 1 AND 5),
  staff INTEGER CHECK (staff BETWEEN 1 AND 5),
  wifi INTEGER CHECK (wifi BETWEEN 1 AND 5),
  comment TEXT,
  created_at TEXT DEFAULT ${NOW},
  UNIQUE (guest_id, month)
);
CREATE TABLE IF NOT EXISTS password_resets (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT DEFAULT ${NOW}
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id);
`;

async function init() {
  const e = await connect();
  await e.query(`SELECT pg_advisory_lock(7428301)`, []).catch(() => {}); // only one instance migrates at a time
  try {
    for (const stmt of (SCHEMA + ';' + MIGRATIONS).split(';').map(s => s.trim()).filter(Boolean)) await e.query(stmt, []);
  } finally { await e.query(`SELECT pg_advisory_unlock(7428301)`, []).catch(() => {}); }
}

function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return salt + ':' + crypto.scryptSync(pw, salt, 64).toString('hex');
}
function verifyPassword(pw, stored) {
  const [salt, hash] = String(stored).split(':');
  const expected = Buffer.from(hash || '', 'hex');
  if (expected.length !== 64) return false;            // disabled / malformed password
  return crypto.timingSafeEqual(crypto.scryptSync(pw, salt, 64), expected);
}

module.exports = { db, init, NOW, hashPassword, verifyPassword };
