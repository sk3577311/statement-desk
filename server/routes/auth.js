'use strict';
const { z } = require('zod');
const cfg = require('../config');
const C = require('../crypto');
const { httpError, limit, createSession, destroySession, requirePending } = require('../security');
const { audit, sendMail } = require('../support');

const COMMON = new Set(['password', 'password1', 'password123', '12345678', '123456789', '1234567890', 'qwerty123', 'iloveyou', 'admin123', 'welcome123', 'passw0rd', 'qwertyuiop', '1q2w3e4r5t', 'india@123', 'password@123', 'abcd@1234']);
const email = z.string().trim().toLowerCase().email().max(254);
const password = z.string().min(10, 'Use at least 10 characters.').max(200);
function checkPassword(pw, mail) {
  if (COMMON.has(pw.toLowerCase())) throw httpError(400, 'That password is too common. Choose another.', 'weak_password');
  if (mail && pw.toLowerCase().includes(mail.split('@')[0]) && mail.split('@')[0].length >= 4) throw httpError(400, 'Do not use your email name in your password.', 'weak_password');
}
const parse = (schema, body) => {
  const r = schema.safeParse(body);
  if (!r.success) throw httpError(400, r.error.issues[0].message, 'invalid');
  return r.data;
};
const link = path => `${cfg.APP_URL}/#/${path}`;

module.exports = function authRoutes(db) {
  const r = require('../router')();

  r.post('/signup', async (req, res) => {
    limit('signup:' + req.ip, 10 * cfg.IP_LIMIT_SCALE, 3600e3);
    const b = parse(z.object({
      name: z.string().trim().min(1).max(80), email, password,
      workspaceName: z.string().trim().min(1).max(80).optional(),
      kind: z.enum(['personal', 'firm']).optional(), // ignored: every workspace is a company now
      inviteToken: z.string().max(100).optional(),
    }), req.body);
    checkPassword(b.password, b.email);
    const now = Date.now();
    let invite = null;
    if (b.inviteToken) {
      invite = await db.prepare('SELECT * FROM invites WHERE token_hash = ? AND accepted_at IS NULL AND expires_at > ?').get(C.sha256(b.inviteToken), now);
      if (!invite || invite.email.toLowerCase() !== b.email) throw httpError(400, 'This invitation is invalid, expired, or for a different email address.', 'bad_invite');
    }
    const existing = await db.prepare('SELECT id FROM users WHERE email = ?').get(b.email);
    if (existing) {
      // Do not reveal that the account exists; tell the real owner instead.
      await sendMail(b.email, `Sign-up attempt on ${cfg.APP_NAME}`, `Someone tried to create an account with this email. If it was you, sign in at ${link('login')} or reset your password at ${link('forgot')}.`);
      return res.json({ ok: true, verifyEmail: true });
    }
    const userId = C.newId();
    const hash = await C.hashPassword(b.password);
    await db.tx(async db => {
      await db.prepare('INSERT INTO users (id, email, name, password_hash, email_verified_at, password_changed_at, created_at, mfa_enrol_due) VALUES (?, ?, ?, ?, ?, ?, ?, true)')
        .run(userId, b.email, b.name, hash, invite ? now : null, now, now);
      if (invite) {
        await db.prepare('INSERT INTO memberships (workspace_id, user_id, role, created_at) VALUES (?, ?, ?, ?)').run(invite.workspace_id, userId, invite.role, now);
        await db.prepare('UPDATE invites SET accepted_at = ? WHERE id = ?').run(now, invite.id);
      } else {
        const wsId = C.newId();
        await db.prepare('INSERT INTO workspaces (id, name, kind, plan, trial_ends_at, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(wsId, b.workspaceName || `${b.name}'s company`, 'firm', 'free', cfg.TRIAL_DAYS ? Math.floor(now / 1000) + cfg.TRIAL_DAYS * 86400 : null, now);
        await db.prepare('INSERT INTO memberships (workspace_id, user_id, role, created_at) VALUES (?, ?, ?, ?)').run(wsId, userId, 'owner', now);
      }
    });
    await audit(db, req, 'user.signup', { userId, workspaceId: invite?.workspace_id ?? null, meta: { viaInvite: !!invite } });
    if (invite) {
      await audit(db, req, 'invite.accepted', { userId, workspaceId: invite.workspace_id, target: userId });
      const s = await createSession(db, res, req, userId, true);
      return res.json({ ok: true, signedIn: true, csrf: s.csrf, workspaceId: invite.workspace_id });
    }
    await sendVerification(userId, b.email);
    res.json({ ok: true, verifyEmail: true });
  });

  async function sendVerification(userId, to) {
    const token = C.randomToken();
    await db.prepare('INSERT INTO tokens (token_hash, user_id, purpose, expires_at, created_at) VALUES (?, ?, ?, ?, ?)').run(C.sha256(token), userId, 'verify', Date.now() + 48 * 3600e3, Date.now());
    await sendMail(to, `Confirm your email for ${cfg.APP_NAME}`, `Confirm your email address to finish creating your account:\n\n${link('verify/' + token)}\n\nThis link expires in 48 hours. If you did not sign up, ignore this email.`);
  }

  r.post('/verify', async (req, res) => {
    limit('verify:' + req.ip, 30 * cfg.IP_LIMIT_SCALE, 3600e3);
    const { token } = parse(z.object({ token: z.string().min(10).max(100) }), req.body);
    const t = await db.prepare("SELECT * FROM tokens WHERE token_hash = ? AND purpose = 'verify'").get(C.sha256(token));
    if (!t || t.used_at || t.expires_at < Date.now()) throw httpError(400, 'This link is invalid or has expired. Sign in to get a new one.', 'bad_token');
    await db.prepare('UPDATE tokens SET used_at = ? WHERE token_hash = ?').run(Date.now(), t.token_hash);
    await db.prepare('UPDATE users SET email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?').run(Date.now(), t.user_id);
    await audit(db, req, 'user.email_verified', { userId: t.user_id });
    res.json({ ok: true });
  });

  r.post('/resend-verification', async (req, res) => {
    const { email: e } = parse(z.object({ email }), req.body);
    limit('resend:' + e, 3, 3600e3); limit('resend-ip:' + req.ip, 10 * cfg.IP_LIMIT_SCALE, 3600e3);
    const u = await db.prepare('SELECT * FROM users WHERE email = ?').get(e);
    if (u && !u.email_verified_at && !u.disabled_at) await sendVerification(u.id, u.email);
    res.json({ ok: true });
  });

  r.post('/login', async (req, res) => {
    const b = parse(z.object({ email, password: z.string().min(1).max(200) }), req.body);
    limit('login-ip:' + req.ip, 30 * cfg.IP_LIMIT_SCALE, 10 * 60e3);
    limit('login-email:' + b.email, 10, 15 * 60e3);
    const u = await db.prepare('SELECT * FROM users WHERE email = ?').get(b.email);
    const bad = () => httpError(401, 'Email or password is incorrect.', 'bad_credentials');
    if (!u || u.disabled_at) { await C.dummyVerify(b.password); throw bad(); }
    if (u.locked_until && u.locked_until > Date.now()) { await C.dummyVerify(b.password); throw httpError(429, 'Too many attempts. Wait a few minutes and try again.', 'rate_limited'); }
    if (!(await C.verifyPassword(b.password, u.password_hash))) {
      const n = u.failed_logins + 1;
      await db.prepare('UPDATE users SET failed_logins = ?, locked_until = ? WHERE id = ?').run(n >= 8 ? 0 : n, n >= 8 ? Date.now() + 15 * 60e3 : u.locked_until, u.id);
      await audit(db, req, n >= 8 ? 'user.locked' : 'user.login_failed', { userId: u.id });
      throw bad();
    }
    if (!u.email_verified_at) throw httpError(403, 'Confirm your email first. We can send the link again.', 'unverified');
    await db.prepare('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = ?').run(u.id);
    await destroySession(db, req, res);
    const s = await createSession(db, res, req, u.id, !u.mfa_enabled_at);
    await audit(db, req, u.mfa_enabled_at ? 'user.password_ok_mfa_pending' : 'user.login', { userId: u.id });
    res.json({ ok: true, mfaRequired: !!u.mfa_enabled_at, csrf: s.csrf });
  });

  r.post('/mfa', requirePending, async (req, res) => {
    const { code } = parse(z.object({ code: z.string().trim().min(6).max(20) }), req.body);
    const u = req.user;
    const s = await db.prepare('UPDATE sessions SET mfa_attempts = mfa_attempts + 1 WHERE token_hash = ? RETURNING mfa_attempts').get(req.session.token_hash);
    if (s.mfa_attempts > 5) { await destroySession(db, req, res); await audit(db, req, 'user.mfa_too_many'); throw httpError(429, 'Too many wrong codes. Sign in again.', 'rate_limited'); }
    let ok = false, method = 'totp';
    const clean = code.replace(/\s/g, '');
    if (/^\d{6}$/.test(clean)) {
      const counter = C.verifyTotp(C.decrypt(u.mfa_secret_enc), clean);
      if (counter >= 0 && (u.totp_last_counter == null || counter > u.totp_last_counter)) {
        await db.prepare('UPDATE users SET totp_last_counter = ? WHERE id = ?').run(counter, u.id); ok = true;
      }
    } else {
      method = 'recovery';
      const rc = await db.prepare('SELECT * FROM recovery_codes WHERE user_id = ? AND code_hash = ? AND used_at IS NULL').get(u.id, C.sha256(clean.toLowerCase()));
      if (rc) { await db.prepare('UPDATE recovery_codes SET used_at = ? WHERE user_id = ? AND code_hash = ?').run(Date.now(), u.id, rc.code_hash); ok = true; }
    }
    if (!ok) { await audit(db, req, 'user.mfa_failed'); throw httpError(401, 'That code is not valid. Codes change every 30 seconds.', 'bad_code'); }
    await destroySession(db, req, res);
    const ns = await createSession(db, res, req, u.id, true);
    await audit(db, req, 'user.login', { meta: { mfa: method } });
    res.json({ ok: true, csrf: ns.csrf });
  });

  r.post('/logout', async (req, res) => {
    if (req.user) await audit(db, req, 'user.logout');
    await destroySession(db, req, res);
    res.json({ ok: true });
  });

  r.post('/forgot', async (req, res) => {
    const { email: e } = parse(z.object({ email }), req.body);
    limit('forgot-ip:' + req.ip, 10 * cfg.IP_LIMIT_SCALE, 3600e3); limit('forgot:' + e, 3, 3600e3);
    const u = await db.prepare('SELECT * FROM users WHERE email = ?').get(e);
    if (u && !u.disabled_at) {
      const token = C.randomToken();
      await db.prepare('INSERT INTO tokens (token_hash, user_id, purpose, expires_at, created_at) VALUES (?, ?, ?, ?, ?)').run(C.sha256(token), u.id, 'reset', Date.now() + 3600e3, Date.now());
      await sendMail(u.email, `Reset your ${cfg.APP_NAME} password`, `Use this link to choose a new password:\n\n${link('reset/' + token)}\n\nIt expires in 1 hour and works once. If you did not ask for this, ignore this email; your password has not changed.`);
      await audit(db, req, 'user.reset_requested', { userId: u.id });
    }
    res.json({ ok: true });
  });

  r.post('/reset', async (req, res) => {
    limit('reset-ip:' + req.ip, 20 * cfg.IP_LIMIT_SCALE, 3600e3);
    const b = parse(z.object({ token: z.string().min(10).max(100), password }), req.body);
    const t = await db.prepare("SELECT * FROM tokens WHERE token_hash = ? AND purpose = 'reset'").get(C.sha256(b.token));
    if (!t || t.used_at || t.expires_at < Date.now()) throw httpError(400, 'This reset link is invalid or has expired. Ask for a new one.', 'bad_token');
    const u = await db.prepare('SELECT * FROM users WHERE id = ?').get(t.user_id);
    checkPassword(b.password, u.email);
    const hash = await C.hashPassword(b.password);
    await db.tx(async db => {
      await db.prepare('UPDATE tokens SET used_at = ? WHERE token_hash = ?').run(Date.now(), t.token_hash);
      await db.prepare("UPDATE tokens SET used_at = ? WHERE user_id = ? AND purpose = 'reset' AND used_at IS NULL").run(Date.now(), u.id);
      await db.prepare('UPDATE users SET password_hash = ?, password_changed_at = ?, failed_logins = 0, locked_until = NULL, email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?').run(hash, Date.now(), Date.now(), u.id);
      await db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
    });
    await audit(db, req, 'user.password_reset', { userId: u.id });
    await sendMail(u.email, `Your ${cfg.APP_NAME} password was changed`, `Your password was just reset and every signed-in device was signed out. If this was not you, reset it again immediately at ${link('forgot')}.`);
    res.json({ ok: true });
  });

  return { router: r, checkPassword, parse, email, password, sendVerification };
};
