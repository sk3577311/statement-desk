'use strict';
const { Pool, types } = require('pg');

// BIGINT (timestamps in ms, COUNT(*)) as JS numbers. Safe: values stay far below 2^53.
types.setTypeParser(20, v => (v === null ? null : Number(v)));

/* Versioned migrations. Append new entries; never edit one that has shipped. */
const MIGRATIONS = [
  { id: 1, name: 'initial schema', sql: `
CREATE EXTENSION IF NOT EXISTS citext;
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email CITEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  email_verified_at BIGINT,
  mfa_secret_enc TEXT,
  mfa_pending_enc TEXT,
  mfa_enabled_at BIGINT,
  totp_last_counter BIGINT,
  failed_logins INTEGER NOT NULL DEFAULT 0,
  locked_until BIGINT,
  disabled_at BIGINT,
  password_changed_at BIGINT,
  created_at BIGINT NOT NULL
);
CREATE TABLE workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('personal','firm')),
  plan TEXT NOT NULL DEFAULT 'free',
  sub_status TEXT,
  razorpay_sub_id TEXT UNIQUE,
  pending_plan TEXT,
  current_period_end BIGINT,
  sub_event_at BIGINT,
  suspended_at BIGINT,
  created_at BIGINT NOT NULL
);
CREATE TABLE memberships (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner','admin','member','viewer')),
  created_at BIGINT NOT NULL,
  PRIMARY KEY (workspace_id, user_id)
);
CREATE INDEX memberships_user ON memberships(user_id);
CREATE TABLE invites (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  email CITEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','member','viewer')),
  token_hash TEXT NOT NULL UNIQUE,
  invited_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  expires_at BIGINT NOT NULL,
  accepted_at BIGINT,
  created_at BIGINT NOT NULL
);
CREATE INDEX invites_ws ON invites(workspace_id);
CREATE TABLE books (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  contact_email TEXT,
  contact_phone TEXT,
  notes TEXT,
  created_at BIGINT NOT NULL,
  archived_at BIGINT
);
CREATE INDEX books_ws ON books(workspace_id);
CREATE TABLE book_assignments (
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (book_id, user_id)
);
CREATE INDEX book_assignments_user ON book_assignments(user_id);
CREATE TABLE book_months (
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  month TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('awaiting','received','in_review','done')),
  note TEXT,
  updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (book_id, month)
);
CREATE TABLE book_rules (
  book_id TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
  doc TEXT NOT NULL,
  version INTEGER NOT NULL,
  updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  updated_at BIGINT NOT NULL
);
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  public_id TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf TEXT NOT NULL,
  mfa_passed INTEGER NOT NULL DEFAULT 0,
  mfa_attempts INTEGER NOT NULL DEFAULT 0,
  created_at BIGINT NOT NULL,
  last_seen_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  ip TEXT,
  user_agent TEXT
);
CREATE INDEX sessions_user ON sessions(user_id);
CREATE TABLE tokens (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK (purpose IN ('verify','reset')),
  expires_at BIGINT NOT NULL,
  used_at BIGINT,
  created_at BIGINT NOT NULL
);
CREATE TABLE recovery_codes (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  used_at BIGINT,
  PRIMARY KEY (user_id, code_hash)
);
CREATE TABLE audit_log (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id TEXT,
  user_id TEXT,
  action TEXT NOT NULL,
  target TEXT,
  meta TEXT,
  ip TEXT,
  created_at BIGINT NOT NULL
);
CREATE INDEX audit_ws ON audit_log(workspace_id, id);
CREATE INDEX audit_user ON audit_log(user_id, id);
CREATE TABLE webhook_events (
  event_id TEXT PRIMARY KEY,
  received_at BIGINT NOT NULL
);
` },
  // Pro free for the first months: new workspaces get it at signup; existing Free ones get it from today.
  { id: 2, name: 'pro trial', sql: `
ALTER TABLE workspaces ADD COLUMN trial_ends_at BIGINT;
UPDATE workspaces SET trial_ends_at = EXTRACT(EPOCH FROM now())::bigint + 90 * 86400 WHERE plan = 'free';
` },
  // Owners can require two-step sign-in for everyone in the workspace.
  { id: 3, name: 'require mfa', sql: `
ALTER TABLE workspaces ADD COLUMN require_mfa BOOLEAN NOT NULL DEFAULT false;
` },
  // Collections: a book is now a customer. Invoices, payments, follow-up log, reminder settings.
  // Amounts are in paise; dates are 'YYYY-MM-DD' (India time). book_months and book_rules are left unused.
  { id: 4, name: 'collections', sql: `
ALTER TABLE books ADD COLUMN promise_on TEXT, ADD COLUMN promise_note TEXT, ADD COLUMN last_reminded_on TEXT,
  ADD COLUMN reminders_paused BOOLEAN NOT NULL DEFAULT false, ADD COLUMN link_ver INTEGER NOT NULL DEFAULT 1;
ALTER TABLE workspaces ADD COLUMN reminders_on BOOLEAN NOT NULL DEFAULT false, ADD COLUMN reminder_days TEXT NOT NULL DEFAULT '-3,1,7,15,30',
  ADD COLUMN reply_to TEXT, ADD COLUMN upi_id TEXT, ADD COLUMN udyam TEXT;
CREATE TABLE invoices (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  number TEXT NOT NULL,
  issued_on TEXT NOT NULL,
  due_on TEXT NOT NULL,
  amount BIGINT NOT NULL CHECK (amount > 0),
  paid BIGINT NOT NULL DEFAULT 0 CHECK (paid >= 0 AND paid <= amount),
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  UNIQUE (book_id, number)
);
CREATE INDEX invoices_ws ON invoices(workspace_id, due_on);
CREATE TABLE payments (
  id TEXT PRIMARY KEY,
  invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  amount BIGINT NOT NULL CHECK (amount > 0),
  paid_on TEXT NOT NULL,
  note TEXT,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at BIGINT NOT NULL
);
CREATE INDEX payments_invoice ON payments(invoice_id);
CREATE TABLE activities (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  kind TEXT NOT NULL,
  text TEXT,
  created_at BIGINT NOT NULL
);
CREATE INDEX activities_book ON activities(book_id, id);
` },
  { id: 5, name: 'receivables_desk', sql: `
ALTER TABLE books ADD COLUMN credit_limit BIGINT CHECK (credit_limit > 0);
ALTER TABLE workspaces ADD COLUMN digest_on BOOLEAN NOT NULL DEFAULT true, ADD COLUMN last_digest_on TEXT;
ALTER TABLE activities ADD COLUMN due_on TEXT;
` },
  // Monthly collection goal (paise) and the inbox: a customer reply is cleared when someone marks it handled.
  { id: 6, name: 'goals and inbox', sql: `
ALTER TABLE workspaces ADD COLUMN collection_goal BIGINT CHECK (collection_goal > 0);
ALTER TABLE activities ADD COLUMN handled_at BIGINT;
` },
  // New accounts must turn on two-step sign-in right after their email is confirmed. Existing users are not affected.
  { id: 7, name: 'mfa enrol due', sql: `
ALTER TABLE users ADD COLUMN mfa_enrol_due BOOLEAN NOT NULL DEFAULT false;
` },
];

// SQL is written with ? placeholders; Postgres wants $1, $2, ... (no query here contains a literal ?).
const toPg = sql => { let i = 0; return sql.replace(/\?/g, () => '$' + (++i)); };

// A small async wrapper with the same shape as the previous synchronous driver:
//   await db.prepare(sql).get(...params) / .all(...) / .run(...)  →  row / rows / { changes }
//   await db.tx(async db => { ... })                              →  one transaction
function wrap(runner) {
  const query = (sql, params) => runner.query(toPg(sql), params);
  return {
    query,
    prepare: sql => ({
      get: async (...p) => (await query(sql, p)).rows[0],
      all: async (...p) => (await query(sql, p)).rows,
      run: async (...p) => ({ changes: (await query(sql, p)).rowCount }),
    }),
  };
}

function open(url = require('./config').DATABASE_URL) {
  const pool = new Pool({ connectionString: url, max: Number(process.env.PG_POOL_MAX || 5), idleTimeoutMillis: 30000, connectionTimeoutMillis: 15000 });
  pool.on('error', e => console.error('postgres pool error:', e.message));
  const db = wrap(pool);
  db.pool = pool;
  db.tx = async fn => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const out = await fn(wrap(client));
      await client.query('COMMIT');
      return out;
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
    finally { client.release(); }
  };
  db.migrate = async () => {
    await db.tx(async t => {
      // Transaction-scoped lock: safe with PgBouncer/Neon pooled connections and with two instances starting at once.
      await t.query('SELECT pg_advisory_xact_lock(727274)');
      await t.query('CREATE TABLE IF NOT EXISTS schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at BIGINT NOT NULL)');
      const done = new Set((await t.query('SELECT id FROM schema_migrations')).rows.map(r => r.id));
      for (const m of MIGRATIONS) {
        if (done.has(m.id)) continue;
        await t.query(m.sql); // nosemgrep: ajinabraham.njsscan.database.sql_injection.node_sqli_injection -- fixed migration SQL from this file, never user input
        await t.query('INSERT INTO schema_migrations (id, name, applied_at) VALUES ($1, $2, $3)', [m.id, m.name, Date.now()]);
      }
    });
  };
  db.close = () => pool.end();
  return db;
}

module.exports = { open, MIGRATIONS };
