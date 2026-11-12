'use strict';
const path = require('node:path');
const express = require('express');
const cfg = require('./config');
const sec = require('./security');
const { loadWorkspace, outbox, audit } = require('./support');
const QRCode = require('qrcode');
const col = require('./collections');
const { z } = require('zod');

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

  // An invoice import carries up to 5000 rows; every other request stays small.
  app.use('/api/w/:wid/import', express.json({ limit: '3mb' }));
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

  // A customer's statement, opened from the link in a reminder. No login: the signed token is the key.
  app.get('/api/public/statement/:token', async (req, res, next) => {
    try {
      sec.limit('statement:' + req.ip, 60, 600e3);
      const b = await col.bookByToken(db, req.params.token);
      const ws = b && await db.prepare('SELECT * FROM workspaces WHERE id = ? AND suspended_at IS NULL').get(b.workspace_id);
      if (!ws) return res.status(404).json({ error: 'This link is no longer valid. Ask the sender for a new one.', code: 'not_found' });
      const st = col.statement(await col.openInvoices(db, b.id), col.today(), ws);
      const upi = st.total ? col.upiLink(ws, st.total, `${b.name.slice(0, 30)} statement`) : null;
      res.setHeader('X-Robots-Tag', 'noindex');
      res.json({ company: ws.name, customer: b.name, today: col.today(), udyam: ws.udyam || null, contact: ws.reply_to || null, ...st, upi,
        qr: upi ? await QRCode.toString(upi, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }) : null });
    } catch (e) { next(e); }
  });

  // The customer answers from the statement link: a date they will pay, a disputed invoice, or a payment already made.
  // Each lands in the follow-up log (and the owner's morning digest). Same-origin JSON only, like every other POST.
  const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(d => !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().startsWith(d), 'Not a real date.');
  const reply = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('promise'), on: day, note: z.string().trim().max(300).default('') }),
    z.object({ kind: z.literal('dispute'), invoice: z.string().trim().min(1).max(60), note: z.string().trim().min(3, 'Tell us what is wrong.').max(500) }),
    z.object({ kind: z.literal('paid'), utr: z.string().trim().regex(/^[A-Za-z0-9]{6,30}$/, 'A UTR or reference is 6 to 30 letters and digits.'), amount: z.number().int().positive().max(1e13), on: day }),
  ]);
  app.post('/api/public/statement/:token/reply', async (req, res, next) => {
    try {
      sec.limit('statement-reply:' + req.ip, 20, 3600e3);
      const b = await col.bookByToken(db, req.params.token);
      const ws = b && await db.prepare('SELECT * FROM workspaces WHERE id = ? AND suspended_at IS NULL').get(b.workspace_id);
      if (!ws) return res.status(404).json({ error: 'This link is no longer valid. Ask the sender for a new one.', code: 'not_found' });
      sec.limit('statement-reply-book:' + b.id, 10, 86400e3);
      const x = auth.parse(reply, req.body), on = col.today();
      const open = await col.openInvoices(db, b.id);
      let text, kind = 'customer', dueOn = null;
      if (x.kind === 'promise') {
        if (x.on < on || x.on > col.addDays(on, 90)) throw sec.httpError(400, 'Pick a date in the next 90 days.', 'invalid');
        if (!open.length) throw sec.httpError(400, 'Nothing is outstanding.', 'invalid');
        await db.prepare('UPDATE books SET promise_on = ?, promise_note = ? WHERE id = ?').run(x.on, 'From the statement link' + (x.note ? `: ${x.note}` : ''), b.id);
        kind = 'promise'; dueOn = x.on; text = `Customer promised on the statement link to pay by ${x.on}${x.note ? `: ${x.note}` : ''}`;
      } else if (x.kind === 'dispute') {
        if (!open.some(i => i.number === x.invoice)) throw sec.httpError(400, 'Pick one of the invoices on this statement.', 'invalid');
        text = `Customer disputed invoice ${x.invoice}: ${x.note}`;
      } else {
        if (x.on > on) throw sec.httpError(400, 'The payment date is in the future.', 'invalid');
        text = `Customer says they paid ${col.rupees(x.amount)} on ${x.on}, reference ${x.utr}. Check the bank and record it.`;
      }
      await db.prepare('INSERT INTO activities (book_id, user_id, kind, text, due_on, created_at) VALUES (?, NULL, ?, ?, ?, ?)').run(b.id, kind, text, dueOn, Date.now());
      await audit(db, req, 'statement.reply', { workspaceId: ws.id, target: b.id, userId: null, meta: { kind: x.kind } });
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  if (!cfg.isProd) app.get('/api/dev/outbox', (req, res) => res.json({ mail: outbox }));
  if (!cfg.isProd) app.get('/api/dev/tick', async (req, res, next) => { try { res.json({ sent: await col.remindTick(db, { force: true }), digests: await col.digestTick(db, { force: true }) }); } catch (e) { next(e); } });
  // /livez never touches the database: point uptime pingers here so the free database can still sleep.
  app.get('/livez', (req, res) => res.json({ ok: true }));
  app.get('/healthz', async (req, res) => { try { await db.query('SELECT 1'); res.json({ ok: true, db: true }); } catch { res.status(503).json({ ok: false, db: false }); } });
  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.', code: 'not_found' }));

  const web = path.join(__dirname, '..', 'web');
  // RFC 9116: where to report a vulnerability.
  app.get('/.well-known/security.txt', (req, res) => res.type('text/plain').send(
    `Contact: mailto:${cfg.CONTACT_EMAIL}\nExpires: ${new Date(Date.now() + 180 * 864e5).toISOString()}\nPreferred-Languages: en\nPolicy: ${cfg.APP_URL}/#/security\nCanonical: ${cfg.APP_URL}/.well-known/security.txt\n`));
  // Only the landing page is a crawlable URL: everything else lives behind '#/' or needs a sign-in.
  app.get('/robots.txt', (req, res) => res.type('text/plain').send(`User-agent: *\nDisallow: /api/\nSitemap: ${cfg.APP_URL}/sitemap.xml\n`));
  app.get('/sitemap.xml', (req, res) => res.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${cfg.APP_URL}/</loc></url></urlset>\n`));
  app.use(express.static(web, { index: 'index.html', maxAge: 0 /* revalidate via ETag so a deploy never mixes old JS with new CSS */, setHeaders: (res, p) => { if (/\.(woff2)$/.test(p) || p.includes('/vendor/')) res.setHeader('Cache-Control', 'public, max-age=604800'); } }));
  app.use((req, res, next) => (req.method === 'GET' || req.method === 'HEAD') && req.accepts('html') ? res.status(404).sendFile(path.join(web, '404.html')) : next());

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
