'use strict';
const helmet = require('helmet');
const cfg = require('./config');
const { sha256, safeEqual, randomToken, newId } = require('./crypto');

class HttpError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code || 'error'; }
}
const httpError = (s, m, c) => new HttpError(s, m, c);

/* ---------- headers ---------- */
function headers() {
  return helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        'default-src': ["'self'"],
        'script-src': ["'self'", 'https://checkout.razorpay.com'],
        'style-src': ["'self'", "'unsafe-inline'"],
        'img-src': ["'self'", 'data:', 'https://*.razorpay.com'],
        'font-src': ["'self'"],
        'connect-src': ["'self'", 'https://api.razorpay.com', 'https://lumberjack.razorpay.com'],
        'frame-src': ['https://api.razorpay.com', 'https://checkout.razorpay.com'],
        'worker-src': ["'self'", 'blob:'],
        'object-src': ["'none'"],
        'base-uri': ["'none'"],
        'form-action': ["'self'"],
        'frame-ancestors': ["'none'"],
        ...(cfg.secureCookies ? { 'upgrade-insecure-requests': [] } : {}),
      },
    },
    strictTransportSecurity: cfg.secureCookies ? { maxAge: 31536000, includeSubDomains: true } : false,
    referrerPolicy: { policy: 'same-origin' },
    crossOriginEmbedderPolicy: false,
  });
}
function permissionsPolicy(req, res, next) {
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(self "https://checkout.razorpay.com" "https://api.razorpay.com")');
  next();
}

/* ---------- rate limiting (in-memory, single instance) ---------- */
const buckets = new Map();
function hit(key, limit, windowMs) {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || b.reset <= now) { b = { count: 0, reset: now + windowMs }; buckets.set(key, b); }
  b.count++;
  return { ok: b.count <= limit, retryAfter: Math.ceil((b.reset - now) / 1000) };
}
function limit(key, max, windowMs) {
  const r = hit(key, max, windowMs);
  if (!r.ok) { const e = httpError(429, 'Too many attempts. Wait a few minutes and try again.', 'rate_limited'); e.retryAfter = r.retryAfter; throw e; }
}
setInterval(() => { const now = Date.now(); for (const [k, b] of buckets) if (b.reset <= now) buckets.delete(k); }, 60000).unref();
const resetLimits = () => buckets.clear();
function globalLimiter(req, res, next) {
  const r = hit('g:' + req.ip, cfg.isTest ? 100000 : 600, 60000);
  if (!r.ok) { res.setHeader('Retry-After', r.retryAfter); return res.status(429).json({ error: 'Too many requests.', code: 'rate_limited' }); }
  next();
}

/* ---------- cookies & sessions ---------- */
function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('='); if (i < 0) continue;
    const k = part.slice(0, i).trim(); if (!k) continue;
    try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* ignore malformed */ }
  }
  return out;
}
function setSessionCookie(res, token, maxAgeMs) {
  const parts = [`${cfg.cookieName}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${Math.floor(maxAgeMs / 1000)}`];
  if (cfg.secureCookies) parts.push('Secure');
  res.append('Set-Cookie', parts.join('; '));
}
function clearSessionCookie(res) {
  res.append('Set-Cookie', `${cfg.cookieName}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${cfg.secureCookies ? '; Secure' : ''}`);
}

async function createSession(db, res, req, userId, mfaPassed) {
  const token = randomToken(32), now = Date.now();
  const row = { token_hash: sha256(token), public_id: newId(), user_id: userId, csrf: randomToken(24), mfa_passed: mfaPassed ? 1 : 0,
    created_at: now, last_seen_at: now, expires_at: now + (mfaPassed ? cfg.SESSION_MAX_MS : 10 * 60e3), ip: req.ip, user_agent: String(req.get('user-agent') || '').slice(0, 200) };
  await db.prepare(`INSERT INTO sessions (token_hash, public_id, user_id, csrf, mfa_passed, created_at, last_seen_at, expires_at, ip, user_agent)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(row.token_hash, row.public_id, row.user_id, row.csrf, row.mfa_passed, row.created_at, row.last_seen_at, row.expires_at, row.ip, row.user_agent);
  setSessionCookie(res, token, row.expires_at - now);
  return row;
}
async function destroySession(db, req, res) {
  if (req.session) await db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(req.session.token_hash);
  clearSessionCookie(res);
}

// Loads req.session and req.user when the cookie is valid. Never throws.
function sessionLoader(db) {
  return async (req, res, next) => {
    try {
    const token = parseCookies(req.headers.cookie)[cfg.cookieName];
    if (!token || token.length > 100) return next();
    const s = await db.prepare('SELECT * FROM sessions WHERE token_hash = ?').get(sha256(token));
    const now = Date.now();
    if (!s) return next();
    if (s.expires_at <= now || (s.mfa_passed && now - s.last_seen_at > cfg.SESSION_IDLE_MS)) {
      await db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(s.token_hash); clearSessionCookie(res); return next();
    }
    const u = await db.prepare('SELECT * FROM users WHERE id = ?').get(s.user_id);
    if (!u || u.disabled_at) { await db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(s.token_hash); clearSessionCookie(res); return next(); }
    if (now - s.last_seen_at > 60e3) await db.prepare('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?').run(now, s.token_hash);
    req.session = s; req.user = u;
    } catch (e) { return next(e); }
    next();
  };
}
// New accounts must finish two-step setup first: until then only the setup routes work.
const ENROL_OK = new Set(['/api/me', '/api/me/mfa/setup', '/api/me/mfa/enable', '/api/auth/logout']);
const requireAuth = (req, res, next) => {
  if (!(req.user && req.session.mfa_passed)) return next(httpError(401, 'Sign in to continue.', 'unauthenticated'));
  if (req.user.mfa_enrol_due && !req.user.mfa_enabled_at && !ENROL_OK.has(req.originalUrl.split('?')[0])) return next(httpError(403, 'Set up two-step sign-in to continue.', 'mfa_enrol'));
  next();
};
const requirePending = (req, res, next) => (req.user && !req.session.mfa_passed ? next() : next(httpError(401, 'Sign in again.', 'unauthenticated')));

/* ---------- CSRF + origin ---------- */
// Every state-changing request needs: a same-origin Origin (or Referer) header, a JSON body, and the session's CSRF token.
function csrf(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.get('origin') || (req.get('referer') ? new URL(req.get('referer')).origin : '');
  if (origin !== cfg.APP_URL) return next(httpError(403, 'Request blocked: wrong origin.', 'bad_origin'));
  if (req.body !== undefined && req.method !== 'DELETE' && !req.is('application/json')) return next(httpError(415, 'Send JSON.', 'bad_content_type'));
  if (req.session) {
    const t = req.get('x-csrf-token');
    if (!t || !safeEqual(t, req.session.csrf)) return next(httpError(403, 'Your session token is missing or out of date. Reload the page.', 'bad_csrf'));
  }
  next();
}

module.exports = { HttpError, httpError, headers, permissionsPolicy, limit, resetLimits, globalLimiter, parseCookies, createSession, destroySession, sessionLoader, requireAuth, requirePending, csrf, clearSessionCookie };
