'use strict';
const QRCode = require('qrcode');
const { z } = require('zod');
const cfg = require('../config');
const C = require('../crypto');
const { httpError, limit, requireAuth, createSession, destroySession } = require('../security');
const { audit, sendMail, effectivePlan, PLANS } = require('../support');
const plans = Object.values(PLANS).map(({ id, name, priceInr, books, seats }) => ({ id, name, priceInr, books, seats }));

module.exports = function meRoutes(db, auth) {
  const r = require('../router')();
  const { parse, checkPassword, password } = auth;

  // Session state for the app shell. Works for signed-out visitors too.
  r.get('/me', async (req, res) => {
    if (!req.user) return res.json({ user: null, appName: cfg.APP_NAME, trialDays: cfg.TRIAL_DAYS, contactEmail: cfg.CONTACT_EMAIL, plans });
    if (!req.session.mfa_passed) return res.json({ user: null, mfaPending: true, csrf: req.session.csrf, appName: cfg.APP_NAME, contactEmail: cfg.CONTACT_EMAIL });
    const u = req.user;
    const workspaces = (await db.prepare(`SELECT w.id, w.name, w.kind, w.plan, w.sub_status, w.current_period_end, w.trial_ends_at, m.role FROM workspaces w JOIN memberships m ON m.workspace_id = w.id WHERE m.user_id = ? ORDER BY w.created_at`).all(u.id))
      .map(w => ({ id: w.id, name: w.name, kind: w.kind, role: w.role, plan: effectivePlan(w).id }));
    res.json({
      appName: cfg.APP_NAME, csrf: req.session.csrf, contactEmail: cfg.CONTACT_EMAIL, trialDays: cfg.TRIAL_DAYS, plans,
      user: { id: u.id, name: u.name, email: u.email, mfa: !!u.mfa_enabled_at, mfaEnrol: !!(u.mfa_enrol_due && !u.mfa_enabled_at), verified: !!u.email_verified_at, operator: cfg.OPERATOR_EMAILS.includes(u.email.toLowerCase()) },
      workspaces,
      recoveryCodesLeft: u.mfa_enabled_at ? (await db.prepare('SELECT COUNT(*) n FROM recovery_codes WHERE user_id = ? AND used_at IS NULL').get(u.id)).n : null,
    });
  });

  async function confirmPassword(u, pw) {
    limit('confirm:' + u.id, 10, 15 * 60e3);
    if (!pw || !(await C.verifyPassword(pw, u.password_hash))) throw httpError(401, 'Your current password is incorrect.', 'bad_password');
  }

  r.patch('/me', requireAuth, async (req, res) => {
    const b = parse(z.object({ name: z.string().trim().min(1).max(80) }), req.body);
    await db.prepare('UPDATE users SET name = ? WHERE id = ?').run(b.name, req.user.id);
    res.json({ ok: true });
  });

  r.post('/me/password', requireAuth, async (req, res) => {
    const b = parse(z.object({ current: z.string().max(200), next: password }), req.body);
    await confirmPassword(req.user, b.current);
    checkPassword(b.next, req.user.email);
    const hash = await C.hashPassword(b.next);
    await db.prepare('UPDATE users SET password_hash = ?, password_changed_at = ? WHERE id = ?').run(hash, Date.now(), req.user.id);
    await db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(req.user.id, req.session.token_hash);
    await audit(db, req, 'user.password_changed');
    await sendMail(req.user.email, `Your ${cfg.APP_NAME} password was changed`, 'Your password was changed and your other devices were signed out. If this was not you, reset your password now.');
    res.json({ ok: true });
  });

  /* ---------- MFA ---------- */
  r.post('/me/mfa/setup', requireAuth, async (req, res) => {
    if (req.user.mfa_enabled_at) throw httpError(400, 'Two-step sign-in is already on.', 'mfa_on');
    // A refresh must not invalidate the QR code the person already scanned.
    const secret = req.user.mfa_pending_enc ? C.decrypt(req.user.mfa_pending_enc) : C.newTotpSecret();
    if (!req.user.mfa_pending_enc) await db.prepare('UPDATE users SET mfa_pending_enc = ? WHERE id = ?').run(C.encrypt(secret), req.user.id);
    const label = encodeURIComponent(`${cfg.APP_NAME}:${req.user.email}`);
    const url = `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(cfg.APP_NAME)}&algorithm=SHA1&digits=6&period=30`;
    const svg = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
    res.json({ secret, otpauthUrl: url, qrSvg: svg });
  });

  r.post('/me/mfa/enable', requireAuth, async (req, res) => {
    const { code } = parse(z.object({ code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code.') }), req.body);
    limit('mfa-enable:' + req.user.id, 10, 15 * 60e3);
    const u = await db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    if (!u.mfa_pending_enc) throw httpError(400, 'Start setup again.', 'no_setup');
    const secret = C.decrypt(u.mfa_pending_enc);
    const counter = C.verifyTotp(secret, code);
    if (counter < 0) throw httpError(400, 'That code does not match. Check your phone’s clock and try the newest code.', 'bad_code');
    const codes = C.newRecoveryCodes();
    await db.tx(async db => {
      await db.prepare('UPDATE users SET mfa_secret_enc = ?, mfa_pending_enc = NULL, mfa_enabled_at = ?, totp_last_counter = ?, mfa_enrol_due = false WHERE id = ?').run(C.encrypt(secret), Date.now(), counter, u.id);
      await db.prepare('DELETE FROM recovery_codes WHERE user_id = ?').run(u.id);
      const ins = db.prepare('INSERT INTO recovery_codes (user_id, code_hash) VALUES (?, ?)');
      for (const c of codes) await ins.run(u.id, C.sha256(c));
      await db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(u.id, req.session.token_hash);
    });
    await audit(db, req, 'user.mfa_enabled');
    res.json({ ok: true, recoveryCodes: codes });
  });

  r.post('/me/mfa/disable', requireAuth, async (req, res) => {
    const b = parse(z.object({ password: z.string().max(200), code: z.string().trim().max(20) }), req.body);
    await confirmPassword(req.user, b.password);
    const u = req.user;
    if (!u.mfa_enabled_at) throw httpError(400, 'Two-step sign-in is not on.', 'mfa_off');
    const counter = C.verifyTotp(C.decrypt(u.mfa_secret_enc), b.code);
    if (counter < 0) throw httpError(400, 'That code does not match.', 'bad_code');
    await db.prepare('UPDATE users SET mfa_secret_enc = NULL, mfa_enabled_at = NULL, totp_last_counter = NULL WHERE id = ?').run(u.id);
    await db.prepare('DELETE FROM recovery_codes WHERE user_id = ?').run(u.id);
    await audit(db, req, 'user.mfa_disabled');
    await sendMail(u.email, `Two-step sign-in turned off on ${cfg.APP_NAME}`, 'Two-step sign-in was turned off for your account. If this was not you, reset your password and turn it back on.');
    res.json({ ok: true });
  });

  r.post('/me/mfa/recovery-codes', requireAuth, async (req, res) => {
    const b = parse(z.object({ password: z.string().max(200) }), req.body);
    await confirmPassword(req.user, b.password);
    if (!req.user.mfa_enabled_at) throw httpError(400, 'Two-step sign-in is not on.', 'mfa_off');
    const codes = C.newRecoveryCodes();
    await db.tx(async db => {
      await db.prepare('DELETE FROM recovery_codes WHERE user_id = ?').run(req.user.id);
      const ins = db.prepare('INSERT INTO recovery_codes (user_id, code_hash) VALUES (?, ?)');
      for (const c of codes) await ins.run(req.user.id, C.sha256(c));
    });
    await audit(db, req, 'user.recovery_codes_regenerated');
    res.json({ ok: true, recoveryCodes: codes });
  });

  /* ---------- sessions ---------- */
  r.get('/me/sessions', requireAuth, async (req, res) => {
    const rows = await db.prepare('SELECT public_id, created_at, last_seen_at, ip, user_agent, token_hash FROM sessions WHERE user_id = ? AND mfa_passed = 1 ORDER BY last_seen_at DESC').all(req.user.id);
    res.json({ sessions: rows.map(s => ({ id: s.public_id, createdAt: s.created_at, lastSeenAt: s.last_seen_at, ip: s.ip, userAgent: s.user_agent, current: s.token_hash === req.session.token_hash })) });
  });
  r.delete('/me/sessions/:id', requireAuth, async (req, res) => {
    const n = (await db.prepare('DELETE FROM sessions WHERE public_id = ? AND user_id = ? AND token_hash != ?').run(req.params.id, req.user.id, req.session.token_hash)).changes;
    if (!n) throw httpError(404, 'Session not found.', 'not_found');
    await audit(db, req, 'user.session_revoked');
    res.json({ ok: true });
  });
  r.post('/me/sessions/revoke-others', requireAuth, async (req, res) => {
    const n = (await db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(req.user.id, req.session.token_hash)).changes;
    await audit(db, req, 'user.sessions_revoked', { meta: { count: n } });
    res.json({ ok: true, count: n });
  });

  /* ---------- data rights: export and delete ---------- */
  r.get('/me/export', requireAuth, async (req, res) => {
    const u = req.user;
    const memberships = await db.prepare('SELECT workspace_id, role, created_at FROM memberships WHERE user_id = ?').all(u.id);
    const events = await db.prepare('SELECT action, target, workspace_id, ip, created_at FROM audit_log WHERE user_id = ? ORDER BY id DESC LIMIT 5000').all(u.id);
    res.setHeader('Content-Disposition', 'attachment; filename="my-account-data.json"');
    res.json({ exportedAt: new Date().toISOString(), user: { id: u.id, name: u.name, email: u.email, createdAt: u.created_at, emailVerifiedAt: u.email_verified_at, mfaEnabled: !!u.mfa_enabled_at }, memberships, activity: events });
  });

  r.post('/me/delete', requireAuth, async (req, res) => {
    const b = parse(z.object({ password: z.string().max(200) }), req.body);
    await confirmPassword(req.user, b.password);
    const owned = await db.prepare(`SELECT w.id, w.name, (SELECT COUNT(*) FROM memberships m2 WHERE m2.workspace_id = w.id) members FROM workspaces w JOIN memberships m ON m.workspace_id = w.id WHERE m.user_id = ? AND m.role = 'owner'`).all(req.user.id);
    const shared = owned.filter(w => w.members > 1);
    if (shared.length) throw httpError(409, `You own “${shared[0].name}”, which has other members. Make someone else the owner or delete that workspace first.`, 'owns_shared_workspace');
    await db.tx(async db => {
      for (const w of owned) await db.prepare('DELETE FROM workspaces WHERE id = ?').run(w.id);
      await db.prepare('DELETE FROM users WHERE id = ?').run(req.user.id);
    });
    await audit(db, req, 'user.deleted', { meta: { workspacesDeleted: owned.length } });
    await destroySession(db, req, res);
    res.json({ ok: true });
  });

  /* ---------- accept an invitation while signed in ---------- */
  r.post('/invites/accept', requireAuth, async (req, res) => {
    const { token } = parse(z.object({ token: z.string().min(10).max(100) }), req.body);
    const inv = await db.prepare('SELECT * FROM invites WHERE token_hash = ? AND accepted_at IS NULL AND expires_at > ?').get(C.sha256(token), Date.now());
    if (!inv) throw httpError(400, 'This invitation is invalid or has expired. Ask for a new one.', 'bad_invite');
    if (inv.email.toLowerCase() !== req.user.email.toLowerCase()) throw httpError(403, `This invitation was sent to ${inv.email}. Sign in with that address.`, 'wrong_email');
    const exists = await db.prepare('SELECT 1 FROM memberships WHERE workspace_id = ? AND user_id = ?').get(inv.workspace_id, req.user.id);
    await db.tx(async db => {
      if (!exists) await db.prepare('INSERT INTO memberships (workspace_id, user_id, role, created_at) VALUES (?, ?, ?, ?)').run(inv.workspace_id, req.user.id, inv.role, Date.now());
      await db.prepare('UPDATE invites SET accepted_at = ? WHERE id = ?').run(Date.now(), inv.id);
      await db.prepare('UPDATE users SET email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?').run(Date.now(), req.user.id);
    });
    await audit(db, req, 'invite.accepted', { workspaceId: inv.workspace_id, target: req.user.id });
    res.json({ ok: true, workspaceId: inv.workspace_id });
  });

  return r;
};
