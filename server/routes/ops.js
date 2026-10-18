'use strict';
const { z } = require('zod');
const cfg = require('../config');
const { httpError } = require('../security');
const { PLANS, effectivePlan, audit } = require('../support');

// Operator console for the product owner. Operators are listed in OPERATOR_EMAILS and must use two-step sign-in.
// It shows account-level data only: never book names, client details or rules.
module.exports = function opsRoutes(db, auth) {
  const r = require('../router')();
  r.use(async (req, res, next) => {
    if (!req.user || !cfg.OPERATOR_EMAILS.includes(req.user.email.toLowerCase())) return next(httpError(404, 'Not found.', 'not_found'));
    if (!req.user.mfa_enabled_at) return next(httpError(403, 'Turn on two-step sign-in to use the operator console.', 'mfa_required'));
    next();
  });

  r.get('/overview', async (req, res) => {
    const day = 86400e3, now = Date.now();
    const workspaces = await db.prepare(`SELECT w.*, (SELECT COUNT(*) FROM memberships m WHERE m.workspace_id = w.id) members,
      (SELECT COUNT(*) FROM books b WHERE b.workspace_id = w.id AND b.archived_at IS NULL) books,
      (SELECT u.email FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = w.id AND m.role = 'owner' ORDER BY m.created_at LIMIT 1) owner_email
      FROM workspaces w ORDER BY w.created_at DESC LIMIT 500`).all();
    const byPlan = { free: 0, pro: 0, firm: 0 };
    let mrr = 0;
    for (const w of workspaces) { const p = effectivePlan(w); byPlan[p.id]++; if (w.sub_status === 'active') mrr += p.priceInr; }
    res.json({
      totals: {
        users: (await db.prepare('SELECT COUNT(*) n FROM users').get()).n,
        signups30d: (await db.prepare('SELECT COUNT(*) n FROM users WHERE created_at > ?').get(now - 30 * day)).n,
        activeUsers7d: (await db.prepare("SELECT COUNT(DISTINCT user_id) n FROM audit_log WHERE action = 'user.login' AND created_at > ?").get(now - 7 * day)).n,
        workspaces: workspaces.length, byPlan, mrrInr: mrr,
      },
      plans: PLANS,
      workspaces: workspaces.map(w => ({ id: w.id, name: w.name, kind: w.kind, plan: effectivePlan(w).id, status: w.sub_status || '', members: w.members, books: w.books, ownerEmail: w.owner_email, createdAt: w.created_at, suspended: !!w.suspended_at })),
    });
  });

  r.post('/workspaces/:id/suspend', async (req, res) => {
    const { suspended } = auth.parse(z.object({ suspended: z.boolean() }), req.body);
    const n = (await db.prepare('UPDATE workspaces SET suspended_at = ? WHERE id = ?').run(suspended ? Date.now() : null, req.params.id)).changes;
    if (!n) throw httpError(404, 'Workspace not found.', 'not_found');
    await audit(db, req, suspended ? 'ops.workspace_suspended' : 'ops.workspace_unsuspended', { workspaceId: null, target: req.params.id });
    res.json({ ok: true });
  });

  r.post('/users/:id/disable', async (req, res) => {
    const { disabled } = auth.parse(z.object({ disabled: z.boolean() }), req.body);
    // nosemgrep: ajinabraham.njsscan.generic.logic_bypass.node_logic_bypass -- guard only; access is already limited to operators with two-step sign-in
    if (req.params.id === req.user.id) throw httpError(400, 'You cannot disable yourself.', 'invalid');
    const n = (await db.prepare('UPDATE users SET disabled_at = ? WHERE id = ?').run(disabled ? Date.now() : null, req.params.id)).changes;
    if (!n) throw httpError(404, 'User not found.', 'not_found');
    if (disabled) await db.prepare('DELETE FROM sessions WHERE user_id = ?').run(req.params.id);
    await audit(db, req, disabled ? 'ops.user_disabled' : 'ops.user_enabled', { workspaceId: null, target: req.params.id });
    res.json({ ok: true });
  });
  return r;
};
