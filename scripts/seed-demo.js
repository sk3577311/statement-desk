'use strict';
/*
  Creates a ready-to-show demo: an owner, a staff member and a viewer, a firm workspace on the Firm plan
  with clients, monthly statuses, assignments, merchant rules and activity, plus a personal Free workspace.

  Usage:  npm run seed:demo            (uses DATABASE_URL)
          npm run seed:demo -- --reset (removes the previous demo first)

  Passwords are random and printed once. All names and businesses are invented.
  Refuses to run with NODE_ENV=production unless --allow-production is passed.
*/
const crypto = require('node:crypto');
const cfg = require('../server/config');
const { open } = require('../server/db');
const C = require('../server/crypto');

const args = new Set(process.argv.slice(2));
if (cfg.isProd && !args.has('--allow-production')) {
  console.error('Refusing to create demo accounts in production. Pass --allow-production if this server is a demo instance.');
  process.exit(1);
}

const DEMO = {
  owner: { email: process.env.DEMO_EMAIL || 'demo-owner@example.com', name: 'Asha Rao (demo)' },
  staff: { email: 'demo-staff@example.com', name: 'Vikram Shetty (demo)' },
  viewer: { email: 'demo-viewer@example.com', name: 'Neha Iyer (demo)' },
};
const FIRM = 'Demo · Rao & Associates';
const PERSONAL = 'Demo · My accounts';
const CLIENTS = [
  ['Kiran Textiles', 'accounts@kirantextiles.example', 'GST filing monthly. Statements arrive late; chase by the 5th.'],
  ['Mehta Foods Pvt Ltd', 'finance@mehtafoods.example', 'Two current accounts. Reconcile cash deposits.'],
  ['Sunrise Dental Clinic', 'admin@sunrisedental.example', 'Doctor pays staff by UPI; mark as salary expense.'],
  ['Bhatia Logistics', 'ops@bhatialogistics.example', 'Fuel and FASTag heavy. Check large NEFT payouts.'],
  ['Green Leaf Café', 'owner@greenleaf.example', 'Card settlements arrive in batches.'],
  ['Anand Exports LLP', 'accounts@anandexports.example', 'Export receipts in foreign currency; bank converts.'],
  ['Priya Sharma (individual)', 'priya.sharma@example.com', 'Salaried. ITR prep: interest certificates needed.'],
  ['Coastal Hardware', 'billing@coastalhw.example', 'New client this quarter.'],
];
const RULES = {
  'Kiran Textiles': { nameRules: { 'rahul kumar': 'transfer', 'swiggy': 'purchase', 'zomato': 'purchase', 'hdfc card bill': 'ccbill' }, overrides: {}, selfKw: 'KIRAN TEXTILES, KOTAK CA XX4321' },
  'Mehta Foods Pvt Ltd': { nameRules: { 'dmart': 'purchase', 'acme salary': 'income' }, overrides: {}, selfKw: 'MEHTA FOODS' },
};

const now = Date.now(), DAY = 86400e3;
const month = d => new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + d, 1)).toISOString().slice(0, 7);
const pw = () => crypto.randomBytes(9).toString('base64url');

(async () => {
  const db = open(cfg.DATABASE_URL);
  await db.migrate();
  const existing = await db.prepare('SELECT id FROM users WHERE email IN (?, ?, ?)').all(DEMO.owner.email, DEMO.staff.email, DEMO.viewer.email);
  if (existing.length) {
    if (!args.has('--reset')) { console.error('Demo accounts already exist. Run with --reset to recreate them.'); process.exit(1); }
    await db.tx(async db => {
      const ids = existing.map(r => r.id);
      const ws = await db.prepare(`SELECT DISTINCT workspace_id id FROM memberships WHERE user_id IN (${ids.map(() => '?').join(',')}) AND role = 'owner'`).all(...ids);
      for (const w of ws) { await db.prepare('DELETE FROM audit_log WHERE workspace_id = ?').run(w.id); await db.prepare('DELETE FROM workspaces WHERE id = ?').run(w.id); }
      for (const id of ids) await db.prepare('DELETE FROM users WHERE id = ?').run(id);
    });
  }

  const creds = {};
  const users = {};
  for (const [k, u] of Object.entries(DEMO)) {
    creds[k] = pw();
    users[k] = C.newId();
    await db.prepare('INSERT INTO users (id, email, name, password_hash, email_verified_at, password_changed_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(users[k], u.email, u.name, await C.hashPassword(creds[k]), now - 40 * DAY, now - 40 * DAY, now - 40 * DAY);
  }

  const firmId = C.newId(), personalId = C.newId();


  await db.tx(async db => {
  const ins = {
      ws: db.prepare('INSERT INTO workspaces (id, name, kind, plan, sub_status, razorpay_sub_id, current_period_end, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'),
      mem: db.prepare('INSERT INTO memberships (workspace_id, user_id, role, created_at) VALUES (?, ?, ?, ?)'),
      book: db.prepare('INSERT INTO books (id, workspace_id, name, contact_email, notes, created_at) VALUES (?, ?, ?, ?, ?, ?)'),
      asg: db.prepare('INSERT INTO book_assignments (book_id, user_id) VALUES (?, ?)'),
      month: db.prepare('INSERT INTO book_months (book_id, month, status, updated_by, updated_at) VALUES (?, ?, ?, ?, ?)'),
      rules: db.prepare('INSERT INTO book_rules (book_id, doc, version, updated_by, updated_at) VALUES (?, ?, 1, ?, ?)'),
      audit: db.prepare('INSERT INTO audit_log (workspace_id, user_id, action, target, meta, ip, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'),
    };
    const log = async (ws, user, action, target, meta, ago) => ins.audit.run(ws, user, action, target, meta ? JSON.stringify(meta) : null, '203.0.113.10', now - ago);
    await ins.ws.run(firmId, FIRM, 'firm', 'firm', 'active', 'sub_demo_' + firmId.slice(0, 8), Math.floor((now + 21 * DAY) / 1000), now - 40 * DAY);
    await ins.mem.run(firmId, users.owner, 'owner', now - 40 * DAY);
    await ins.mem.run(firmId, users.staff, 'member', now - 30 * DAY);
    await ins.mem.run(firmId, users.viewer, 'viewer', now - 12 * DAY);
    await log(firmId, users.owner, 'invite.sent', DEMO.staff.email, { role: 'member' }, 31 * DAY);
    await log(firmId, users.staff, 'invite.accepted', users.staff, null, 30 * DAY);
    await log(firmId, users.owner, 'invite.sent', DEMO.viewer.email, { role: 'viewer' }, 13 * DAY);
    await log(firmId, users.viewer, 'invite.accepted', users.viewer, null, 12 * DAY);

    // Status pattern across three months: older months mostly done, the current month mid-way.
    const cur = ['done', 'in_review', 'received', 'awaiting', 'received', 'in_review', 'done', 'awaiting'];
    for (const [i, [name, email, notes]] of CLIENTS.entries()) {
      const id = C.newId();
      await ins.book.run(id, firmId, name, email, notes, now - (38 - i) * DAY);
      await log(firmId, users.owner, 'book.created', id, null, (38 - i) * DAY);
      if (i < 5) await ins.asg.run(id, users.staff);
      if (i === 0 || i === 1) await ins.asg.run(id, users.viewer);
      if (i !== 7) { await ins.month.run(id, month(-2), 'done', users.staff, now - 35 * DAY); await ins.month.run(id, month(-1), i === 3 ? 'in_review' : 'done', users.staff, now - 6 * DAY); }
      await ins.month.run(id, month(0), cur[i], i < 5 ? users.staff : users.owner, now - (i + 1) * 3600e3 * 5);
      await log(firmId, i < 5 ? users.staff : users.owner, 'book.month_status', id, { month: month(0), status: cur[i] }, (i + 1) * 3600e3 * 5);
      if (['done', 'in_review', 'received'].includes(cur[i])) await log(firmId, users.staff, 'book.statement_opened', id, { rows: 90 + i * 17, format: i % 2 ? 'pdf' : 'xlsx' }, (i + 1) * 3600e3 * 4);
      if (RULES[name]) { await ins.rules.run(id, JSON.stringify(RULES[name]), users.staff, now - 2 * DAY); await log(firmId, users.staff, 'book.rules_updated', id, { nameRules: Object.keys(RULES[name].nameRules).length }, 2 * DAY); }
    }
    await log(firmId, users.owner, 'billing.subscription_active', null, { source: 'demo', plan: 'firm' }, 39 * DAY);

    await ins.ws.run(personalId, PERSONAL, 'personal', 'free', null, null, null, now - 40 * DAY);
    await ins.mem.run(personalId, users.owner, 'owner', now - 40 * DAY);
    const pb = C.newId();
    await ins.book.run(pb, personalId, 'HDFC savings', '', 'My salary account.', now - 40 * DAY);
    await ins.month.run(pb, month(0), 'received', users.owner, now - DAY);
  });

  const url = cfg.APP_URL;
  console.log(`
Demo ready. Sign in at ${url}/#/login
  Owner  (sees everything, billing, activity)  ${DEMO.owner.email}   ${creds.owner}
  Staff  (5 assigned clients, can edit)        ${DEMO.staff.email}   ${creds.staff}
  Viewer (2 assigned clients, read-only)       ${DEMO.viewer.email}  ${creds.viewer}

Workspaces: "${FIRM}" (Firm plan, ${CLIENTS.length} clients) and "${PERSONAL}" (Free plan).
Sample statements to load in the explorer: demo/statements/
Passwords are shown only now. Re-run with --reset to get new ones.`);
  if (cfg.OPERATOR_EMAILS.includes(DEMO.owner.email)) console.log('The owner is an operator: turn on two-step sign-in to open the operator console.');
  await db.close();
})().catch(e => { console.error(e); process.exit(1); });
