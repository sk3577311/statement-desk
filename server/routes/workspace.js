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

  const memberRow = async (wsId, uid) => db.prepare('SELECT m.*, u.email, u.name FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? AND m.user_id = ?').get(wsId, uid);

  /* ---------- workspace ---------- */
  r.get('/', async (req, res) => {
    const w = req.ws, plan = effectivePlan(w);
    res.json({ workspace: { id: w.id, name: w.name, kind: w.kind, createdAt: w.created_at, requireMfa: !!w.require_mfa }, role: req.role, plan, usage: await usage(db, w.id),
      permissions: Object.fromEntries(['workspace.update', 'workspace.delete', 'workspace.security', 'members.manage', 'books.create', 'books.archive', 'books.assign', 'audit.read', 'billing.read', 'billing.manage', 'rules.update', 'months.update'].map(p => [p, can(req.role, p)])) });
  });

  r.patch('/', need('workspace.update'), async (req, res) => {
    const b = parse(z.object({ name: z.string().trim().min(1).max(80).optional(), requireMfa: z.boolean().optional() }), req.body);
    if (b.name !== undefined) {
      await db.prepare('UPDATE workspaces SET name = ? WHERE id = ?').run(b.name, req.ws.id);
      await audit(db, req, 'workspace.renamed');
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

  /* ---------- books (clients / accounts) ---------- */
  const bookInput = z.object({
    name: z.string().trim().min(1).max(120),
    contactEmail: z.string().trim().max(254).email().or(z.literal('')).optional(),
    contactPhone: z.string().trim().max(30).regex(/^[+\d\s()-]*$/, 'Use digits, spaces, + and - only.').optional(),
    notes: z.string().max(4000).optional(),
  });
  const visibleBooks = async req => can(req.role, 'books.read_all')
    ? await db.prepare('SELECT * FROM books WHERE workspace_id = ? AND archived_at IS NULL ORDER BY lower(name)').all(req.ws.id)
    : await db.prepare('SELECT b.* FROM books b JOIN book_assignments a ON a.book_id = b.id WHERE b.workspace_id = ? AND a.user_id = ? AND b.archived_at IS NULL ORDER BY lower(b.name)').all(req.ws.id, req.user.id);
  const bookOut = (b, extra = {}) => ({ id: b.id, name: b.name, contactEmail: b.contact_email || '', contactPhone: b.contact_phone || '', notes: b.notes || '', createdAt: b.created_at, ...extra });

  r.get('/books', async (req, res) => {
    const month = MONTH.test(String(req.query.month)) ? req.query.month : new Date().toISOString().slice(0, 7);
    const books = await visibleBooks(req);
    // Three queries in total, whatever the number of books (no per-book round trips to the database).
    const ids = books.map(b => b.id);
    const statuses = ids.length ? await db.query('SELECT book_id, status, note, updated_at FROM book_months WHERE month = $1 AND book_id = ANY($2)', [month, ids]) : { rows: [] };
    const assignees = ids.length ? await db.query('SELECT a.book_id, u.id, u.name FROM book_assignments a JOIN users u ON u.id = a.user_id WHERE a.book_id = ANY($1) ORDER BY u.name', [ids]) : { rows: [] };
    const st = new Map(statuses.rows.map(r => [r.book_id, r]));
    const asg = new Map();
    for (const a of assignees.rows) { if (!asg.has(a.book_id)) asg.set(a.book_id, []); asg.get(a.book_id).push({ id: a.id, name: a.name }); }
    res.json({ month, books: books.map(b => { const s = st.get(b.id); return bookOut(b, { status: s?.status || 'awaiting', statusNote: s?.note || '', statusUpdatedAt: s?.updated_at || null, assignees: asg.get(b.id) || [] }); }) });
  });

  r.post('/books', need('books.create'), async (req, res) => {
    const b = parse(bookInput, req.body);
    const plan = effectivePlan(req.ws), u = await usage(db, req.ws.id);
    const noun = req.ws.kind === 'firm' ? 'client' : 'account';
    if (u.books >= plan.books) throw httpError(402, `Your ${plan.name} plan includes ${plan.books} ${noun}${plan.books === 1 ? '' : 's'}. Upgrade or archive one to add another.`, 'plan_limit');
    const id = C.newId();
    await db.prepare('INSERT INTO books (id, workspace_id, name, contact_email, contact_phone, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, req.ws.id, b.name, b.contactEmail || null, b.contactPhone || null, b.notes || null, Date.now());
    await audit(db, req, 'book.created', { target: id });
    res.json({ ok: true, id });
  });

  r.get('/books/:bid', async (req, res) => {
    const b = await bookFor(db, req, req.params.bid);
    const assignees = await db.prepare('SELECT u.id, u.name, u.email FROM book_assignments a JOIN users u ON u.id = a.user_id WHERE a.book_id = ?').all(b.id);
    const months = await db.prepare('SELECT month, status, note, updated_at FROM book_months WHERE book_id = ? ORDER BY month DESC LIMIT 24').all(b.id);
    // Who last opened a statement here, so others know whom to ask for the file (the file itself never reaches us).
    // ponytail: scans this workspace's audit rows via audit_ws; add an index on (target, action) if logs grow large.
    const lo = await db.prepare(`SELECT a.user_id, a.meta, a.created_at, u.name FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
      WHERE a.workspace_id = ? AND a.target = ? AND a.action = 'book.statement_opened' ORDER BY a.id DESC LIMIT 1`).get(req.ws.id, b.id);
    const m = lo ? JSON.parse(lo.meta || '{}') : null;
    const lastOpened = lo ? { by: lo.name || 'A former member', mine: lo.user_id === req.user.id, at: Number(lo.created_at), rows: m.rows ?? null, format: m.format || null, month: m.month || null } : null;
    res.json({ book: bookOut(b, { assignees, months }), lastOpened, canEdit: can(req.role, 'books.update'), canRules: can(req.role, 'rules.update') });
  });

  r.patch('/books/:bid', need('books.update'), async (req, res) => {
    const book = await bookFor(db, req, req.params.bid);
    const b = parse(bookInput.partial(), req.body);
    await db.prepare('UPDATE books SET name = COALESCE(?, name), contact_email = COALESCE(?, contact_email), contact_phone = COALESCE(?, contact_phone), notes = COALESCE(?, notes) WHERE id = ?')
      .run(b.name ?? null, b.contactEmail ?? null, b.contactPhone ?? null, b.notes ?? null, book.id);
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

  r.put('/books/:bid/months/:month', need('months.update'), async (req, res) => {
    const book = await bookFor(db, req, req.params.bid);
    if (!MONTH.test(req.params.month)) throw httpError(400, 'Month must look like 2026-10.', 'invalid');
    const b = parse(z.object({ status: z.enum(['awaiting', 'received', 'in_review', 'done']), note: z.string().max(1000).optional() }), req.body);
    await db.prepare(`INSERT INTO book_months (book_id, month, status, note, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(book_id, month) DO UPDATE SET status = excluded.status, note = COALESCE(excluded.note, book_months.note), updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
      .run(book.id, req.params.month, b.status, b.note ?? null, req.user.id, Date.now());
    await audit(db, req, 'book.month_status', { target: book.id, meta: { month: req.params.month, status: b.status } });
    res.json({ ok: true });
  });

  // Classification rules: merchant names → type, your own-account keywords, per-entry overrides.
  // This is the only statement-derived information the server stores.
  r.get('/books/:bid/rules', async (req, res) => {
    const book = await bookFor(db, req, req.params.bid);
    const row = await db.prepare('SELECT doc, version, updated_at FROM book_rules WHERE book_id = ?').get(book.id);
    res.json({ doc: row ? JSON.parse(row.doc) : { nameRules: {}, overrides: {}, selfKw: '' }, version: row?.version || 0, canEdit: can(req.role, 'rules.update') });
  });
  const rulesSchema = z.object({
    version: z.number().int().min(0),
    doc: z.object({
      nameRules: z.record(z.string().max(200), z.enum(CATS)),
      // Statement lines never reach the server: per-entry overrides must stay in the browser.
      overrides: z.record(z.string(), z.never()).default({}),
      selfKw: z.string().max(2000),
      // Tally ledger names the firm chose (bank ledger, one per type, one per merchant). Names only, no statement data.
      tally: z.object({ bank: z.string().max(100), ledgers: z.partialRecord(z.enum(CATS), z.string().max(100)), parties: z.record(z.string().min(1).max(200), z.string().min(1).max(100)).optional() }).optional(),
    }),
  });
  r.put('/books/:bid/rules', need('rules.update'), async (req, res) => {
    const book = await bookFor(db, req, req.params.bid);
    const b = parse(rulesSchema, req.body);
    const json = JSON.stringify(b.doc);
    if (Buffer.byteLength(json) > RULES_MAX_BYTES) throw httpError(413, 'Too many rules saved for this book.', 'too_large');
    const cur = (await db.prepare('SELECT version FROM book_rules WHERE book_id = ?').get(book.id))?.version || 0;
    if (cur !== b.version) throw httpError(409, 'Someone else changed these rules. Reload the book to get their changes.', 'conflict');
    await db.prepare(`INSERT INTO book_rules (book_id, doc, version, updated_by, updated_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(book_id) DO UPDATE SET doc = excluded.doc, version = excluded.version, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
      .run(book.id, json, cur + 1, req.user.id, Date.now());
    await audit(db, req, 'book.rules_updated', { target: book.id, meta: { nameRules: Object.keys(b.doc.nameRules).length } });
    res.json({ ok: true, version: cur + 1 });
  });

  // Usage events from the in-browser explorer. Only counts and file type, never amounts or descriptions.
  r.post('/books/:bid/events', async (req, res) => {
    const book = await bookFor(db, req, req.params.bid);
    limit('events:' + req.user.id, 120, 3600e3);
    const b = parse(z.object({ type: z.enum(['statement_opened', 'export']), rows: z.number().int().min(0).max(1e6), format: z.enum(['xlsx', 'xls', 'csv', 'pdf', 'tally', 'other']), month: z.string().regex(MONTH).optional() }), req.body);
    await audit(db, req, 'book.' + b.type, { target: book.id, meta: { rows: b.rows, format: b.format, ...(b.month && { month: b.month }) } });
    // Autopilot: opening a statement for a month that is still awaiting it (or just received) starts the review.
    let status;
    if (b.type === 'statement_opened' && b.month && b.rows > 0 && can(req.role, 'months.update')) {
      const cur = (await db.prepare('SELECT status FROM book_months WHERE book_id = ? AND month = ?').get(book.id, b.month))?.status || 'awaiting';
      if (cur === 'awaiting' || cur === 'received') {
        await db.prepare(`INSERT INTO book_months (book_id, month, status, updated_by, updated_at) VALUES (?, ?, 'in_review', ?, ?)
          ON CONFLICT(book_id, month) DO UPDATE SET status = excluded.status, updated_by = excluded.updated_by, updated_at = excluded.updated_at`).run(book.id, b.month, req.user.id, Date.now());
        await audit(db, req, 'book.month_status', { target: book.id, meta: { month: b.month, status: 'in_review', auto: true } });
        status = 'in_review';
      }
    }
    res.json({ ok: true, ...(status ? { status } : {}) });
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
