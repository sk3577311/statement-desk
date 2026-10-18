'use strict';
const { z } = require('zod');
const cfg = require('../config');
const C = require('../crypto');
const { httpError, limit } = require('../security');
const { PLANS, effectivePlan, usage, ROLE_RANK, can, need, bookFor, audit, sendMail } = require('../support');

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const RULES_MAX_BYTES = 256 * 1024;
const CATS = ['purchase', 'atm', 'fees', 'transfer', 'wallet', 'ccbill', 'income', 'interest', 'refund', 'unknown'];

module.exports = function workspaceRoutes(db, auth) {
  const r = require('../router')();
  const { parse } = auth;
  const email = auth.email;

  const memberRow = (wsId, uid) => db.prepare('SELECT m.*, u.email, u.name FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? AND m.user_id = ?').get(wsId, uid);

  /* ---------- workspace ---------- */
  r.get('/', (req, res) => {
    const w = req.ws, plan = effectivePlan(w);
    res.json({ workspace: { id: w.id, name: w.name, kind: w.kind, createdAt: w.created_at }, role: req.role, plan, usage: usage(db, w.id),
      permissions: Object.fromEntries(['workspace.update', 'workspace.delete', 'members.manage', 'books.create', 'books.archive', 'books.assign', 'audit.read', 'billing.read', 'billing.manage', 'rules.update', 'months.update'].map(p => [p, can(req.role, p)])) });
  });

  r.patch('/', need('workspace.update'), (req, res) => {
    const b = parse(z.object({ name: z.string().trim().min(1).max(80) }), req.body);
    db.prepare('UPDATE workspaces SET name = ? WHERE id = ?').run(b.name, req.ws.id);
    audit(db, req, 'workspace.renamed');
    res.json({ ok: true });
  });

  r.post('/delete', need('workspace.delete'), async (req, res) => {
    const b = parse(z.object({ password: z.string().max(200), confirmName: z.string().max(80) }), req.body);
    limit('confirm:' + req.user.id, 10, 15 * 60e3);
    if (!(await C.verifyPassword(b.password, req.user.password_hash))) throw httpError(401, 'Your password is incorrect.', 'bad_password');
    if (b.confirmName.trim() !== req.ws.name) throw httpError(400, 'Type the workspace name exactly to confirm.', 'confirm_mismatch');
    if (req.ws.razorpay_sub_id && ['active', 'authenticated', 'pending'].includes(req.ws.sub_status)) throw httpError(409, 'Cancel the subscription on the Billing page first.', 'active_subscription');
    db.transaction(() => {
      db.prepare('DELETE FROM audit_log WHERE workspace_id = ?').run(req.ws.id);
      db.prepare('DELETE FROM workspaces WHERE id = ?').run(req.ws.id);
    })();
    audit(db, req, 'workspace.deleted', { workspaceId: null, target: req.ws.id });
    res.json({ ok: true });
  });

  /* ---------- members ---------- */
  r.get('/members', need('members.read'), (req, res) => {
    const members = db.prepare('SELECT u.id, u.name, u.email, m.role, m.created_at, u.mfa_enabled_at FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? ORDER BY m.created_at').all(req.ws.id)
      .map(m => ({ id: m.id, name: m.name, email: m.email, role: m.role, joinedAt: m.created_at, mfa: !!m.mfa_enabled_at }));
    const invites = can(req.role, 'members.manage')
      ? db.prepare('SELECT id, email, role, expires_at, created_at FROM invites WHERE workspace_id = ? AND accepted_at IS NULL AND expires_at > ? ORDER BY created_at DESC').all(req.ws.id, Date.now())
      : [];
    res.json({ members, invites });
  });

  r.patch('/members/:uid', need('members.manage'), (req, res) => {
    const { role } = parse(z.object({ role: z.enum(['owner', 'admin', 'member', 'viewer']) }), req.body);
    const target = memberRow(req.ws.id, req.params.uid);
    if (!target) throw httpError(404, 'Member not found.', 'not_found');
    // Only an owner can create or change owners; admins cannot touch owners or other admins above them.
    if ((role === 'owner' || target.role === 'owner') && req.role !== 'owner') throw httpError(403, 'Only an owner can change ownership.', 'forbidden');
    if (ROLE_RANK[target.role] >= ROLE_RANK[req.role] && req.role !== 'owner') throw httpError(403, 'You cannot change someone at your level or above.', 'forbidden');
    if (target.role === 'owner' && role !== 'owner') {
      const owners = db.prepare("SELECT COUNT(*) n FROM memberships WHERE workspace_id = ? AND role = 'owner'").get(req.ws.id).n;
      if (owners <= 1) throw httpError(409, 'A workspace needs at least one owner. Make someone else an owner first.', 'last_owner');
    }
    db.prepare('UPDATE memberships SET role = ? WHERE workspace_id = ? AND user_id = ?').run(role, req.ws.id, target.user_id);
    audit(db, req, 'member.role_changed', { target: target.user_id, meta: { from: target.role, to: role } });
    res.json({ ok: true });
  });

  r.delete('/members/:uid', (req, res) => {
    const target = memberRow(req.ws.id, req.params.uid);
    if (!target) throw httpError(404, 'Member not found.', 'not_found');
    const self = target.user_id === req.user.id;
    if (!self) {
      if (!can(req.role, 'members.manage')) throw httpError(403, 'Your role does not allow this.', 'forbidden');
      if (ROLE_RANK[target.role] >= ROLE_RANK[req.role] && req.role !== 'owner') throw httpError(403, 'You cannot remove someone at your level or above.', 'forbidden');
    }
    if (target.role === 'owner') {
      const owners = db.prepare("SELECT COUNT(*) n FROM memberships WHERE workspace_id = ? AND role = 'owner'").get(req.ws.id).n;
      if (owners <= 1) throw httpError(409, 'The only owner cannot leave. Make someone else an owner, or delete the workspace.', 'last_owner');
    }
    db.transaction(() => {
      db.prepare('DELETE FROM book_assignments WHERE user_id = ? AND book_id IN (SELECT id FROM books WHERE workspace_id = ?)').run(target.user_id, req.ws.id);
      db.prepare('DELETE FROM memberships WHERE workspace_id = ? AND user_id = ?').run(req.ws.id, target.user_id);
    })();
    audit(db, req, self ? 'member.left' : 'member.removed', { target: target.user_id });
    res.json({ ok: true });
  });

  /* ---------- invites ---------- */
  r.post('/invites', need('members.manage'), async (req, res) => {
    if (!req.user.email_verified_at) throw httpError(403, 'Confirm your email before inviting people.', 'unverified');
    limit('invite:' + req.ws.id, 30, 3600e3);
    const b = parse(z.object({ email, role: z.enum(['admin', 'member', 'viewer']) }), req.body);
    if (b.role === 'admin' && req.role !== 'owner') throw httpError(403, 'Only an owner can invite admins.', 'forbidden');
    const plan = effectivePlan(req.ws), u = usage(db, req.ws.id);
    if (u.seats >= plan.seats) throw httpError(402, `Your ${plan.name} plan includes ${plan.seats} ${plan.seats === 1 ? 'person' : 'people'}. Upgrade to add more.`, 'plan_limit');
    if (db.prepare('SELECT 1 FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? AND u.email = ?').get(req.ws.id, b.email)) throw httpError(409, 'That person is already a member.', 'exists');
    db.prepare('DELETE FROM invites WHERE workspace_id = ? AND email = ? AND accepted_at IS NULL').run(req.ws.id, b.email);
    const token = C.randomToken(), id = C.newId();
    db.prepare('INSERT INTO invites (id, workspace_id, email, role, token_hash, invited_by, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, req.ws.id, b.email, b.role, C.sha256(token), req.user.id, Date.now() + 7 * 86400e3, Date.now());
    await sendMail(b.email, `${req.user.name} invited you to ${req.ws.name} on ${cfg.APP_NAME}`,
      `${req.user.name} (${req.user.email}) invited you to join “${req.ws.name}” as ${b.role}.\n\nAccept: ${cfg.APP_URL}/#/invite/${token}\n\nThe link expires in 7 days.`);
    audit(db, req, 'invite.sent', { target: b.email, meta: { role: b.role } });
    res.json({ ok: true, id });
  });

  r.delete('/invites/:id', need('members.manage'), (req, res) => {
    const n = db.prepare('DELETE FROM invites WHERE id = ? AND workspace_id = ? AND accepted_at IS NULL').run(req.params.id, req.ws.id).changes;
    if (!n) throw httpError(404, 'Invitation not found.', 'not_found');
    audit(db, req, 'invite.revoked', { target: req.params.id });
    res.json({ ok: true });
  });

  /* ---------- books (clients / accounts) ---------- */
  const bookInput = z.object({
    name: z.string().trim().min(1).max(120),
    contactEmail: z.string().trim().max(254).email().or(z.literal('')).optional(),
    contactPhone: z.string().trim().max(30).regex(/^[+\d\s()-]*$/, 'Use digits, spaces, + and - only.').optional(),
    notes: z.string().max(4000).optional(),
  });
  const visibleBooks = req => can(req.role, 'books.read_all')
    ? db.prepare('SELECT * FROM books WHERE workspace_id = ? AND archived_at IS NULL ORDER BY name COLLATE NOCASE').all(req.ws.id)
    : db.prepare('SELECT b.* FROM books b JOIN book_assignments a ON a.book_id = b.id WHERE b.workspace_id = ? AND a.user_id = ? AND b.archived_at IS NULL ORDER BY b.name COLLATE NOCASE').all(req.ws.id, req.user.id);
  const bookOut = (b, extra = {}) => ({ id: b.id, name: b.name, contactEmail: b.contact_email || '', contactPhone: b.contact_phone || '', notes: b.notes || '', createdAt: b.created_at, ...extra });

  r.get('/books', (req, res) => {
    const month = MONTH.test(String(req.query.month)) ? req.query.month : new Date().toISOString().slice(0, 7);
    const books = visibleBooks(req);
    const st = db.prepare('SELECT status, note, updated_at FROM book_months WHERE book_id = ? AND month = ?');
    const asg = db.prepare('SELECT u.id, u.name FROM book_assignments a JOIN users u ON u.id = a.user_id WHERE a.book_id = ? ORDER BY u.name');
    res.json({ month, books: books.map(b => { const s = st.get(b.id, month); return bookOut(b, { status: s?.status || 'awaiting', statusNote: s?.note || '', statusUpdatedAt: s?.updated_at || null, assignees: asg.all(b.id) }); }) });
  });

  r.post('/books', need('books.create'), (req, res) => {
    const b = parse(bookInput, req.body);
    const plan = effectivePlan(req.ws), u = usage(db, req.ws.id);
    const noun = req.ws.kind === 'firm' ? 'client' : 'account';
    if (u.books >= plan.books) throw httpError(402, `Your ${plan.name} plan includes ${plan.books} ${noun}${plan.books === 1 ? '' : 's'}. Upgrade or archive one to add another.`, 'plan_limit');
    const id = C.newId();
    db.prepare('INSERT INTO books (id, workspace_id, name, contact_email, contact_phone, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, req.ws.id, b.name, b.contactEmail || null, b.contactPhone || null, b.notes || null, Date.now());
    audit(db, req, 'book.created', { target: id });
    res.json({ ok: true, id });
  });

  r.get('/books/:bid', (req, res) => {
    const b = bookFor(db, req, req.params.bid);
    const assignees = db.prepare('SELECT u.id, u.name, u.email FROM book_assignments a JOIN users u ON u.id = a.user_id WHERE a.book_id = ?').all(b.id);
    const months = db.prepare('SELECT month, status, note, updated_at FROM book_months WHERE book_id = ? ORDER BY month DESC LIMIT 24').all(b.id);
    res.json({ book: bookOut(b, { assignees, months }), canEdit: can(req.role, 'books.update'), canRules: can(req.role, 'rules.update') });
  });

  r.patch('/books/:bid', need('books.update'), (req, res) => {
    const book = bookFor(db, req, req.params.bid);
    const b = parse(bookInput.partial(), req.body);
    db.prepare('UPDATE books SET name = COALESCE(?, name), contact_email = COALESCE(?, contact_email), contact_phone = COALESCE(?, contact_phone), notes = COALESCE(?, notes) WHERE id = ?')
      .run(b.name ?? null, b.contactEmail ?? null, b.contactPhone ?? null, b.notes ?? null, book.id);
    audit(db, req, 'book.updated', { target: book.id });
    res.json({ ok: true });
  });

  r.post('/books/:bid/archive', need('books.archive'), (req, res) => {
    const book = bookFor(db, req, req.params.bid);
    db.prepare('UPDATE books SET archived_at = ? WHERE id = ?').run(Date.now(), book.id);
    audit(db, req, 'book.archived', { target: book.id });
    res.json({ ok: true });
  });

  r.put('/books/:bid/assignees', need('books.assign'), (req, res) => {
    const book = bookFor(db, req, req.params.bid);
    const { userIds } = parse(z.object({ userIds: z.array(z.string().uuid()).max(200) }), req.body);
    const valid = new Set(db.prepare('SELECT user_id FROM memberships WHERE workspace_id = ?').all(req.ws.id).map(r => r.user_id));
    const bad = userIds.find(id => !valid.has(id));
    if (bad) throw httpError(400, 'Every assignee must be a member of this workspace.', 'invalid');
    db.transaction(() => {
      db.prepare('DELETE FROM book_assignments WHERE book_id = ?').run(book.id);
      const ins = db.prepare('INSERT INTO book_assignments (book_id, user_id) VALUES (?, ?)');
      for (const id of new Set(userIds)) ins.run(book.id, id);
    })();
    audit(db, req, 'book.assigned', { target: book.id, meta: { count: userIds.length } });
    res.json({ ok: true });
  });

  r.put('/books/:bid/months/:month', need('months.update'), (req, res) => {
    const book = bookFor(db, req, req.params.bid);
    if (!MONTH.test(req.params.month)) throw httpError(400, 'Month must look like 2026-10.', 'invalid');
    const b = parse(z.object({ status: z.enum(['awaiting', 'received', 'in_review', 'done']), note: z.string().max(1000).optional() }), req.body);
    db.prepare(`INSERT INTO book_months (book_id, month, status, note, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(book_id, month) DO UPDATE SET status = excluded.status, note = COALESCE(excluded.note, book_months.note), updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
      .run(book.id, req.params.month, b.status, b.note ?? null, req.user.id, Date.now());
    audit(db, req, 'book.month_status', { target: book.id, meta: { month: req.params.month, status: b.status } });
    res.json({ ok: true });
  });

  // Classification rules: merchant names → type, your own-account keywords, per-entry overrides.
  // This is the only statement-derived information the server stores.
  r.get('/books/:bid/rules', (req, res) => {
    const book = bookFor(db, req, req.params.bid);
    const row = db.prepare('SELECT doc, version, updated_at FROM book_rules WHERE book_id = ?').get(book.id);
    res.json({ doc: row ? JSON.parse(row.doc) : { nameRules: {}, overrides: {}, selfKw: '' }, version: row?.version || 0, canEdit: can(req.role, 'rules.update') });
  });
  const rulesSchema = z.object({
    version: z.number().int().min(0),
    doc: z.object({
      nameRules: z.record(z.string().max(200), z.enum(CATS)),
      // Statement lines never reach the server: per-entry overrides must stay in the browser.
      overrides: z.record(z.string(), z.never()).default({}),
      selfKw: z.string().max(2000),
    }),
  });
  r.put('/books/:bid/rules', need('rules.update'), (req, res) => {
    const book = bookFor(db, req, req.params.bid);
    const b = parse(rulesSchema, req.body);
    const json = JSON.stringify(b.doc);
    if (Buffer.byteLength(json) > RULES_MAX_BYTES) throw httpError(413, 'Too many rules saved for this book.', 'too_large');
    const cur = db.prepare('SELECT version FROM book_rules WHERE book_id = ?').get(book.id)?.version || 0;
    if (cur !== b.version) throw httpError(409, 'Someone else changed these rules. Reload the book to get their changes.', 'conflict');
    db.prepare(`INSERT INTO book_rules (book_id, doc, version, updated_by, updated_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(book_id) DO UPDATE SET doc = excluded.doc, version = excluded.version, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
      .run(book.id, json, cur + 1, req.user.id, Date.now());
    audit(db, req, 'book.rules_updated', { target: book.id, meta: { nameRules: Object.keys(b.doc.nameRules).length } });
    res.json({ ok: true, version: cur + 1 });
  });

  // Usage events from the in-browser explorer. Only counts and file type, never amounts or descriptions.
  r.post('/books/:bid/events', (req, res) => {
    const book = bookFor(db, req, req.params.bid);
    limit('events:' + req.user.id, 120, 3600e3);
    const b = parse(z.object({ type: z.enum(['statement_opened', 'export']), rows: z.number().int().min(0).max(1e6), format: z.enum(['xlsx', 'xls', 'csv', 'pdf', 'other']) }), req.body);
    audit(db, req, 'book.' + b.type, { target: book.id, meta: { rows: b.rows, format: b.format } });
    res.json({ ok: true });
  });

  /* ---------- audit log ---------- */
  r.get('/audit', need('audit.read'), (req, res) => {
    const before = Number(req.query.before) || Number.MAX_SAFE_INTEGER;
    const rows = db.prepare(`SELECT a.id, a.action, a.target, a.meta, a.ip, a.created_at, u.name, u.email FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
      WHERE a.workspace_id = ? AND a.id < ? ORDER BY a.id DESC LIMIT 100`).all(req.ws.id, before);
    res.json({ events: rows.map(r => ({ id: r.id, action: r.action, target: r.target, meta: r.meta ? JSON.parse(r.meta) : null, ip: r.ip, at: r.created_at, by: r.name ? `${r.name} <${r.email}>` : 'Deleted user' })) });
  });

  r.get('/plans', (req, res) => res.json({ plans: Object.values(PLANS) }));

  return r;
};
