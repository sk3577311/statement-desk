'use strict';
const cfg = require('./config');
const { httpError } = require('./security');

/* ---------- plans ---------- */
// Prices are placeholders: validate them with real customers before launch.
const PLANS = {
  free: { id: 'free', name: 'Free', priceInr: 0, books: 10, seats: 1, blurb: 'Up to 10 customers, one person.' },
  pro: { id: 'pro', name: 'Pro', priceInr: 499, books: 250, seats: 3, blurb: 'Up to 250 customers and 3 people.' },
  firm: { id: 'firm', name: 'Business', priceInr: 2499, books: 2500, seats: 15, blurb: 'Up to 2,500 customers and 15 people.' },
};
const PAID_OK = new Set(['active', 'authenticated', 'pending']); // pending = retrying a failed charge; keep access during retries
const onTrial = ws => !!ws.trial_ends_at && ws.trial_ends_at * 1000 > Date.now(); // trial_ends_at is in seconds, like current_period_end
function paidPlan(ws) {
  if (ws.plan === 'free') return PLANS.free;
  if (PAID_OK.has(ws.sub_status)) return PLANS[ws.plan] || PLANS.free;
  if (ws.sub_status === 'cancelled' && ws.current_period_end && ws.current_period_end * 1000 > Date.now()) return PLANS[ws.plan] || PLANS.free;
  return PLANS.free;
}
function effectivePlan(ws) { const p = paidPlan(ws); return p.id === 'free' && onTrial(ws) ? PLANS.pro : p; }
async function usage(db, wsId) {
  const books = (await db.prepare('SELECT COUNT(*) n FROM books WHERE workspace_id = ? AND archived_at IS NULL').get(wsId)).n;
  const members = (await db.prepare('SELECT COUNT(*) n FROM memberships WHERE workspace_id = ?').get(wsId)).n;
  const invites = (await db.prepare('SELECT COUNT(*) n FROM invites WHERE workspace_id = ? AND accepted_at IS NULL AND expires_at > ?').get(wsId, Date.now())).n;
  return { books, seats: members + invites, members, pendingInvites: invites };
}

/* ---------- roles & permissions ---------- */
const ROLE_RANK = { viewer: 1, member: 2, admin: 3, owner: 4 };
const PERMS = {
  'workspace.read': 'viewer',
  'workspace.update': 'admin',
  'workspace.delete': 'owner',
  'workspace.security': 'owner', // require two-step sign-in for everyone
  'members.read': 'viewer',
  'members.manage': 'admin',
  'books.create': 'admin',       // a book is a customer
  'books.update': 'member',      // only assigned customers for members: details, invoices, payments, notes, reminders
  'books.archive': 'admin',
  'books.assign': 'admin',
  'books.read_all': 'admin',     // admins and owners see every customer; others see assigned ones
  'invoices.import': 'admin',
  'audit.read': 'admin',
  'billing.read': 'admin',
  'billing.manage': 'owner',
};
const can = (role, perm) => ROLE_RANK[role] >= ROLE_RANK[PERMS[perm]];

// Loads the workspace and the caller's membership, or 404 (not 403) so workspace ids cannot be probed.
function loadWorkspace(db) {
  return async (req, res, next) => {
    let m;
    try { m = await db.prepare(`SELECT w.*, m.role FROM workspaces w JOIN memberships m ON m.workspace_id = w.id WHERE w.id = ? AND m.user_id = ?`).get(req.params.wid, req.user.id); } catch (e) { return next(e); }
    if (!m) return next(httpError(404, 'Workspace not found.', 'not_found'));
    if (m.suspended_at) return next(httpError(403, 'This workspace is suspended. Contact support.', 'suspended'));
    req.ws = m; req.role = m.role;
    if (m.require_mfa && !req.user.mfa_enabled_at) return next(httpError(403, 'This workspace requires two-step sign-in. Turn it on in your account to continue.', 'mfa_required'));
    next();
  };
}
const need = perm => (req, res, next) => (can(req.role, perm) ? next() : next(httpError(403, 'Your role does not allow this.', 'forbidden')));

async function bookFor(db, req, bookId) {
  const b = await db.prepare('SELECT * FROM books WHERE id = ? AND workspace_id = ?').get(bookId, req.ws.id);
  if (!b) throw httpError(404, 'Customer not found.', 'not_found');
  if (!can(req.role, 'books.read_all')) {
    const a = await db.prepare('SELECT 1 FROM book_assignments WHERE book_id = ? AND user_id = ?').get(bookId, req.user.id);
    if (!a) throw httpError(404, 'Customer not found.', 'not_found');
  }
  return b;
}

/* ---------- audit ---------- */
async function audit(db, req, action, { workspaceId = req?.ws?.id ?? null, target = null, meta = null, userId = req?.user?.id ?? null } = {}) {
  await db.prepare('INSERT INTO audit_log (workspace_id, user_id, action, target, meta, ip, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(workspaceId, userId, action, target, meta ? JSON.stringify(meta) : null, req?.ip ?? null, Date.now());
}

/* ---------- mail ---------- */
const outbox = []; // dev/test only
let transport = null;
const mailHtml = text => '<div style="font-family:system-ui,sans-serif;font-size:15px;line-height:1.5">' +
  text.split('\n').map(l => l.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])).replace(/(https?:\/\/\S+)/g, '<a href="$1">$1</a>')).join('<br>') + '</div>';
// Email transports, in order: Resend or Brevo HTTP API (work on hosts that block SMTP ports, such as Render's free tier),
// SMTP, then (outside production only) an in-memory outbox printed to the console.
// A refused or failed send is logged with the provider's reason and shown to the user as a clear 502, not a generic 500.
async function sendMail(to, subject, text, replyTo) {
  try { await deliver(to, subject, text, replyTo); } catch (e) {
    console.error(new Date().toISOString(), 'mail failed:', e.message);
    throw httpError(502, 'We could not send the email just now. Try again in a few minutes.', 'mail_failed');
  }
}
async function deliver(to, subject, text, replyTo) {
  // Mailbox providers like a way to opt out; replies go to the business, so that is where "stop" goes.
  const headers = replyTo ? { 'List-Unsubscribe': `<mailto:${replyTo}?subject=Stop%20reminders>` } : undefined;
  if (cfg.RESEND_API_KEY) {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST', headers: { authorization: `Bearer ${cfg.RESEND_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from: cfg.MAIL_FROM, to: [to], subject, text, html: mailHtml(text), ...(replyTo && { reply_to: replyTo }), ...(headers && { headers }) }),
    });
    if (res.status !== 200) throw new Error(`Email provider refused the message (${res.status}): ${(await res.text()).slice(0, 200)}`);
    return;
  }
  if (cfg.BREVO_API_KEY) {
    const from = cfg.MAIL_FROM.match(/^\s*(.*?)\s*<([^>]+)>\s*$/) || [null, cfg.APP_NAME, cfg.MAIL_FROM];
    const html = mailHtml(text);
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST', headers: { 'api-key': cfg.BREVO_API_KEY, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ sender: { name: from[1] || cfg.APP_NAME, email: from[2] }, to: [{ email: to }], subject, textContent: text, htmlContent: html, ...(replyTo && { replyTo: { email: replyTo } }), ...(headers && { headers }) }),
    });
    if (res.status !== 201) throw new Error(`Email provider refused the message (${res.status}): ${(await res.text()).slice(0, 200)}`);
    return;
  }
  if (cfg.SMTP_URL) {
    if (!transport) transport = require('nodemailer').createTransport(cfg.SMTP_URL);
    await transport.sendMail({ from: cfg.MAIL_FROM, to, subject, text, ...(replyTo && { replyTo }), ...(headers && { headers }) });
    return;
  }
  if (cfg.isProd) throw new Error('No email transport configured');
  outbox.push({ to, subject, text, replyTo: replyTo || null, at: Date.now() });
  if (outbox.length > 200) outbox.shift();
  if (!cfg.isTest) console.log(`\n[mail to ${to}] ${subject}\n${text}\n`);
}

module.exports = { PLANS, effectivePlan, paidPlan, onTrial, usage, ROLE_RANK, can, loadWorkspace, need, bookFor, audit, sendMail, outbox };
