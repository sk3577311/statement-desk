'use strict';
/*
  Creates a ready-to-show demo: an owner, a staff member and a viewer, a company workspace on the Business plan
  with customers, unpaid and paid invoices of every age, payments, promises, follow-up notes and activity.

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
const FIRM = 'Demo · Rao Distributors';
// [name, email, [invoice amount in rupees, days since due (negative: not due yet), part paid in rupees]...]
const CUSTOMERS = [
  ['Kiran Textiles', 'accounts@kirantextiles.example', [[118000, 41, 0], [54000, 12, 30000], [36500, -6, 0]]],
  ['Mehta Foods Pvt Ltd', 'finance@mehtafoods.example', [[86500, 3, 0], [42000, -12, 0]]],
  ['Sunrise Dental Clinic', 'admin@sunrisedental.example', [[24000, 67, 0]]],
  ['Bhatia Logistics', 'ops@bhatialogistics.example', [[212000, 95, 50000], [61000, 1, 0]]],
  ['Green Leaf Café', '', [[9800, 18, 0]]],
  ['Anand Exports LLP', 'accounts@anandexports.example', [[145000, -20, 0]]],
  ['Nova Retail LLP', 'ap@novaretail.example', [[31800, 7, 0], [27400, 37, 0]]],
  ['Coastal Hardware', 'billing@coastalhw.example', [[15600, 30, 15600]]],
];
const now = Date.now(), DAY = 86400e3;
const day = off => new Date(now + 5.5 * 3600e3 + off * DAY).toISOString().slice(0, 10); // India date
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

  const firmId = C.newId();


  await db.tx(async db => {
  const ins = {
      ws: db.prepare('INSERT INTO workspaces (id, name, kind, plan, sub_status, razorpay_sub_id, current_period_end, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'),
      mem: db.prepare('INSERT INTO memberships (workspace_id, user_id, role, created_at) VALUES (?, ?, ?, ?)'),
      book: db.prepare('INSERT INTO books (id, workspace_id, name, contact_email, notes, created_at) VALUES (?, ?, ?, ?, ?, ?)'),
      asg: db.prepare('INSERT INTO book_assignments (book_id, user_id) VALUES (?, ?)'),
      inv: db.prepare('INSERT INTO invoices (id, workspace_id, book_id, number, issued_on, due_on, amount, paid, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
      pay: db.prepare('INSERT INTO payments (id, invoice_id, amount, paid_on, note, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'),
      act: db.prepare('INSERT INTO activities (book_id, user_id, kind, text, created_at) VALUES (?, ?, ?, ?, ?)'),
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

    await db.prepare("UPDATE workspaces SET reminders_on = true, reply_to = 'accounts@raodistributors.example', upi_id = 'raodistributors@okdemo', udyam = 'UDYAM-KA-03-0012345' WHERE id = ?").run(firmId);
    let n = 1040;
    for (const [i, [name, email, invoices]] of CUSTOMERS.entries()) {
      const id = C.newId();
      await ins.book.run(id, firmId, name, email || null, null, now - (60 - i) * DAY);
      await log(firmId, users.owner, 'book.created', id, null, (60 - i) * DAY);
      if (i < 5) await ins.asg.run(id, users.staff);
      if (i === 0 || i === 1) await ins.asg.run(id, users.viewer);
      for (const [rs, late, part] of invoices) {
        const iid = C.newId();
        await ins.inv.run(iid, firmId, id, 'INV-' + n++, day(-late - 30), day(-late), rs * 100, part * 100, now - (late + 30) * DAY, now - DAY);
        if (part) await ins.pay.run(C.newId(), iid, part * 100, day(0), 'NEFT', users.staff, now - 2 * DAY);
      }
      if (invoices.some(([, late]) => late > 0) && email) await ins.act.run(id, null, 'reminder', `Statement sent to ${email}`, now - 3 * DAY);
    }
    const books = await db.prepare('SELECT id, name FROM books WHERE workspace_id = ?').all(firmId), bid = n => books.find(b => b.name === n).id;
    await db.prepare('UPDATE books SET promise_on = ?, promise_note = ? WHERE id = ?').run(day(4), 'After their buyer pays them', bid('Kiran Textiles'));
    await ins.act.run(bid('Kiran Textiles'), users.staff, 'call', 'Spoke to Mr Kiran. INV-1040 is with their accounts team.', now - 2 * DAY);
    await ins.act.run(bid('Kiran Textiles'), users.staff, 'promise', `Promised to pay by ${day(4)}: After their buyer pays them`, now - 2 * DAY + 60e3);
    await ins.act.run(bid('Bhatia Logistics'), users.owner, 'note', 'Disputes ₹12,000 of INV-1044 (short delivery). Credit note pending.', now - 5 * DAY);
    await ins.act.run(bid('Sunrise Dental Clinic'), users.staff, 'call', 'No answer. Try again Monday.', now - DAY);
    await db.prepare('UPDATE books SET reminders_paused = true WHERE id = ?').run(bid('Bhatia Logistics'));
    await log(firmId, users.owner, 'invoices.imported', null, { customers: CUSTOMERS.length, added: n - 1040, updated: 0, closed: 0 }, 59 * DAY);
    await log(firmId, users.staff, 'payment.recorded', bid('Kiran Textiles'), { invoices: 1 }, 2 * DAY);
    await log(firmId, users.staff, 'book.promise', bid('Kiran Textiles'), null, 2 * DAY);
    await log(firmId, users.owner, 'billing.subscription_active', null, { source: 'demo', plan: 'firm' }, 59 * DAY);
  });

  const url = cfg.APP_URL;
  console.log(`
Demo ready. Sign in at ${url}/#/login
  Owner  (sees everything, billing, activity)  ${DEMO.owner.email}   ${creds.owner}
  Staff  (5 assigned customers, can edit)      ${DEMO.staff.email}   ${creds.staff}
  Viewer (2 assigned customers, read-only)     ${DEMO.viewer.email}  ${creds.viewer}

Workspace: "${FIRM}" (Business plan, ${CUSTOMERS.length} customers). Reminders are on; demo emails go to .example addresses.
Passwords are shown only now. Re-run with --reset to get new ones.`);
  if (cfg.OPERATOR_EMAILS.includes(DEMO.owner.email)) console.log('The owner is an operator: turn on two-step sign-in to open the operator console.');
  await db.close();
})().catch(e => { console.error(e); process.exit(1); });
