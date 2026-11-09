'use strict';
const path = require('node:path');
const express = require('express');
const cfg = require('./config');
const sec = require('./security');
const { loadWorkspace, outbox } = require('./support');

function createApp(db) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', /^\d+$/.test(cfg.TRUST_PROXY) ? Number(cfg.TRUST_PROXY) : cfg.TRUST_PROXY);
  app.use(sec.headers());
  app.use(sec.permissionsPolicy);

  const auth = require('./routes/auth')(db);
  const billing = require('./routes/billing')(db, auth);

  // Webhook first: it needs the unparsed body and is authenticated by its HMAC signature, not a session.
  app.post('/api/billing/webhook', express.raw({ type: '*/*', limit: '256kb' }), async (req, res, next) => { billing.webhook(req, res).catch(next); });

  app.use('/api', sec.globalLimiter, express.json({ limit: '300kb' }), sec.sessionLoader(db));
  app.use('/api', async (req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
  // Auth entry points have no session token yet; they still require a same-origin request.
  const tokenFree = new Set(['/auth/signup', '/auth/login', '/auth/forgot', '/auth/reset', '/auth/verify', '/auth/resend-verification']);
  app.use('/api', async (req, res, next) => {
    if (tokenFree.has(req.path)) { const s = req.session; req.session = undefined; return sec.csrf(req, res, e => { req.session = s; next(e); }); }
    sec.csrf(req, res, next);
  });

  app.use('/api/auth', auth.router);
  app.use('/api', require('./routes/me')(db, auth));
  app.use('/api/ops', sec.requireAuth, require('./routes/ops')(db, auth));
  const wsRouter = require('./routes/workspace')(db, auth);
  app.use('/api/w/:wid', sec.requireAuth, loadWorkspace(db), wsRouter, billing.workspaceRouter);

  if (!cfg.isProd) app.get('/api/dev/outbox', (req, res) => res.json({ mail: outbox }));
  // /livez never touches the database: point uptime pingers here so the free database can still sleep.
  app.get('/livez', (req, res) => res.json({ ok: true }));
  app.get('/healthz', async (req, res) => { try { await db.query('SELECT 1'); res.json({ ok: true, db: true }); } catch { res.status(503).json({ ok: false, db: false }); } });
  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.', code: 'not_found' }));

  const web = path.join(__dirname, '..', 'web');
  // RFC 9116: where to report a vulnerability.
  app.get('/.well-known/security.txt', (req, res) => res.type('text/plain').send(
    `Contact: mailto:${cfg.CONTACT_EMAIL}\nExpires: ${new Date(Date.now() + 180 * 864e5).toISOString()}\nPreferred-Languages: en\nPolicy: ${cfg.APP_URL}/#/security\nCanonical: ${cfg.APP_URL}/.well-known/security.txt\n`));
  app.use(express.static(web, { index: 'index.html', maxAge: 0 /* revalidate via ETag so a deploy never mixes old JS with new CSS */, setHeaders: (res, p) => { if (/\.(woff2)$/.test(p) || p.includes('/vendor/')) res.setHeader('Cache-Control', 'public, max-age=604800'); } }));

  // Errors: known HTTP errors get their message; anything else is logged and hidden.
  app.use((err, req, res, next) => {
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Request too large.', code: 'too_large' });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Malformed JSON.', code: 'invalid' });
    if (err instanceof sec.HttpError) { if (err.retryAfter) res.setHeader('Retry-After', err.retryAfter); return res.status(err.status).json({ error: err.message, code: err.code }); }
    console.error(new Date().toISOString(), req.method, req.path, err);
    res.status(500).json({ error: 'Something went wrong on our side. Try again.', code: 'server_error' });
  });
  return app;
}
module.exports = { createApp };
