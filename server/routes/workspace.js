'use strict';
const { z } = require('zod');
const cfg = require('../config');
const C = require('../crypto');
const { httpError, limit } = require('../security');
const { PLANS, effectivePlan, usage, ROLE_RANK, can, need, bookFor, audit, sendMail } = require('../support');

const { today, daysLate, addDays, rupees, linkUrl, sendReminder, parseDays, remindTick, board, statement, risk } = require('../collections');

module.exports = function workspaceRoutes(db, auth) {
  const r = require('../router')();
  const { parse } = auth;
  const email = auth.email;

  const memberRow = async (wsId, uid) => db.prepare('SELECT m.*, u.email, u.name FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? AND m.user_id = ?').get(wsId, uid);

  /* ---------- workspace ---------- */
  r.get('/', async (req, res) => {
    const w = req.ws, plan = effectivePlan(w);
    res.json({ workspace: { id: w.id, name: w.name, kind: w.kind, createdAt: w.created_at, requireMfa: !!w.require_mfa,
      remindersOn: !!w.reminders_on, reminderDays: parseDays(w.reminder_days), replyTo: w.reply_to || '', upiId: w.upi_id || '', udyam: w.udyam || '', digestOn: !!w.digest_on, collectionGoal: w.collection_goal == null ? null : Number(w.collection_goal) }, role: req.role, plan, usage: await usage(db, w.id),
      inbox: (await inboxItems(req, true)).length,
      permissions: Object.fromEntries(['workspace.update', 'workspace.delete', 'workspace.security', 'members.manage', 'books.create', 'books.archive', 'books.assign', 'audit.read', 'billing.read', 'billing.manage', 'books.update', 'invoices.import'].map(p => [p, can(req.role, p)])) });
  });

  r.patch('/', need('workspace.update'), async (req, res) => {
    const b = parse(z.object({
      name: z.string().trim().min(1).max(80).optional(), requireMfa: z.boolean().optional(),
      remindersOn: z.boolean().optional(), digestOn: z.boolean().optional(),
      reminderDays: z.array(z.number().int().min(-30).max(365)).max(12).optional(),
      replyTo: z.string().trim().max(254).email().or(z.literal('')).optional(),
      upiId: z.string().trim().max(100).regex(/^([\w.-]{2,256}@[a-zA-Z]{2,64})?$/, 'A UPI ID looks like yourname@bank.').optional(),
      udyam: z.string().trim().toUpperCase().regex(/^(UDYAM-[A-Z]{2}-\d{2}-\d{7})?$/, 'A Udyam number looks like UDYAM-MH-01-0001234.').optional(),
      collectionGoal: paise.nullable().optional(), // null clears it
    }), req.body);
    if (b.name !== undefined) {
      await db.prepare('UPDATE workspaces SET name = ? WHERE id = ?').run(b.name, req.ws.id);
      await audit(db, req, 'workspace.renamed');
    }
    const set = { digest_on: b.digestOn, reminders_on: b.remindersOn, reminder_days: b.reminderDays && parseDays(b.reminderDays.join(',')).join(','), reply_to: b.replyTo, upi_id: b.upiId, udyam: b.udyam, collection_goal: b.collectionGoal };
    const keys = Object.keys(set).filter(k => set[k] !== undefined);
    if (keys.length) {
      // nosemgrep: javascript.express.security.injection.tainted-sql-string.tainted-sql-string -- column names come from the fixed list above, never from the request; values are parameters
      await db.prepare(`UPDATE workspaces SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map(k => set[k] === '' && k !== 'reminder_days' ? null : set[k]), req.ws.id);
      await audit(db, req, 'workspace.collections_settings', { meta: { changed: keys } });
    }
    if (b.requireMfa !== undefined && b.requireMfa !== !!req.ws.require_mfa) {
      if (!can(req.role, 'workspace.security')) throw httpError(403, 'Only owners can change this.', 'forbidden');
      // the owner must already use it, so turning it on never locks them out
      if (b.requireMfa && !req.user.mfa_enabled_at) throw httpError(400, 'Turn on two-step sign-in for your own account first.', 'mfa_self');
      await db.prepare('UPDATE workspaces SET require_mfa = ? WHERE id = ?').run(b.requireMfa, req.ws.id);
      await audit(db, req, 'workspace.require_mfa', { meta: { on: b.requireMfa } });
    }
    res.json({ ok: true });
  });

  r.post('/delete', need('workspace.delete'), async (req, res) => {
    const b = parse(z.object({ password: z.string().max(200), confirmName: z.string().max(80) }), req.body);
    limit('confirm:' + req.user.id, 10, 15 * 60e3);
    if (!(await C.verifyPassword(b.password, req.user.password_hash))) throw httpError(401, 'Your password is incorrect.', 'bad_password');
    if (b.confirmName.trim() !== req.ws.name) throw httpError(400, 'Type the workspace name exactly to confirm.', 'confirm_mismatch');
    if (req.ws.razorpay_sub_id && ['active', 'authenticated', 'pending'].includes(req.ws.sub_status)) throw httpError(409, 'Cancel the subscription on the Billing page first.', 'active_subscription');
    await db.tx(async db => {
      await db.prepare('DELETE FROM audit_log WHERE workspace_id = ?').run(req.ws.id);
      await db.prepare('DELETE FROM workspaces WHERE id = ?').run(req.ws.id);
    });
    await audit(db, req, 'workspace.deleted', { workspaceId: null, target: req.ws.id });
    res.json({ ok: true });
  });

  /* ---------- members ---------- */
  r.get('/members', need('members.read'), async (req, res) => {
    const members = (await db.prepare('SELECT u.id, u.name, u.email, m.role, m.created_at, u.mfa_enabled_at FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? ORDER BY m.created_at').all(req.ws.id))
      .map(m => ({ id: m.id, name: m.name, email: m.email, role: m.role, joinedAt: m.created_at, mfa: !!m.mfa_enabled_at }));
    const invites = can(req.role, 'members.manage')
      ? await db.prepare('SELECT id, email, role, expires_at, created_at FROM invites WHERE workspace_id = ? AND accepted_at IS NULL AND expires_at > ? ORDER BY created_at DESC').all(req.ws.id, Date.now())
      : [];
    res.json({ members, invites });
  });

  r.patch('/members/:uid', need('members.manage'), async (req, res) => {
    const { role } = parse(z.object({ role: z.enum(['owner', 'admin', 'member', 'viewer']) }), req.body);
    const target = await memberRow(req.ws.id, req.params.uid);
    if (!target) throw httpError(404, 'Member not found.', 'not_found');
    // Only an owner can create or change owners; admins cannot touch owners or other admins above them.
    if ((role === 'owner' || target.role === 'owner') && req.role !== 'owner') throw httpError(403, 'Only an owner can change ownership.', 'forbidden');
    if (ROLE_RANK[target.role] >= ROLE_RANK[req.role] && req.role !== 'owner') throw httpError(403, 'You cannot change someone at your level or above.', 'forbidden');
    if (target.role === 'owner' && role !== 'owner') {
      const owners = (await db.prepare("SELECT COUNT(*) n FROM memberships WHERE workspace_id = ? AND role = 'owner'").get(req.ws.id)).n;
      if (owners <= 1) throw httpError(409, 'A workspace needs at least one owner. Make someone else an owner first.', 'last_owner');
    }
    await db.prepare('UPDATE memberships SET role = ? WHERE workspace_id = ? AND user_id = ?').run(role, req.ws.id, target.user_id);
    await audit(db, req, 'member.role_changed', { target: target.user_id, meta: { from: target.role, to: role } });
    res.json({ ok: true });
  });

  r.delete('/members/:uid', async (req, res) => {
    const target = await memberRow(req.ws.id, req.params.uid);
    if (!target) throw httpError(404, 'Member not found.', 'not_found');
    const self = target.user_id === req.user.id;
    if (!self) {
      if (!can(req.role, 'members.manage')) throw httpError(403, 'Your role does not allow this.', 'forbidden');
      if (ROLE_RANK[target.role] >= ROLE_RANK[req.role] && req.role !== 'owner') throw httpError(403, 'You cannot remove someone at your level or above.', 'forbidden');
    }
    if (target.role === 'owner') {
      const owners = (await db.prepare("SELECT COUNT(*) n FROM memberships WHERE workspace_id = ? AND role = 'owner'").get(req.ws.id)).n;
      if (owners <= 1) throw httpError(409, 'The only owner cannot leave. Make someone else an owner, or delete the workspace.', 'last_owner');
    }
    await db.tx(async db => {
      await db.prepare('DELETE FROM book_assignments WHERE user_id = ? AND book_id IN (SELECT id FROM books WHERE workspace_id = ?)').run(target.user_id, req.ws.id);
      await db.prepare('DELETE FROM memberships WHERE workspace_id = ? AND user_id = ?').run(req.ws.id, target.user_id);
    });
    await audit(db, req, self ? 'member.left' : 'member.removed', { target: target.user_id });
    res.json({ ok: true });
  });

  /* ---------- invites ---------- */
  r.post('/invites', need('members.manage'), async (req, res) => {
    if (!req.user.email_verified_at) throw httpError(403, 'Confirm your email before inviting people.', 'unverified');
    limit('invite:' + req.ws.id, 30, 3600e3);
    const b = parse(z.object({ email, role: z.enum(['admin', 'member', 'viewer']) }), req.body);
    if (b.role === 'admin' && req.role !== 'owner') throw httpError(403, 'Only an owner can invite admins.', 'forbidden');
    const plan = effectivePlan(req.ws), u = await usage(db, req.ws.id);
    if (u.seats >= plan.seats) throw httpError(402, `Your ${plan.name} plan includes ${plan.seats} ${plan.seats === 1 ? 'person' : 'people'}. Upgrade to add more.`, 'plan_limit');
    if (await db.prepare('SELECT 1 FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? AND u.email = ?').get(req.ws.id, b.email)) throw httpError(409, 'That person is already a member.', 'exists');
    await db.prepare('DELETE FROM invites WHERE workspace_id = ? AND email = ? AND accepted_at IS NULL').run(req.ws.id, b.email);
    const token = C.randomToken(), id = C.newId();
    await db.prepare('INSERT INTO invites (id, workspace_id, email, role, token_hash, invited_by, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, req.ws.id, b.email, b.role, C.sha256(token), req.user.id, Date.now() + 7 * 86400e3, Date.now());
    await sendMail(b.email, `${req.user.name} invited you to ${req.ws.name} on ${cfg.APP_NAME}`,
      `${req.user.name} (${req.user.email}) invited you to join “${req.ws.name}” as ${b.role}.\n\nAccept: ${cfg.APP_URL}/#/invite/${token}\n\nThe link expires in 7 days.`);
    await audit(db, req, 'invite.sent', { target: b.email, meta: { role: b.role } });
    res.json({ ok: true, id });
  });

  r.delete('/invites/:id', need('members.manage'), async (req, res) => {
    const n = (await db.prepare('DELETE FROM invites WHERE id = ? AND workspace_id = ? AND accepted_at IS NULL').run(req.params.id, req.ws.id)).changes;
    if (!n) throw httpError(404, 'Invitation not found.', 'not_found');
    await audit(db, req, 'invite.revoked', { target: req.params.id });
    res.json({ ok: true });
  });

  /* ---------- customers (books), invoices, payments, follow-ups ---------- */
  const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-11-30.').refine(d => !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().startsWith(d), 'Not a real date.'); // Date.parse rolls 30 Feb into March
  const paise = z.number().int().positive().max(1e13); // amounts are whole paise
  const bookInput = z.object({
    name: z.string().trim().min(1).max(120),
    contactEmail: z.string().trim().max(254).email().or(z.literal('')).optional(),
    contactPhone: z.string().trim().max(30).regex(/^[+\d\s()-]*$/, 'Use digits, spaces, + and - only.').optional(),
    notes: z.string().max(4000).optional(),
    creditLimit: paise.nullable().optional(), // null clears it
  });
  const visibleBooks = async req => can(req.role, 'books.read_all')
    ? await db.prepare('SELECT * FROM books WHERE workspace_id = ? AND archived_at IS NULL ORDER BY lower(name)').all(req.ws.id)
    : await db.prepare('SELECT b.* FROM books b JOIN book_assignments a ON a.book_id = b.id WHERE b.workspace_id = ? AND a.user_id = ? AND b.archived_at IS NULL ORDER BY lower(b.name)').all(req.ws.id, req.user.id);
  const bookOut = (b, extra = {}) => ({ id: b.id, name: b.name, contactEmail: b.contact_email || '', contactPhone: b.contact_phone || '', notes: b.notes || '', createdAt: b.created_at,
    promiseOn: b.promise_on, promiseNote: b.promise_note || '', lastRemindedOn: b.last_reminded_on, remindersPaused: !!b.reminders_paused, creditLimit: b.credit_limit == null ? null : Number(b.credit_limit), ...extra });
  const activity = (t, bookId, userId, kind, text, dueOn = null) => t.prepare('INSERT INTO activities (book_id, user_id, kind, text, due_on, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(bookId, userId, kind, text, dueOn, Date.now());

  // Dashboard: every visible customer with what they owe, totals, ageing and today's call list (see board() in collections.js).
  r.get('/books', async (req, res) => {
    const books = await visibleBooks(req), ids = books.map(b => b.id), on = today();
    const d = await board(db, books, on);
    const asg = ids.length ? (await db.query('SELECT a.book_id, u.id, u.name FROM book_assignments a JOIN users u ON u.id = a.user_id WHERE a.book_id = ANY($1) ORDER BY u.name', [ids])).rows : [];
    const am = new Map();
    for (const a of asg) { if (!am.has(a.book_id)) am.set(a.book_id, []); am.get(a.book_id).push({ id: a.id, name: a.name }); }
    res.json({ today: on, totals: d.totals, ageing: d.ageing, queue: d.queue, books: d.rows.map(([b, a]) => bookOut(b, { ...a, assignees: am.get(b.id) || [] })) });
  });

  // Every open invoice the user can see, for matching a bank statement in the browser.
  r.get('/open-invoices', async (req, res) => {
    const ids = (await visibleBooks(req)).map(b => b.id);
    const rows = ids.length ? (await db.query('SELECT id, book_id, number, due_on, amount - paid AS bal FROM invoices WHERE book_id = ANY($1) AND paid < amount ORDER BY due_on LIMIT 10000', [ids])).rows : [];
    // Bank references already recorded (from earlier bank-statement matches), so the same credit is not entered twice.
    const refs = ids.length ? (await db.query(`SELECT DISTINCT p.note FROM payments p JOIN invoices i ON i.id = p.invoice_id WHERE i.book_id = ANY($1) AND p.note LIKE 'Bank %' AND p.created_at > $2`, [ids, Date.now() - 400 * 864e5])).rows.map(r => r.note) : [];
    res.json({ invoices: rows.map(i => ({ id: i.id, bookId: i.book_id, number: i.number, dueOn: i.due_on, balance: Number(i.bal) })), refs });
  });

  // Payment habits and a four-week cash-in forecast, over the customers this user can see (all of them for owners and admins).
  // Habit = amount-weighted days late over the last year's payments; a promise is kept if a payment dated between the day
  // it was made and the promised day exists. Forecast: each open invoice lands on its promise date, or its due date plus
  // the customer's usual lateness, never before today.
  r.get('/insights', async (req, res) => {
    const books = await visibleBooks(req), ids = books.map(b => b.id), on = today();
    const q = async (sql, args) => ids.length ? (await db.query(sql, [ids, ...args])).rows : [];
    const paid = await q('SELECT i.book_id, p.amount, p.paid_on, i.due_on FROM payments p JOIN invoices i ON i.id = p.invoice_id WHERE i.book_id = ANY($1) AND p.paid_on >= $2', [addDays(on, -365)]);
    const promises = await q("SELECT book_id, due_on, created_at FROM activities WHERE book_id = ANY($1) AND kind = 'promise' AND due_on IS NOT NULL AND due_on < $2 AND created_at > $3", [on, Date.now() - 365 * 864e5]);
    const open = await q('SELECT book_id, due_on, amount - paid AS bal FROM invoices WHERE book_id = ANY($1) AND paid < amount', []);
    const h = new Map(books.map(b => [b.id, { id: b.id, name: b.name, w: 0, lateSum: 0, payments: 0, promises: 0, kept: 0, outstanding: 0 }]));
    for (const p of paid) { const x = h.get(p.book_id); x.w += Number(p.amount); x.lateSum += Number(p.amount) * Math.max(0, daysLate(p.due_on, p.paid_on)); x.payments++; }
    for (const p of promises) {
      const x = h.get(p.book_id), from = today(Number(p.created_at)); x.promises++;
      if (paid.some(y => y.book_id === p.book_id && y.paid_on >= from && y.paid_on <= p.due_on)) x.kept++;
    }
    const byBook = new Map(books.map(b => [b.id, b])), weeks = [0, 0, 0, 0];
    let later = 0;
    for (const i of open) {
      const x = h.get(i.book_id), b = byBook.get(i.book_id), avg = x.w ? Math.round(x.lateSum / x.w) : 0;
      x.outstanding += Number(i.bal);
      let at = b.promise_on && b.promise_on >= on ? b.promise_on : addDays(i.due_on, avg);
      if (at < on) at = on;
      const wk = Math.floor(daysLate(on, at) / 7);
      if (wk < 4) weeks[wk] += Number(i.bal); else later += Number(i.bal);
    }
    const habit = x => ({ id: x.id, name: x.name, avgLate: x.w ? Math.round(x.lateSum / x.w) : null, payments: x.payments, promises: x.promises, kept: x.kept, outstanding: x.outstanding });
    const habits = [...h.values()].filter(x => x.payments || x.promises || x.outstanding).map(habit).sort((a, b) => b.outstanding - a.outstanding);
    const risks = (await board(db, books, on)).rows.map(([b, a]) => { const r = risk(b, a, habit(h.get(b.id)), on); return r && { id: b.id, name: b.name, outstanding: a.outstanding, overdue: a.overdue, daysLate: a.daysLate, ...r }; })
      .filter(Boolean).sort((a, b) => b.score - a.score || b.outstanding - a.outstanding);
    res.json({ today: on, scope: can(req.role, 'books.read_all') ? 'all' : 'mine', weeks, later, habits, risks });
  });

  // Inbox: what needs a person. Customer replies from the statement link not yet marked handled (last 60 days), and
  // promises that passed unpaid. `countOnly` skips the texts, for the sidebar badge.
  const REPLY_TYPE = t => /^Customer says they paid/.test(t) ? 'paid' : /^Customer disputed/.test(t) ? 'dispute' : 'promise';
  async function inboxItems(req, countOnly = false) {
    const ids = (await visibleBooks(req)).map(b => b.id), on = today();
    if (!ids.length) return [];
    const replies = (await db.query(`SELECT a.id, a.book_id, a.text, a.created_at, b.name FROM activities a JOIN books b ON b.id = a.book_id
      WHERE a.book_id = ANY($1) AND a.user_id IS NULL AND a.kind IN ('customer', 'promise') AND a.handled_at IS NULL AND a.created_at > $2 ORDER BY a.id DESC LIMIT 200`, [ids, Date.now() - 60 * 864e5])).rows;
    const missed = (await db.query(`SELECT b.id, b.name, b.promise_on, b.promise_note, SUM(i.amount - i.paid)::bigint AS bal FROM books b JOIN invoices i ON i.book_id = b.id
      WHERE b.id = ANY($1) AND b.promise_on < $2 AND i.paid < i.amount GROUP BY b.id ORDER BY b.promise_on`, [ids, on])).rows;
    if (countOnly) return [...replies, ...missed];
    return [...missed.map(b => ({ id: null, type: 'missed', bookId: b.id, name: b.name, text: `Promised to pay by ${b.promise_on}${b.promise_note ? `: ${b.promise_note}` : ''}`, on: b.promise_on, amount: Number(b.bal) })),
      ...replies.map(a => ({ id: String(a.id), type: REPLY_TYPE(a.text), bookId: a.book_id, name: a.name, text: a.text, at: Number(a.created_at) }))];
  }
  r.get('/inbox', async (req, res) => res.json({ today: today(), items: await inboxItems(req) }));
  r.post('/inbox/:aid/done', need('books.update'), async (req, res) => {
    parse(z.object({}).strict(), req.body);
    const a = /^\d{1,15}$/.test(req.params.aid) && await db.prepare('SELECT a.id, a.book_id FROM activities a JOIN books b ON b.id = a.book_id WHERE a.id = ? AND b.workspace_id = ? AND a.user_id IS NULL').get(req.params.aid, req.ws.id);
    if (!a) throw httpError(404, 'Not found.', 'not_found');
    await bookFor(db, req, a.book_id); // members only clear replies from their own customers
    await db.prepare('UPDATE activities SET handled_at = ? WHERE id = ? AND handled_at IS NULL').run(Date.now(), a.id);
    await audit(db, req, 'inbox.handled', { target: a.book_id });
    res.json({ ok: true });
  });

  // Goals: this month's collections against the goal, my follow-up streak, the team's month and badges.
  // Streak = days in a row (India time) on which I logged a follow-up or recorded a payment; Sundays never break it.
  r.get('/pulse', async (req, res) => {
    const books = await visibleBooks(req), ids = books.map(b => b.id), on = today(), month = on.slice(0, 8) + '01';
    const prevMonth = addDays(month, -1).slice(0, 8) + '01';
    const pays = ids.length ? (await db.query('SELECT p.paid_on, p.amount, p.note FROM payments p JOIN invoices i ON i.id = p.invoice_id WHERE i.book_id = ANY($1) AND p.paid_on >= $2', [ids, prevMonth])).rows : [];
    const daily = {};
    let collected = 0, last = 0;
    for (const p of pays) { if (p.paid_on >= month) { collected += Number(p.amount); daily[p.paid_on] = (daily[p.paid_on] || 0) + Number(p.amount); } else last += Number(p.amount); }
    const since = Date.now() - 120 * 864e5, monthMs = Date.parse(month) - 5.5 * 3600e3;
    const mine = (await db.query(`SELECT a.created_at AS at FROM activities a JOIN books b ON b.id = a.book_id WHERE b.workspace_id = $1 AND a.user_id = $2 AND a.created_at > $3
      UNION ALL SELECT p.created_at FROM payments p JOIN invoices i ON i.id = p.invoice_id WHERE i.workspace_id = $1 AND p.created_by = $2 AND p.created_at > $3`, [req.ws.id, req.user.id, since])).rows;
    const days = new Set(mine.map(r => today(Number(r.at))));
    const sunday = d => new Date(d).getUTCDay() === 0;
    let streak = 0, best = 0, run = 0;
    for (let d = days.has(on) ? on : addDays(on, -1); days.has(d) || sunday(d); d = addDays(d, -1)) if (days.has(d)) streak++;
    for (let d = addDays(on, -120); d <= on; d = addDays(d, 1)) if (days.has(d)) best = Math.max(best, ++run); else if (!sunday(d)) run = 0;
    const team = (await db.query(`SELECT u.id, u.name,
        (SELECT COUNT(*) FROM activities a JOIN books b ON b.id = a.book_id WHERE b.workspace_id = m.workspace_id AND a.user_id = u.id AND a.created_at >= $2)::int AS followups,
        (SELECT COUNT(*) FROM payments p JOIN invoices i ON i.id = p.invoice_id WHERE i.workspace_id = m.workspace_id AND p.created_by = u.id AND p.created_at >= $2)::int AS payments
      FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = $1`, [req.ws.id, monthMs])).rows
      .map(t => ({ id: t.id, name: t.name, followups: t.followups, payments: t.payments, points: t.followups + 3 * t.payments, me: t.id === req.user.id })).sort((a, b) => b.points - a.points);
    const d = await board(db, books, on);
    res.json({ today: on, goal: req.ws.collection_goal == null ? null : Number(req.ws.collection_goal), collected, lastMonth: last, daily, streak, best: Math.max(best, streak),
      activeDays: [...days].filter(x => x >= addDays(on, -27)), team,
      stats: { customers: d.totals.customers, outstanding: d.totals.outstanding, older90: d.ageing.older, late: d.totals.late, queue: d.queue.length, bankMatched: pays.some(p => /^Bank /.test(p.note || '')), inbox: (await inboxItems(req, true)).length } });
  });

  // Calendar for one month: invoices falling due, promised dates, and the automatic reminders that will go out
  // (same rules as remindTick: one email per customer per day, none while a promise is pending or reminders are paused).
  r.get('/calendar', async (req, res) => {
    const { month } = parse(z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) }), req.query);
    const books = await visibleBooks(req), ids = books.map(b => b.id), on = today(), from = month + '-01', to = addDays(addDays(from, 31).slice(0, 8) + '01', -1);
    const open = ids.length ? (await db.query('SELECT book_id, due_on, amount - paid AS bal FROM invoices WHERE book_id = ANY($1) AND paid < amount', [ids])).rows : [];
    const byId = new Map(books.map(b => [b.id, b])), ev = new Map();
    const add = (type, day, b, amount) => { if (day < from || day > to) return; const k = `${type}|${day}|${b.id}`, e = ev.get(k) || { type, day, bookId: b.id, name: b.name, amount: 0 }; e.amount += amount; ev.set(k, e); };
    const remindDays = req.ws.reminders_on && effectivePlan(req.ws).id !== 'free' ? parseDays(req.ws.reminder_days) : [];
    for (const i of open) {
      const b = byId.get(i.book_id), bal = Number(i.bal);
      add('due', i.due_on, b, bal);
      if (b.contact_email && !b.reminders_paused) for (const n of remindDays) { const d = addDays(i.due_on, n); if (d >= on && !(b.promise_on && b.promise_on >= d)) add('remind', d, b, bal); }
    }
    const owed = new Map(); for (const i of open) owed.set(i.book_id, (owed.get(i.book_id) || 0) + Number(i.bal));
    for (const b of books) if (b.promise_on && owed.get(b.id)) add('promise', b.promise_on, b, owed.get(b.id));
    res.json({ today: on, month, remindersOn: remindDays.length > 0, events: [...ev.values()].sort((a, b) => a.day.localeCompare(b.day) || b.amount - a.amount) });
  });

  r.post('/books', need('books.create'), async (req, res) => {
    const b = parse(bookInput, req.body);
    const plan = effectivePlan(req.ws), u = await usage(db, req.ws.id);
    if (u.books >= plan.books) throw httpError(402, `Your ${plan.name} plan includes ${plan.books} customers. Upgrade or archive one to add another.`, 'plan_limit');
    const id = C.newId();
    await db.prepare('INSERT INTO books (id, workspace_id, name, contact_email, contact_phone, notes, credit_limit, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, req.ws.id, b.name, b.contactEmail || null, b.contactPhone || null, b.notes || null, b.creditLimit ?? null, Date.now());
    await audit(db, req, 'book.created', { target: id });
    res.json({ ok: true, id });
  });

  r.get('/books/:bid', async (req, res) => {
    const b = await bookFor(db, req, req.params.bid), on = today(), full = req.query.full === '1'; // full: the whole record, for the case pack
    const assignees = await db.prepare('SELECT u.id, u.name, u.email FROM book_assignments a JOIN users u ON u.id = a.user_id WHERE a.book_id = ?').all(b.id);
    // ponytail: newest 500 invoices / 200 payments / 100 log entries; paginate if a customer ever has more
    const st = statement(await db.prepare(`SELECT id, number, issued_on, due_on, amount, paid FROM invoices WHERE book_id = ? ORDER BY (paid < amount) DESC, due_on DESC, number LIMIT ?`).all(b.id, full ? 5000 : 500), on, req.ws), invoices = st.lines;
    const payments = (await db.prepare(`SELECT p.id, p.amount, p.paid_on, p.note, p.created_at, i.number, u.name FROM payments p JOIN invoices i ON i.id = p.invoice_id LEFT JOIN users u ON u.id = p.created_by
      WHERE i.book_id = ? ORDER BY p.paid_on DESC, p.created_at DESC LIMIT ?`).all(b.id, full ? 5000 : 200)).map(p => ({ id: p.id, amount: p.amount, paidOn: p.paid_on, note: p.note || '', invoice: p.number, by: p.name || '' }));
    const activities = (await db.prepare(`SELECT a.id, a.kind, a.text, a.created_at, a.user_id, u.name FROM activities a LEFT JOIN users u ON u.id = a.user_id WHERE a.book_id = ? ORDER BY a.id DESC LIMIT ?`).all(b.id, full ? 5000 : 100))
      .map(a => ({ id: a.id, kind: a.kind, text: a.text || '', at: a.created_at, by: a.name || (a.kind === 'reminder' ? 'Automatic' : a.user_id ? '' : 'Customer') }));
    const [, agg] = (await board(db, [b], on)).rows[0];
    res.json({ today: on, msmeRate: st.msmeRate, book: bookOut(b, { assignees, ...agg }), invoices, payments, activities, statementUrl: linkUrl(b), canEdit: can(req.role, 'books.update') });
  });

  r.patch('/books/:bid', need('books.update'), async (req, res) => {
    const book = await bookFor(db, req, req.params.bid);
    const b = parse(bookInput.partial().extend({ remindersPaused: z.boolean().optional() }), req.body);
    await db.prepare('UPDATE books SET name = COALESCE(?, name), contact_email = COALESCE(?, contact_email), contact_phone = COALESCE(?, contact_phone), notes = COALESCE(?, notes), reminders_paused = COALESCE(?, reminders_paused) WHERE id = ?')
      .run(b.name ?? null, b.contactEmail ?? null, b.contactPhone ?? null, b.notes ?? null, b.remindersPaused ?? null, book.id);
    if (b.creditLimit !== undefined) await db.prepare('UPDATE books SET credit_limit = ? WHERE id = ?').run(b.creditLimit, book.id);
    await audit(db, req, 'book.updated', { target: book.id });
    res.json({ ok: true });
  });

  r.post('/books/:bid/archive', need('books.archive'), async (req, res) => {
    const book = await bookFor(db, req, req.params.bid);
    await db.prepare('UPDATE books SET archived_at = ? WHERE id = ?').run(Date.now(), book.id);
    await audit(db, req, 'book.archived', { target: book.id });
    res.json({ ok: true });
  });

  r.put('/books/:bid/assignees', need('books.assign'), async (req, res) => {
    const book = await bookFor(db, req, req.params.bid);
    const { userIds } = parse(z.object({ userIds: z.array(z.string().uuid()).max(200) }), req.body);
    const valid = new Set((await db.prepare('SELECT user_id FROM memberships WHERE workspace_id = ?').all(req.ws.id)).map(r => r.user_id));
    const bad = userIds.find(id => !valid.has(id));
    if (bad) throw httpError(400, 'Every assignee must be a member of this workspace.', 'invalid');
    await db.tx(async db => {
      await db.prepare('DELETE FROM book_assignments WHERE book_id = ?').run(book.id);
      const ins = db.prepare('INSERT INTO book_assignments (book_id, user_id) VALUES (?, ?)');
      for (const id of new Set(userIds)) await ins.run(book.id, id);
    });
    await audit(db, req, 'book.assigned', { target: book.id, meta: { count: userIds.length } });
    res.json({ ok: true });
  });

  r.post('/books/:bid/invoices', need('books.update'), async (req, res) => {
    const book = await bookFor(db, req, req.params.bid);
    const b = parse(z.object({ number: z.string().trim().min(1).max(60), issuedOn: day, dueOn: day, amount: paise }), req.body);
    if (b.dueOn < b.issuedOn) throw httpError(400, 'The due date is before the invoice date.', 'invalid');
    const id = C.newId(), now = Date.now();
    const n = (await db.prepare('INSERT INTO invoices (id, workspace_id, book_id, number, issued_on, due_on, amount, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (book_id, number) DO NOTHING')
      .run(id, req.ws.id, book.id, b.number, b.issuedOn, b.dueOn, b.amount, now, now)).changes;
    if (!n) throw httpError(409, `Invoice ${b.number} is already on this customer.`, 'exists');
    await audit(db, req, 'invoice.added', { target: book.id });
    res.json({ ok: true, id });
  });

  r.delete('/books/:bid/invoices/:iid', need('books.update'), async (req, res) => {
    const book = await bookFor(db, req, req.params.bid);
    const n = (await db.prepare('DELETE FROM invoices WHERE id = ? AND book_id = ?').run(req.params.iid, book.id)).changes;
    if (!n) throw httpError(404, 'Invoice not found.', 'not_found');
    await audit(db, req, 'invoice.deleted', { target: book.id });
    res.json({ ok: true });
  });

  // A payment is applied to one invoice, or to the oldest open invoices first.
  r.post('/books/:bid/payments', need('books.update'), async (req, res) => {
    const book = await bookFor(db, req, req.params.bid);
    const b = parse(z.object({ amount: paise, paidOn: day, note: z.string().trim().max(200).optional(), invoiceId: z.string().uuid().optional() }), req.body);
    if (b.paidOn > today()) throw httpError(400, 'The payment date is in the future.', 'invalid');
    const applied = await db.tx(async t => {
      const open = await t.prepare(`SELECT id, number, amount, paid FROM invoices WHERE book_id = ? AND paid < amount ${b.invoiceId ? 'AND id = ?' : ''} ORDER BY due_on, number FOR UPDATE`).all(...[book.id, b.invoiceId].filter(Boolean));
      const due = open.reduce((s, i) => s + i.amount - i.paid, 0);
      if (!open.length) throw httpError(400, 'There is nothing outstanding to apply this to.', 'invalid');
      if (b.amount > due) throw httpError(400, `That is more than the ${rupees(due)} outstanding.`, 'too_much');
      let left = b.amount; const ids = [];
      for (const i of open) {
        const take = Math.min(left, i.amount - i.paid);
        if (!take) break;
        await t.prepare('UPDATE invoices SET paid = paid + ?, updated_at = ? WHERE id = ?').run(take, Date.now(), i.id);
        const pid = C.newId();
        await t.prepare('INSERT INTO payments (id, invoice_id, amount, paid_on, note, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(pid, i.id, take, b.paidOn, b.note || null, req.user.id, Date.now());
        left -= take; ids.push(pid);
      }
      if (b.amount === due && !b.invoiceId) await t.prepare('UPDATE books SET promise_on = NULL, promise_note = NULL WHERE id = ?').run(book.id); // paid up: the promise is kept
      await activity(t, book.id, req.user.id, 'payment', `Payment of ${rupees(b.amount)} received${b.note ? ` (${b.note})` : ''}`);
      return ids;
    });
    await audit(db, req, 'payment.recorded', { target: book.id, meta: { invoices: applied.length } });
    res.json({ ok: true, invoices: applied.length, payments: applied }); // payment ids, so the browser can undo
  });

  r.delete('/books/:bid/payments/:pid', need('books.update'), async (req, res) => {
    const book = await bookFor(db, req, req.params.bid);
    await db.tx(async t => {
      const p = await t.prepare('SELECT p.id, p.amount, p.invoice_id FROM payments p JOIN invoices i ON i.id = p.invoice_id WHERE p.id = ? AND i.book_id = ? FOR UPDATE OF i').get(req.params.pid, book.id);
      if (!p) throw httpError(404, 'Payment not found.', 'not_found');
      await t.prepare('UPDATE invoices SET paid = GREATEST(paid - ?, 0), updated_at = ? WHERE id = ?').run(p.amount, Date.now(), p.invoice_id);
      await t.prepare('DELETE FROM payments WHERE id = ?').run(p.id);
      await activity(t, book.id, req.user.id, 'payment', `Payment of ${rupees(p.amount)} removed`);
    });
    await audit(db, req, 'payment.deleted', { target: book.id });
    res.json({ ok: true });
  });

  // Follow-up log: notes, calls, and payment promises (a promise pauses automatic reminders until its date).
  r.post('/books/:bid/activities', need('books.update'), async (req, res) => {
    const book = await bookFor(db, req, req.params.bid);
    const b = parse(z.object({ kind: z.enum(['note', 'call', 'promise', 'whatsapp']), text: z.string().trim().max(2000).default(''), promiseOn: day.optional() }), req.body);
    if (b.kind === 'promise') {
      if (!b.promiseOn || b.promiseOn < today()) throw httpError(400, 'Pick the date they promised to pay, today or later.', 'invalid');
      await db.prepare('UPDATE books SET promise_on = ?, promise_note = ? WHERE id = ?').run(b.promiseOn, b.text || null, book.id);
    } else if (b.kind === 'whatsapp') b.text = 'Reminder sent on WhatsApp';
    else if (!b.text) throw httpError(400, 'Write something first.', 'invalid');
    await activity(db, book.id, req.user.id, b.kind, b.kind === 'promise' ? `Promised to pay by ${b.promiseOn}${b.text ? `: ${b.text}` : ''}` : b.text, b.kind === 'promise' ? b.promiseOn : null);
    await audit(db, req, 'book.' + b.kind, { target: book.id });
    res.json({ ok: true });
  });

  r.delete('/books/:bid/promise', need('books.update'), async (req, res) => {
    const book = await bookFor(db, req, req.params.bid);
    await db.prepare('UPDATE books SET promise_on = NULL, promise_note = NULL WHERE id = ?').run(book.id);
    await activity(db, book.id, req.user.id, 'promise', 'Promise cleared');
    await audit(db, req, 'book.promise_cleared', { target: book.id });
    res.json({ ok: true });
  });

  // Runs today's automatic reminders for this workspace now, ignoring the 9 am–7 pm window. Same rules as the timer.
  r.post('/reminders/run', need('workspace.update'), async (req, res) => {
    parse(z.object({}).strict(), req.body);
    if (!req.user.email_verified_at) throw httpError(403, 'Confirm your email before sending reminders.', 'unverified');
    if (effectivePlan(req.ws).id === 'free') throw httpError(403, 'Automatic reminders need Pro or Business.', 'plan_limit');
    if (!req.ws.reminders_on) throw httpError(400, 'Turn on automatic reminders and save first.', 'reminders_off');
    limit('remind-run:' + req.ws.id, 10, 86400e3);
    const sent = await remindTick(db, { force: true, ws: req.ws });
    // Why the rest were skipped (counts only), so a test run that sends nothing explains itself.
    const on = today(), days = new Set(parseDays(req.ws.reminder_days)), skipped = { noEmail: 0, paused: 0, promised: 0, emailedToday: 0, notADay: 0 };
    const owing = await db.prepare('SELECT DISTINCT b.* FROM books b JOIN invoices i ON i.book_id = b.id WHERE b.workspace_id = ? AND b.archived_at IS NULL AND i.paid < i.amount').all(req.ws.id);
    for (const b of owing) {
      if (!b.contact_email) skipped.noEmail++;
      else if (b.reminders_paused) skipped.paused++;
      else if (b.promise_on && b.promise_on >= on) skipped.promised++;
      else if (b.last_reminded_on === on) skipped.emailedToday++;
      else if (!(await db.prepare('SELECT due_on FROM invoices WHERE book_id = ? AND paid < amount').all(b.id)).some(i => days.has(daysLate(i.due_on, on)))) skipped.notADay++;
    }
    await audit(db, req, 'reminders.run', { meta: { sent } });
    res.json({ sent, owing: owing.length, skipped });
  });

  r.post('/books/:bid/remind', need('books.update'), async (req, res) => {
    const book = await bookFor(db, req, req.params.bid);
    if (!req.user.email_verified_at) throw httpError(403, 'Confirm your email before sending reminders.', 'unverified');
    if (!book.contact_email) throw httpError(400, 'Add this customer’s email first.', 'no_email');
    limit('remind:' + book.id, 3, 86400e3);
    // caps what one workspace can send, so a new account cannot be used to spam
    limit('remind-ws:' + req.ws.id, effectivePlan(req.ws).id === 'free' ? 30 : 300, 86400e3);
    if (!(await sendReminder(db, req.ws, book, req.user.id))) throw httpError(400, 'Nothing is outstanding for this customer.', 'nothing_due');
    await audit(db, req, 'book.reminded', { target: book.id });
    res.json({ ok: true });
  });

  // New statement link; the old one stops working at once.
  r.post('/books/:bid/link', need('books.update'), async (req, res) => {
    const book = await bookFor(db, req, req.params.bid);
    const b = await db.prepare('UPDATE books SET link_ver = link_ver + 1 WHERE id = ? RETURNING *').get(book.id);
    await audit(db, req, 'book.link_rotated', { target: book.id });
    res.json({ ok: true, statementUrl: linkUrl(b) });
  });

  // Import open invoices from Tally (Bills Receivable) or a spreadsheet; the browser reads the file and sends rows.
  // Customers are matched by name, invoices by number. closeMissing marks open invoices that are not in the file as paid.
  const importRow = z.object({
    customer: z.string().trim().min(1).max(120), email: z.string().trim().max(254).email().or(z.literal('')).optional(),
    phone: z.string().trim().max(30).optional(), number: z.string().trim().min(1).max(60), issuedOn: day, dueOn: day,
    amount: paise, outstanding: z.number().int().min(0).max(1e13).optional(),
  });
  r.post('/import', need('invoices.import'), async (req, res) => {
    const b = parse(z.object({ rows: z.array(importRow).min(1).max(5000), closeMissing: z.boolean().default(false) }), req.body);
    limit('import:' + req.ws.id, 30, 3600e3);
    const now = Date.now(), on = today(), key = s => s.toLowerCase();
    const rows = new Map(b.rows.map(x => [key(x.customer) + '\0' + x.number, x])); // a repeated invoice: the last row wins
    const out = await db.tx(async t => {
      const books = new Map((await t.prepare('SELECT id, name FROM books WHERE workspace_id = ? AND archived_at IS NULL').all(req.ws.id)).map(r => [key(r.name), r.id]));
      const fresh = [...[...rows.values()].filter(x => !books.has(key(x.customer))).reduce((m, x) => m.has(key(x.customer)) ? m : m.set(key(x.customer), x), new Map()).values()]; // first spelling wins
      const plan = effectivePlan(req.ws), u = await usage(t, req.ws.id);
      if (fresh.length && u.books + fresh.length > plan.books) throw httpError(402, `This file has ${fresh.length} new customers and your ${plan.name} plan has room for ${Math.max(0, plan.books - u.books)} more. Upgrade, or import fewer.`, 'plan_limit');
      if (fresh.length) {
        const ids = fresh.map(() => C.newId());
        await t.query(`INSERT INTO books (id, workspace_id, name, contact_email, contact_phone, created_at)
          SELECT u.id, $1, u.name, NULLIF(u.email, ''), NULLIF(u.phone, ''), $2 FROM unnest($3::text[], $4::text[], $5::text[], $6::text[]) AS u(id, name, email, phone)`,
        [req.ws.id, now, ids, fresh.map(x => x.customer), fresh.map(x => x.email || ''), fresh.map(x => (x.phone || '').replace(/[^+\d\s()-]/g, ''))]);
        fresh.forEach((x, i) => books.set(key(x.customer), ids[i]));
      }
      const bookIds = [...new Set([...rows.values()].map(x => books.get(key(x.customer))))];
      const have = new Map((await t.query('SELECT id, book_id, number, paid FROM invoices WHERE book_id = ANY($1) FOR UPDATE', [bookIds])).rows.map(i => [i.book_id + '\0' + i.number, i]));
      const ins = [], upd = [], pays = [], seen = [];
      for (const x of rows.values()) {
        const bookId = books.get(key(x.customer)), cur = have.get(bookId + '\0' + x.number);
        const amount = Math.max(x.amount, x.outstanding ?? 0);
        const paid = x.outstanding === undefined ? Math.min(cur?.paid || 0, amount) : amount - x.outstanding;
        if (!cur) { const id = C.newId(); ins.push([id, bookId, x.number, x.issuedOn, x.dueOn, amount, paid]); seen.push(id); continue; }
        seen.push(cur.id); upd.push([cur.id, x.issuedOn, x.dueOn, amount, paid]);
        if (paid > cur.paid) pays.push([cur.id, paid - cur.paid]); // paid since the last import: counts as collected
      }
      const cols = (a, n) => Array.from({ length: n }, (_, i) => a.map(r => r[i]));
      if (ins.length) await t.query(`INSERT INTO invoices (id, workspace_id, book_id, number, issued_on, due_on, amount, paid, created_at, updated_at)
        SELECT u.id, $1, u.b, u.n, u.i, u.d, u.a, u.p, $2, $2 FROM unnest($3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::bigint[], $9::bigint[]) AS u(id, b, n, i, d, a, p)`, [req.ws.id, now, ...cols(ins, 7)]);
      if (upd.length) await t.query(`UPDATE invoices v SET issued_on = u.i, due_on = u.d, amount = u.a, paid = u.p, updated_at = $1
        FROM unnest($2::text[], $3::text[], $4::text[], $5::bigint[], $6::bigint[]) AS u(id, i, d, a, p) WHERE v.id = u.id`, [now, ...cols(upd, 5)]);
      if (pays.length) await t.query(`INSERT INTO payments (id, invoice_id, amount, paid_on, note, created_by, created_at)
        SELECT gen_random_uuid()::text, u.inv, u.a, $1, 'From import', $2, $3 FROM unnest($4::text[], $5::bigint[]) AS u(inv, a)`, [on, req.user.id, now, ...cols(pays, 2)]);
      let closed = 0;
      if (b.closeMissing) closed = (await t.query(`WITH c AS (SELECT id, amount - paid AS bal FROM invoices WHERE workspace_id = $1 AND paid < amount AND NOT (id = ANY($2))
          AND book_id IN (SELECT id FROM books WHERE workspace_id = $1 AND archived_at IS NULL) FOR UPDATE),
        p AS (INSERT INTO payments (id, invoice_id, amount, paid_on, note, created_by, created_at) SELECT gen_random_uuid()::text, id, bal, $3, 'Not in import, marked paid', $4, $5 FROM c)
        UPDATE invoices v SET paid = v.amount, updated_at = $5 FROM c WHERE v.id = c.id`, [req.ws.id, seen, on, req.user.id, now])).rowCount;
      return { customers: fresh.length, added: ins.length, updated: upd.length, closed };
    });
    await audit(db, req, 'invoices.imported', { meta: out });
    res.json({ ok: true, ...out });
  });

  /* ---------- audit log ---------- */
  r.get('/audit', need('audit.read'), async (req, res) => {
    const before = Number(req.query.before) || Number.MAX_SAFE_INTEGER;
    const rows = await db.prepare(`SELECT a.id, a.action, a.target, a.meta, a.ip, a.created_at, u.name, u.email FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
      WHERE a.workspace_id = ? AND a.id < ? ORDER BY a.id DESC LIMIT 100`).all(req.ws.id, before);
    res.json({ events: rows.map(r => ({ id: r.id, action: r.action, target: r.target, meta: r.meta ? JSON.parse(r.meta) : null, ip: r.ip, at: r.created_at, by: r.name ? `${r.name} <${r.email}>` : 'Deleted user' })) });
  });

  r.get('/plans', (req, res) => res.json({ plans: Object.values(PLANS) }));

  return r;
};
