'use strict';
const cfg = require('./config');
const { httpError } = require('./security');

/* ---------- plans ---------- */
// Prices are placeholders: validate them with real customers before launch.
const PLANS = {
  free: { id: 'free', name: 'Free', priceInr: 0, books: 1, seats: 1, blurb: 'One book, one person.' },
  pro: { id: 'pro', name: 'Pro', priceInr: 499, books: 15, seats: 3, blurb: 'Up to 15 books and 3 people.' },
  firm: { id: 'firm', name: 'Firm', priceInr: 2499, books: 150, seats: 15, blurb: 'Up to 150 client books and 15 staff.' },
};
const PAID_OK = new Set(['active', 'authenticated', 'pending']); // pending = retrying a failed charge; keep access during retries
function effectivePlan(ws) {
  if (ws.plan === 'free') return PLANS.free;
  if (PAID_OK.has(ws.sub_status)) return PLANS[ws.plan] || PLANS.free;
  if (ws.sub_status === 'cancelled' && ws.current_period_end && ws.current_period_end * 1000 > Date.now()) return PLANS[ws.plan] || PLANS.free;
  return PLANS.free;
}
function usage(db, wsId) {
  const books = db.prepare('SELECT COUNT(*) n FROM books WHERE workspace_id = ? AND archived_at IS NULL').get(wsId).n;
  const members = db.prepare('SELECT COUNT(*) n FROM memberships WHERE workspace_id = ?').get(wsId).n;
  const invites = db.prepare('SELECT COUNT(*) n FROM invites WHERE workspace_id = ? AND accepted_at IS NULL AND expires_at > ?').get(wsId, Date.now()).n;
  return { books, seats: members + invites, members, pendingInvites: invites };
}

/* ---------- roles & permissions ---------- */
const ROLE_RANK = { viewer: 1, member: 2, admin: 3, owner: 4 };
const PERMS = {
  'workspace.read': 'viewer',
  'workspace.update': 'admin',
  'workspace.delete': 'owner',
  'members.read': 'viewer',
  'members.manage': 'admin',
  'books.create': 'admin',
  'books.update': 'member',      // only assigned books for members
  'books.archive': 'admin',
  'books.assign': 'admin',
  'books.read_all': 'admin',     // admins and owners see every book; others see assigned books
  'months.update': 'member',
  'rules.update': 'member',
  'audit.read': 'admin',
  'billing.read': 'admin',
  'billing.manage': 'owner',
};
const can = (role, perm) => ROLE_RANK[role] >= ROLE_RANK[PERMS[perm]];

// Loads the workspace and the caller's membership, or 404 (not 403) so workspace ids cannot be probed.
function loadWorkspace(db) {
  return (req, res, next) => {
    const m = db.prepare(`SELECT w.*, m.role FROM workspaces w JOIN memberships m ON m.workspace_id = w.id WHERE w.id = ? AND m.user_id = ?`).get(req.params.wid, req.user.id);
    if (!m) return next(httpError(404, 'Workspace not found.', 'not_found'));
    if (m.suspended_at) return next(httpError(403, 'This workspace is suspended. Contact support.', 'suspended'));
    req.ws = m; req.role = m.role;
    next();
  };
}
const need = perm => (req, res, next) => (can(req.role, perm) ? next() : next(httpError(403, 'Your role does not allow this.', 'forbidden')));

function bookFor(db, req, bookId) {
  const b = db.prepare('SELECT * FROM books WHERE id = ? AND workspace_id = ?').get(bookId, req.ws.id);
  if (!b) throw httpError(404, 'Book not found.', 'not_found');
  if (!can(req.role, 'books.read_all')) {
    const a = db.prepare('SELECT 1 FROM book_assignments WHERE book_id = ? AND user_id = ?').get(bookId, req.user.id);
    if (!a) throw httpError(404, 'Book not found.', 'not_found');
  }
  return b;
}

/* ---------- audit ---------- */
function audit(db, req, action, { workspaceId = req?.ws?.id ?? null, target = null, meta = null, userId = req?.user?.id ?? null } = {}) {
  db.prepare('INSERT INTO audit_log (workspace_id, user_id, action, target, meta, ip, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(workspaceId, userId, action, target, meta ? JSON.stringify(meta) : null, req?.ip ?? null, Date.now());
}

/* ---------- mail ---------- */
const outbox = []; // dev/test only
let transport = null;
async function sendMail(to, subject, text) {
  if (cfg.SMTP_URL) {
    if (!transport) transport = require('nodemailer').createTransport(cfg.SMTP_URL);
    await transport.sendMail({ from: cfg.MAIL_FROM, to, subject, text });
    return;
  }
  if (cfg.isProd) throw new Error('SMTP_URL is not configured');
  outbox.push({ to, subject, text, at: Date.now() });
  if (outbox.length > 200) outbox.shift();
  if (!cfg.isTest) console.log(`\n[mail to ${to}] ${subject}\n${text}\n`);
}

module.exports = { PLANS, effectivePlan, usage, ROLE_RANK, can, loadWorkspace, need, bookFor, audit, sendMail, outbox };
