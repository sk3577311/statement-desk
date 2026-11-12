'use strict';
// API and security tests. Run: npm run test:api
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 3900 + Math.floor(Math.random() * 90);
const BASE = `http://127.0.0.1:${PORT}`;
const WEBHOOK_SECRET = 'whsec_test_123';
let proc, dbUrl;
const testDb = require('./pg-test-db');

before(async () => {
  dbUrl = await testDb.create();
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'index.js')], {
    env: { ...process.env, NODE_ENV: 'test', PORT: String(PORT), APP_URL: BASE, DATABASE_URL: dbUrl, SCRYPT_N: '16384', RAZORPAY_WEBHOOK_SECRET: WEBHOOK_SECRET, OPERATOR_EMAILS: 'ops@example.com', IP_LIMIT_SCALE: '50', TRIAL_DAYS: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.stderr.on('data', d => process.stderr.write(d));
  for (let i = 0; i < 100; i++) { try { if ((await fetch(BASE + '/healthz')).ok) return; } catch {} await new Promise(r => setTimeout(r, 100)); }
  throw new Error('server did not start');
});
after(async () => { proc.kill(); await new Promise(r => setTimeout(r, 300)); await testDb.drop(dbUrl); });

/* ---------- helpers ---------- */
class Client {
  constructor() { this.cookie = ''; this.csrf = ''; }
  async req(method, url, body, { origin = BASE, csrf = this.csrf, headers = {} } = {}) {
    const h = { ...headers };
    if (this.cookie) h.cookie = this.cookie;
    if (origin) h.origin = origin;
    if (csrf) h['x-csrf-token'] = csrf;
    if (body !== undefined) h['content-type'] = 'application/json';
    const res = await fetch(BASE + url, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined, redirect: 'manual' });
    for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const [k, v] = kv.split('='); if (k === 'sid') this.cookie = v ? `sid=${v}` : ''; }
    const data = await res.json().catch(() => null);
    if (data?.csrf) this.csrf = data.csrf;
    return { status: res.status, data, headers: res.headers };
  }
  get(u, o) { return this.req('GET', u, undefined, o); }
  post(u, b = {}, o) { return this.req('POST', u, b, o); }
  put(u, b, o) { return this.req('PUT', u, b, o); }
  patch(u, b, o) { return this.req('PATCH', u, b, o); }
  del(u, o) { return this.req('DELETE', u, undefined, o); }
}
const outbox = async () => (await (await fetch(BASE + '/api/dev/outbox')).json()).mail;
const lastLink = async (to, kind) => { const m = (await outbox()).filter(x => x.to === to && x.text.includes('/#/' + kind + '/')).pop(); return m && m.text.match(new RegExp(`#/${kind}/([A-Za-z0-9_-]+)`))[1]; };
const PW = 'correct-horse-battery-9';
// Fixture accounts skip the forced two-step setup, so the rest of the suite can sign in with a password alone.
const skipEnrol = async email => { const { Pool } = require('pg'); const p = new Pool({ connectionString: dbUrl }); await p.query('UPDATE users SET mfa_enrol_due = false WHERE email = $1', [email]); await p.end(); };
async function account(email, { name = 'Test User' } = {}) {
  const c = new Client();
  const s = await c.post('/api/auth/signup', { name, email, password: PW, workspaceName: name + ' Co' });
  assert.equal(s.status, 200, JSON.stringify(s.data));
  const token = await lastLink(email, 'verify');
  assert.equal((await c.post('/api/auth/verify', { token })).status, 200);
  const l = await c.post('/api/auth/login', { email, password: PW });
  assert.equal(l.status, 200, JSON.stringify(l.data));
  await skipEnrol(email);
  const me = await c.get('/api/me');
  c.user = me.data.user; c.ws = me.data.workspaces[0].id;
  return c;
}
// TOTP generator, independent of the server implementation
function totp(secret, t = Date.now()) {
  const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = 0, val = 0; const bytes = [];
  for (const ch of secret) { val = (val << 5) | B32.indexOf(ch); bits += 5; if (bits >= 8) { bytes.push((val >>> (bits - 8)) & 255); bits -= 8; } }
  const buf = Buffer.alloc(8); buf.writeBigUInt64BE(BigInt(Math.floor(t / 30000)));
  const h = crypto.createHmac('sha1', Buffer.from(bytes)).update(buf).digest(); const o = h[19] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0');
}

/* ---------- tests ---------- */
test('security headers are set', async () => {
  const r = await fetch(BASE + '/');
  const csp = r.headers.get('content-security-policy');
  assert.match(csp, /default-src 'self'/); assert.match(csp, /frame-ancestors 'none'/); assert.match(csp, /object-src 'none'/);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(r.headers.get('x-powered-by'), null);
});

test('signed-out visitors get the plan prices the server charges (landing page reads them)', async () => {
  const { plans } = await (await fetch(BASE + '/api/me')).json();
  const price = Object.fromEntries(plans.map(p => [p.id, p.priceInr]));
  assert.deepEqual(price, { free: 0, pro: 499, firm: 2499 });
});

test('crawlers: robots.txt, sitemap and a real 404 page; unknown API paths stay JSON', async () => {
  assert.match(await (await fetch(BASE + '/robots.txt')).text(), /Disallow: \/api\/[\s\S]*Sitemap: http.*\/sitemap\.xml/);
  assert.match(await (await fetch(BASE + '/sitemap.xml')).text(), /<loc>http[^<]*\/<\/loc>/);
  const nf = await fetch(BASE + '/no/such/page', { headers: { accept: 'text/html' } });
  assert.equal(nf.status, 404); assert.match(await nf.text(), /Page not found/);
  const api = await fetch(BASE + '/api/no-such', { headers: { accept: 'text/html' } });
  assert.equal(api.status, 404); assert.equal((await api.json()).code, 'not_found');
});

test('signup does not reveal whether an email is registered', async () => {
  await account('enum@example.com');
  const a = await new Client().post('/api/auth/signup', { name: 'X', email: 'enum@example.com', password: PW });
  const b = await new Client().post('/api/auth/signup', { name: 'X', email: 'fresh@example.com', password: PW });
  assert.deepEqual(a.data, b.data);
  assert.equal(a.status, b.status);
});

test('weak and common passwords are rejected', async () => {
  assert.equal((await new Client().post('/api/auth/signup', { name: 'X', email: 'w1@example.com', password: 'short' })).status, 400);
  assert.equal((await new Client().post('/api/auth/signup', { name: 'X', email: 'w2@example.com', password: 'password123' })).data.code, 'weak_password');
  assert.equal((await new Client().post('/api/auth/signup', { name: 'X', email: 'w3@example.com', password: 'password@123' })).data.code, 'weak_password');
});

test('unverified accounts cannot sign in; wrong password and unknown email look the same', async () => {
  const c = new Client();
  await c.post('/api/auth/signup', { name: 'U', email: 'unv@example.com', password: PW });
  assert.equal((await c.post('/api/auth/login', { email: 'unv@example.com', password: PW })).data.code, 'unverified');
  const wrong = await c.post('/api/auth/login', { email: 'unv@example.com', password: 'nope-nope-nope' });
  const missing = await c.post('/api/auth/login', { email: 'nobody@example.com', password: 'nope-nope-nope' });
  assert.equal(wrong.status, 401); assert.deepEqual(wrong.data, missing.data);
});

test('session cookie is HttpOnly and SameSite; logout invalidates it', async () => {
  const c = new Client();
  await account('cookie@example.com');
  const res = await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE }, body: JSON.stringify({ email: 'cookie@example.com', password: PW }) });
  const sc = res.headers.getSetCookie().join(';');
  assert.match(sc, /HttpOnly/); assert.match(sc, /SameSite=Lax/);
  c.cookie = sc.match(/sid=[^;]+/)[0]; c.csrf = (await res.json()).csrf;
  assert.equal((await c.get('/api/me')).data.user.email, 'cookie@example.com');
  const saved = c.cookie;
  await c.post('/api/auth/logout');
  c.cookie = saved;
  assert.equal((await c.get('/api/me')).data.user, null, 'old cookie must not work after logout');
});

test('CSRF: state changes need same origin and the session token', async () => {
  const c = await account('csrf@example.com');
  assert.equal((await c.patch('/api/me', { name: 'A' }, { csrf: '' })).data.code, 'bad_csrf');
  assert.equal((await c.patch('/api/me', { name: 'A' }, { csrf: 'forged' })).data.code, 'bad_csrf');
  assert.equal((await c.patch('/api/me', { name: 'A' }, { origin: 'https://evil.example' })).data.code, 'bad_origin');
  assert.equal((await c.patch('/api/me', { name: 'A' }, { origin: '' })).data.code, 'bad_origin');
  assert.equal((await new Client().post('/api/auth/login', { email: 'csrf@example.com', password: PW }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await c.patch('/api/me', { name: 'A' })).status, 200);
});

test('brute force: account locks after repeated wrong passwords', async () => {
  await account('brute@example.com');
  const c = new Client();
  let last;
  for (let i = 0; i < 9; i++) last = await c.post('/api/auth/login', { email: 'brute@example.com', password: 'wrong-password-' + i });
  assert.equal(last.status, 429);
  assert.equal((await c.post('/api/auth/login', { email: 'brute@example.com', password: PW })).status, 429, 'correct password still refused while locked');
});

test('MFA: setup, sign-in requires code, replay refused, recovery code works once', async () => {
  const c = await account('mfa@example.com');
  const setup = await c.post('/api/me/mfa/setup');
  assert.match(setup.data.qrSvg, /^<svg/);
  const secret = setup.data.secret;
  assert.equal((await c.post('/api/me/mfa/enable', { code: '000000' })).status, 400);
  const en = await c.post('/api/me/mfa/enable', { code: totp(secret) });
  assert.equal(en.status, 200); assert.equal(en.data.recoveryCodes.length, 10);
  // sign in again
  const d = new Client();
  const l = await d.post('/api/auth/login', { email: 'mfa@example.com', password: PW });
  assert.equal(l.data.mfaRequired, true);
  assert.equal((await d.get('/api/w/' + c.ws)).status, 401, 'password alone must not grant access');
  assert.equal((await d.get('/api/me')).data.user, null);
  const usedCode = totp(secret, Date.now() + 30000); // next step: not yet used by enable
  assert.equal((await d.post('/api/auth/mfa', { code: usedCode })).status, 200);
  assert.equal((await d.get('/api/me')).data.user.mfa, true);
  // replay of the same code in a new login is refused
  const e = new Client();
  await e.post('/api/auth/login', { email: 'mfa@example.com', password: PW });
  assert.equal((await e.post('/api/auth/mfa', { code: usedCode })).status, 401, 'TOTP replay refused');
  const rc = en.data.recoveryCodes[0];
  assert.equal((await e.post('/api/auth/mfa', { code: rc })).status, 200);
  const f = new Client();
  await f.post('/api/auth/login', { email: 'mfa@example.com', password: PW });
  assert.equal((await f.post('/api/auth/mfa', { code: rc })).status, 401, 'recovery code works once');
  // too many wrong codes kills the pending session
  for (let i = 0; i < 5; i++) await f.post('/api/auth/mfa', { code: '111111' });
  assert.equal((await f.post('/api/auth/mfa', { code: '111111' })).status, 401);
});

test('password reset: single use, signs out all sessions, no account enumeration', async () => {
  const c = await account('reset@example.com');
  const a = await new Client().post('/api/auth/forgot', { email: 'reset@example.com' });
  const b = await new Client().post('/api/auth/forgot', { email: 'ghost@example.com' });
  assert.deepEqual(a.data, b.data);
  const token = await lastLink('reset@example.com', 'reset');
  const n = new Client();
  assert.equal((await n.post('/api/auth/reset', { token, password: 'a-brand-new-password-42' })).status, 200);
  assert.equal((await n.post('/api/auth/reset', { token, password: 'another-new-password-43' })).status, 400, 'token is single use');
  assert.equal((await c.get('/api/me')).data.user, null, 'existing session revoked');
  assert.equal((await n.post('/api/auth/login', { email: 'reset@example.com', password: 'a-brand-new-password-42' })).status, 200);
});

// India date, offset by whole days (the server keeps dates as YYYY-MM-DD in IST)
const day = (off = 0) => new Date(Date.now() + 5.5 * 3600e3 + off * 86400e3).toISOString().slice(0, 10);
const sql = async (q, p) => { const pg = new (require('pg').Client)({ connectionString: dbUrl }); await pg.connect(); try { return (await pg.query(q, p)).rows; } finally { await pg.end(); } };
const inv = (c, book, number, amount, dueOff = 10, issuedOff = -20) => c.post(`/api/w/${c.ws}/books/${book}/invoices`, { number, issuedOn: day(issuedOff), dueOn: day(dueOff), amount });
const tokenOf = url => url.split('#/s/')[1];

test('tenant isolation: another company cannot read or change my customers, invoices or payments', async () => {
  const a = await account('alice@example.com');
  const b = await account('bob@example.com');
  const book = (await a.post(`/api/w/${a.ws}/books`, { name: 'Alice Client', contactEmail: 'pay@alice-client.example' })).data.id;
  const iid = (await inv(a, book, 'A-1', 100000)).data.id;
  assert.equal((await a.post(`/api/w/${a.ws}/books/${book}/payments`, { amount: 1000, paidOn: day() })).status, 200);
  const pid = (await a.get(`/api/w/${a.ws}/books/${book}`)).data.payments[0].id;
  const x = `/api/w/${b.ws}/books/${book}`;
  assert.equal((await b.get(`/api/w/${a.ws}`)).status, 404);
  assert.equal((await b.get(`/api/w/${a.ws}/books`)).status, 404);
  assert.equal((await b.get(`/api/w/${a.ws}/audit`)).status, 404);
  assert.equal((await b.post(`/api/w/${a.ws}/import`, { rows: [{ customer: 'Alice Client', number: 'A-1', issuedOn: day(-1), dueOn: day(), amount: 1 }] })).status, 404);
  for (const [m, u, body] of [['get', x], ['patch', x, { name: 'Mine now' }], ['post', x + '/invoices', { number: 'B-1', issuedOn: day(), dueOn: day(), amount: 5 }],
    ['del', `${x}/invoices/${iid}`], ['post', x + '/payments', { amount: 5, paidOn: day() }], ['del', `${x}/payments/${pid}`],
    ['post', x + '/activities', { kind: 'note', text: 'hi' }], ['del', x + '/promise'], ['post', x + '/remind'], ['post', x + '/link'],
    ['put', x + '/assignees', { userIds: [] }], ['post', x + '/archive']]) {
    assert.equal((await b[m](u, body)).status, 404, `${m} ${u.replace(b.ws, 'B').replace(book, 'A-book')}`);
  }
  // An invoice id from my own customer cannot be used to delete someone else's
  const mine = (await b.post(`/api/w/${b.ws}/books`, { name: 'Bob Client' })).data.id;
  assert.equal((await b.del(`/api/w/${b.ws}/books/${mine}/invoices/${iid}`)).status, 404);
  assert.equal((await b.del(`/api/w/${b.ws}/books/${mine}/payments/${pid}`)).status, 404);
  // Importing the same customer name creates Bob's own customer and leaves Alice's untouched
  assert.equal((await b.post(`/api/w/${b.ws}/import`, { rows: [{ customer: 'Alice Client', number: 'A-1', issuedOn: day(-1), dueOn: day(), amount: 1 }], closeMissing: true })).data.customers, 1);
  const ad = (await a.get(`/api/w/${a.ws}/books/${book}`)).data;
  assert.deepEqual(ad.invoices.map(i => [i.number, i.amount, i.paid]), [['A-1', 100000, 1000]]);
  assert.equal(ad.book.name, 'Alice Client');
  assert.deepEqual((await b.get(`/api/w/${b.ws}/books`)).data.books.map(x => x.name).sort(), ['Alice Client', 'Bob Client']);
});

test('invoices and payments: duplicates refused, payments go to the oldest invoice first, promises clear when paid', async () => {
  const c = await account('ledger@example.com');
  const b = (await c.post(`/api/w/${c.ws}/books`, { name: 'Sharma Traders' })).data.id;
  const base = `/api/w/${c.ws}/books/${b}`;
  assert.equal((await inv(c, b, 'INV-2', 50000, 5)).status, 200);
  assert.equal((await inv(c, b, 'INV-1', 100000, -12)).status, 200);
  assert.equal((await inv(c, b, 'INV-1', 1, 1)).status, 409, 'same number twice');
  assert.equal((await c.post(base + '/invoices', { number: 'X', issuedOn: day(), dueOn: day(-1), amount: 5 })).status, 400, 'due before issued');
  assert.equal((await c.post(base + '/invoices', { number: 'X', issuedOn: '2026-02-30', dueOn: day(), amount: 5 })).status, 400, 'not a real date');
  assert.equal((await c.post(base + '/invoices', { number: 'X', issuedOn: day(), dueOn: day(), amount: -5 })).status, 400);
  let dash = (await c.get(`/api/w/${c.ws}/books`)).data;
  assert.deepEqual(dash.totals, { outstanding: 150000, overdue: 100000, collected: 0, customers: 1, late: 1 });
  assert.equal(dash.ageing.d30, 100000); assert.equal(dash.ageing.current, 50000);
  assert.equal(dash.books[0].daysLate, 12);

  assert.equal((await c.post(base + '/activities', { kind: 'promise', promiseOn: day(-1) })).status, 400, 'promise in the past');
  assert.equal((await c.post(base + '/activities', { kind: 'promise', promiseOn: day(3), text: 'after GST refund' })).status, 200);
  assert.equal((await c.get(base)).data.book.promiseOn, day(3));
  assert.equal((await c.post(base + '/activities', { kind: 'note', text: '' })).status, 400);

  assert.equal((await c.post(base + '/payments', { amount: 150001, paidOn: day() })).status, 400, 'more than outstanding');
  assert.equal((await c.post(base + '/payments', { amount: 1, paidOn: day(2) })).status, 400, 'future date');
  assert.equal((await c.post(base + '/payments', { amount: 120000, paidOn: day(), note: 'NEFT 4471' })).data.invoices, 2);
  let d = (await c.get(base)).data;
  assert.deepEqual(Object.fromEntries(d.invoices.map(i => [i.number, i.balance])), { 'INV-1': 0, 'INV-2': 30000 });
  assert.equal(d.book.promiseOn, day(3), 'part payment keeps the promise');
  // undo the second slice, then pay the rest
  const slice = d.payments.find(p => p.invoice === 'INV-2');
  assert.equal((await c.del(`${base}/payments/${slice.id}`)).status, 200);
  assert.equal((await c.get(base)).data.invoices.find(i => i.number === 'INV-2').balance, 50000);
  assert.equal((await c.post(base + '/payments', { amount: 50000, paidOn: day() })).status, 200);
  d = (await c.get(base)).data;
  assert.equal(d.book.promiseOn, null, 'paid in full: promise kept and cleared');
  assert.equal((await c.post(base + '/payments', { amount: 1, paidOn: day() })).status, 400, 'nothing left');
  dash = (await c.get(`/api/w/${c.ws}/books`)).data;
  assert.equal(dash.totals.outstanding, 0); assert.equal(dash.totals.collected, 150000);
  const iid = d.invoices.find(i => i.number === 'INV-2').id;
  assert.equal((await c.del(`${base}/invoices/${iid}`)).status, 200);
  assert.deepEqual((await c.get(base)).data.invoices.map(i => i.number), ['INV-1']);
  const acts = (await c.get(`/api/w/${c.ws}/audit`)).data.events.map(e => e.action);
  for (const a of ['invoice.added', 'invoice.deleted', 'payment.recorded', 'payment.deleted', 'book.promise']) assert.ok(acts.includes(a), 'audit has ' + a);
});

test('import: creates customers, updates part-payments, closes missing invoices, respects plan limits', async () => {
  const c = await account('import@example.com');
  const url = `/api/w/${c.ws}/import`;
  const row = (customer, number, amount, outstanding, dueOff = -5) => ({ customer, number, issuedOn: day(dueOff - 30), dueOn: day(dueOff), amount, outstanding });
  let r = await c.post(url, { rows: [row('Nova Retail', 'N-1', 1000, 1000), row('nova retail', 'N-2', 2000, 2000), row('Kapoor & Sons', 'K-1', 500, 500), row('Kapoor & Sons', 'K-1', 600, 600)] });
  assert.deepEqual({ ...r.data, ok: undefined }, { ok: undefined, customers: 2, added: 3, updated: 0, closed: 0 }, 'names match ignoring case; a repeated row counts once');
  const books = (await c.get(`/api/w/${c.ws}/books`)).data.books;
  assert.deepEqual(books.map(b => [b.name, b.outstanding]).sort(), [['Kapoor & Sons', 600], ['Nova Retail', 3000]]);
  // Second import: N-1 part paid, N-2 gone (paid), K-1 unchanged, a new invoice
  r = await c.post(url, { rows: [row('Nova Retail', 'N-1', 1000, 400), row('Kapoor & Sons', 'K-1', 600, 600), row('Kapoor & Sons', 'K-2', 900, 900, 3)], closeMissing: true });
  assert.deepEqual([r.data.customers, r.data.added, r.data.updated, r.data.closed], [0, 1, 2, 1]);
  const nova = books.find(b => b.name === 'Nova Retail').id;
  const d = (await c.get(`/api/w/${c.ws}/books/${nova}`)).data;
  assert.deepEqual(d.invoices.map(i => [i.number, i.balance]).sort(), [['N-1', 400], ['N-2', 0]]);
  assert.deepEqual(d.payments.map(p => [p.invoice, p.amount, p.note]).sort(), [['N-1', 600, 'From import'], ['N-2', 2000, 'Not in import, marked paid']]);
  assert.equal((await c.get(`/api/w/${c.ws}/books`)).data.totals.collected, 2600, 'payments found by import count as collected');
  assert.equal((await c.post(url, { rows: [{ ...row('X', 'X-1', 5, 5), dueOn: 'soon' }] })).status, 400);
  assert.equal((await c.post(url, { rows: [] })).status, 400);
  // Free plan: 10 customers
  const many = Array.from({ length: 9 }, (_, i) => row('Shop ' + i, 'S-' + i, 100, 100));
  r = await c.post(url, { rows: many });
  assert.equal(r.status, 402, 'two existing plus nine new is over 10'); assert.equal(r.data.code, 'plan_limit');
  assert.equal((await c.get(`/api/w/${c.ws}/books`)).data.books.length, 2, 'nothing half-imported');
  assert.equal((await c.post(url, { rows: many.slice(0, 8) })).data.customers, 8);
  assert.equal((await c.get(`/api/w/${c.ws}/audit`)).data.events.filter(e => e.action === 'invoices.imported').length, 3);
});

test('statement link: shows only that customer, pay link and QR, rotates and dies on archive', async () => {
  const c = await account('links@example.com');
  assert.equal((await c.patch(`/api/w/${c.ws}`, { upiId: 'not a upi id' })).status, 400);
  assert.equal((await c.patch(`/api/w/${c.ws}`, { udyam: 'UDYAM-12' })).status, 400);
  assert.equal((await c.patch(`/api/w/${c.ws}`, { reminderDays: [0.5] })).status, 400);
  assert.equal((await c.patch(`/api/w/${c.ws}`, { upiId: 'links@okbank', udyam: 'udyam-mh-01-0001234', replyTo: 'accounts@links.example', reminderDays: [30, -3, 1, 1] })).status, 200);
  const w = (await c.get(`/api/w/${c.ws}`)).data.workspace;
  assert.deepEqual([w.upiId, w.udyam, w.replyTo, w.reminderDays], ['links@okbank', 'UDYAM-MH-01-0001234', 'accounts@links.example', [-3, 1, 30]]);
  const one = (await c.post(`/api/w/${c.ws}/books`, { name: 'One & Co' })).data.id, two = (await c.post(`/api/w/${c.ws}/books`, { name: 'Two Ltd' })).data.id;
  await inv(c, one, 'O-1', 123456, -3); await inv(c, one, 'O-2', 1000, 9); await inv(c, two, 'T-1', 999999);
  const url = (await c.get(`/api/w/${c.ws}/books/${one}`)).data.statementUrl;
  const pub = new Client(), path = t => '/api/public/statement/' + t;
  let s = await pub.get(path(tokenOf(url)));
  assert.equal(s.status, 200);
  assert.equal(s.headers.get('x-robots-tag'), 'noindex');
  assert.deepEqual(s.data.lines.map(l => l.number), ['O-1', 'O-2']);
  assert.equal(s.data.total, 124456); assert.equal(s.data.overdue, 123456);
  assert.equal(s.data.customer, 'One & Co'); assert.equal(s.data.udyam, 'UDYAM-MH-01-0001234');
  assert.match(s.data.upi, /^upi:\/\/pay\?pa=links%40okbank&.*am=1244\.56/);
  assert.match(s.data.qr, /^<svg/);
  assert.ok(!JSON.stringify(s.data).includes('T-1'), 'other customers never shown');
  const [id, sig] = tokenOf(url).split('.');
  assert.equal((await pub.get(path(`${two}.${sig}`))).status, 404, 'signature is per customer');
  assert.equal((await pub.get(path(id + '.' + 'A'.repeat(sig.length)))).status, 404);
  assert.equal((await pub.get(path('nonsense'))).status, 404);
  const fresh = (await c.post(`/api/w/${c.ws}/books/${one}/link`)).data.statementUrl;
  assert.notEqual(fresh, url);
  assert.equal((await pub.get(path(tokenOf(url)))).status, 404, 'old link stops working');
  assert.equal((await pub.get(path(tokenOf(fresh)))).status, 200);
  await c.post(`/api/w/${c.ws}/books/${one}/archive`);
  assert.equal((await pub.get(path(tokenOf(fresh)))).status, 404, 'archived customer: link off');
});

test('reminders: manual send needs an email; automatic ones respect plan, days, promises, pauses and send once a day', async () => {
  const c = await account('remind@example.com');
  await c.patch(`/api/w/${c.ws}`, { replyTo: 'ar@remind.example', udyam: 'UDYAM-KA-02-0000042', reminderDays: [1, 7] });
  const b = (await c.post(`/api/w/${c.ws}/books`, { name: 'Late Payer' })).data.id, base = `/api/w/${c.ws}/books/${b}`;
  await inv(c, b, 'L-1', 250000, -1);
  assert.equal((await c.post(base + '/remind')).data.code, 'no_email');
  await c.patch(base, { contactEmail: 'ap@latepayer.example' });
  assert.equal((await c.post(base + '/remind')).status, 200);
  const m = (await outbox()).filter(x => x.to === 'ap@latepayer.example').pop();
  assert.equal(m.replyTo, 'ar@remind.example');
  assert.match(m.text, /₹2,500/); assert.match(m.text, /43B\(h\)/); assert.match(m.text, /#\/s\//);
  assert.equal((await c.get(base)).data.activities[0].kind, 'reminder');
  const sentTo = async () => (await outbox()).filter(x => x.to === 'ap@latepayer.example').length;
  const tick = async () => (await (await fetch(BASE + '/api/dev/tick')).json()).sent;
  const reset = () => sql('UPDATE books SET last_reminded_on = NULL WHERE id = $1', [b]);
  await reset();
  await c.patch(`/api/w/${c.ws}`, { remindersOn: true });
  let before = await sentTo(); await tick();
  assert.equal(await sentTo(), before, 'Free plan: no automatic reminders');
  await sql('UPDATE workspaces SET trial_ends_at = $1 WHERE id = $2', [Math.floor(Date.now() / 1000) + 86400, c.ws]);
  await tick();
  assert.equal(await sentTo(), before + 1, 'one day late, day 1 is on the list');
  await tick();
  assert.equal(await sentTo(), before + 1, 'never twice in a day');
  await reset();
  await c.post(base + '/activities', { kind: 'promise', promiseOn: day(2) });
  await tick(); assert.equal(await sentTo(), before + 1, 'waits for the promised date');
  await c.del(base + '/promise');
  await c.patch(base, { remindersPaused: true });
  await tick(); assert.equal(await sentTo(), before + 1, 'paused customer');
  await c.patch(base, { remindersPaused: false });
  await c.patch(`/api/w/${c.ws}`, { reminderDays: [3] });
  await tick(); assert.equal(await sentTo(), before + 1, 'not a reminder day');
  await c.patch(`/api/w/${c.ws}`, { reminderDays: [1] });
  await tick(); assert.equal(await sentTo(), before + 2);
  // manual: three per customer per day (the first was sent above)
  assert.equal((await c.post(base + '/remind')).status, 200);
  assert.equal((await c.post(base + '/remind')).status, 200);
  assert.equal((await c.post(base + '/remind')).status, 429);
  before = await sentTo();
  await c.post(base + '/payments', { amount: 250000, paidOn: day() });
  await reset(); await tick();
  assert.equal(await sentTo(), before, 'paid up: nothing to remind');
});

test('send due reminders now: owner runs today’s reminders for one workspace only', async () => {
  const c = await account('runnow@example.com'), other = await account('runnow-other@example.com');
  const run = (who, ws = who.ws) => who.post(`/api/w/${ws}/reminders/run`, {});
  const b = (await c.post(`/api/w/${c.ws}/books`, { name: 'Due Today', contactEmail: 'ap@duetoday.example' })).data.id;
  await inv(c, b, 'R-1', 100000, -1);
  assert.equal((await run(c)).data.code, 'plan_limit', 'Free plan');
  await sql('UPDATE workspaces SET trial_ends_at = $1 WHERE id = ANY($2)', [Math.floor(Date.now() / 1000) + 86400, [c.ws, other.ws]]);
  assert.equal((await run(c)).data.code, 'reminders_off');
  await c.patch(`/api/w/${c.ws}`, { remindersOn: true, reminderDays: [1] });
  assert.equal((await run(other, c.ws)).status, 404, 'another company cannot run mine');
  const ob = (await other.post(`/api/w/${other.ws}/books`, { name: 'Theirs', contactEmail: 'ap@theirs.example' })).data.id;
  await inv(other, ob, 'T-1', 100000, -1);
  await other.patch(`/api/w/${other.ws}`, { remindersOn: true, reminderDays: [1] });
  assert.equal((await run(c)).data.sent, 1);
  assert.equal((await outbox()).filter(x => x.to === 'ap@theirs.example').length, 0, 'only my workspace');
  const again = (await run(c)).data;
  assert.equal(again.sent, 0, 'once a day per customer');
  assert.deepEqual(again.skipped, { noEmail: 0, paused: 0, promised: 0, emailedToday: 1, notADay: 0 });
  assert.ok((await c.get(`/api/w/${c.ws}/audit`)).data.events.some(e => e.action === 'reminders.run'));
});

test('roles: invites, member sees only assigned customers, viewer is read-only, admin limits', async () => {
  const owner = await account('owner@example.com');
  const subId = (await owner.post(`/api/w/${owner.ws}/billing/checkout`, { plan: 'firm' })).data.subscriptionId;
  assert.equal((await owner.get(`/api/w/${owner.ws}/billing`)).data.mode, 'dev');
  assert.equal((await owner.post(`/api/w/${owner.ws}/billing/verify`, { razorpay_payment_id: 'pay_x', razorpay_subscription_id: subId, razorpay_signature: 'forged' })).status, 400);
  assert.equal((await owner.post(`/api/w/${owner.ws}/billing/verify`, { razorpay_payment_id: 'pay_x', razorpay_subscription_id: subId, razorpay_signature: 'dev' })).status, 200);
  assert.equal((await owner.get(`/api/w/${owner.ws}`)).data.plan.id, 'firm');

  const b1 = (await owner.post(`/api/w/${owner.ws}/books`, { name: 'Client One' })).data.id;
  const b2 = (await owner.post(`/api/w/${owner.ws}/books`, { name: 'Client Two' })).data.id;
  await inv(owner, b1, 'C1-1', 10000); await inv(owner, b2, 'C2-1', 20000);
  for (const [mail, role] of [['staff@example.com', 'member'], ['view@example.com', 'viewer'], ['adm@example.com', 'admin']]) {
    assert.equal((await owner.post(`/api/w/${owner.ws}/invites`, { email: mail, role })).status, 200);
  }
  const join = async (mail) => {
    const token = await lastLink(mail, 'invite');
    const c = new Client();
    const s = await c.post('/api/auth/signup', { name: mail.split('@')[0], email: mail, password: PW, inviteToken: token });
    assert.equal(s.data.signedIn, true); await skipEnrol(mail); c.ws = owner.ws; c.user = (await c.get('/api/me')).data.user; return c;
  };
  const staff = await join('staff@example.com'), viewer = await join('view@example.com'), admin = await join('adm@example.com');
  const reuse = await new Client().post('/api/auth/signup', { name: 'x', email: 'other@example.com', password: PW, inviteToken: await lastLink('staff@example.com', 'invite') });
  assert.equal(reuse.status, 400);

  const w = owner.ws;
  assert.equal((await staff.get(`/api/w/${w}/books`)).data.books.length, 0, 'member sees nothing until assigned');
  assert.equal((await staff.get(`/api/w/${w}/books/${b1}`)).status, 404);
  assert.equal((await owner.put(`/api/w/${w}/books/${b1}/assignees`, { userIds: [staff.user.id, viewer.user.id] })).status, 200);
  const sd = (await staff.get(`/api/w/${w}/books`)).data;
  assert.deepEqual(sd.books.map(b => b.name), ['Client One']);
  assert.equal(sd.totals.outstanding, 10000, 'totals cover only my customers');
  assert.equal((await staff.get(`/api/w/${w}/books/${b2}`)).status, 404, 'unassigned customer hidden');
  assert.equal((await staff.post(`/api/w/${w}/books/${b2}/payments`, { amount: 1, paidOn: day() })).status, 404);
  assert.equal((await staff.post(`/api/w/${w}/books/${b1}/payments`, { amount: 1000, paidOn: day() })).status, 200, 'member records payments');
  assert.equal((await staff.post(`/api/w/${w}/books/${b1}/activities`, { kind: 'call', text: 'Spoke to accounts' })).status, 200);
  assert.equal((await staff.post(`/api/w/${w}/books`, { name: 'Sneaky' })).status, 403, 'member cannot create customers');
  assert.equal((await staff.post(`/api/w/${w}/import`, { rows: [{ customer: 'Z', number: 'Z', issuedOn: day(), dueOn: day(), amount: 1 }] })).status, 403, 'member cannot import');
  assert.equal((await staff.patch(`/api/w/${w}`, { remindersOn: true })).status, 403);
  assert.equal((await staff.post(`/api/w/${w}/invites`, { email: 'x@example.com', role: 'viewer' })).status, 403);
  assert.equal((await staff.get(`/api/w/${w}/audit`)).status, 403);
  assert.equal((await staff.post(`/api/w/${w}/billing/checkout`, { plan: 'pro' })).status, 403);

  const vd = (await viewer.get(`/api/w/${w}/books/${b1}`)).data;
  assert.equal(vd.canEdit, false); assert.equal(vd.activities[0].kind, 'call');
  for (const [m, u, body] of [['post', '/payments', { amount: 1, paidOn: day() }], ['post', '/invoices', { number: 'V', issuedOn: day(), dueOn: day(), amount: 1 }],
    ['post', '/activities', { kind: 'note', text: 'x' }], ['post', '/remind'], ['post', '/link'], ['patch', '', { name: 'x' }]]) {
    assert.equal((await viewer[m](`/api/w/${w}/books/${b1}${u}`, body)).status, 403, `viewer ${m} ${u}`);
  }
  assert.equal((await admin.post(`/api/w/${w}/import`, { rows: [{ customer: 'Client Two', number: 'C2-2', issuedOn: day(), dueOn: day(), amount: 1 }] })).status, 200, 'admin imports');

  assert.equal((await admin.patch(`/api/w/${w}/members/${owner.user.id}`, { role: 'viewer' })).status, 403);
  assert.equal((await admin.patch(`/api/w/${w}/members/${staff.user.id}`, { role: 'owner' })).status, 403);
  assert.equal((await admin.patch(`/api/w/${w}/members/${staff.user.id}`, { role: 'viewer' })).status, 200);
  assert.equal((await owner.del(`/api/w/${w}/members/${owner.user.id}`)).status, 409, 'last owner cannot leave');
  assert.equal((await owner.del(`/api/w/${w}/members/${staff.user.id}`)).status, 200);
  assert.equal((await staff.get(`/api/w/${w}/books`)).status, 404);
  const actions = (await owner.get(`/api/w/${w}/audit`)).data.events.map(e => e.action);
  for (const a of ['member.removed', 'member.role_changed', 'book.assigned', 'invite.sent', 'book.created', 'payment.recorded', 'book.call', 'invoices.imported']) assert.ok(actions.includes(a), 'audit has ' + a);
});

test('plan limits enforced on the server', async () => {
  const c = await account('free@example.com');
  for (let i = 0; i < 10; i++) assert.equal((await c.post(`/api/w/${c.ws}/books`, { name: 'C' + i })).status, 200);
  const r = await c.post(`/api/w/${c.ws}/books`, { name: 'Eleven' });
  assert.equal(r.status, 402); assert.equal(r.data.code, 'plan_limit');
  assert.equal((await c.post(`/api/w/${c.ws}/invites`, { email: 'friend@example.com', role: 'viewer' })).status, 402, 'free plan has one seat');
});

test('free Pro trial: Pro limits until it ends, then Free', async () => {
  const c = await account('trial@example.com');
  assert.equal((await new Client().get('/api/me')).data.trialDays, 0, 'trial length is public for the landing page');
  const end = Math.floor(Date.now() / 1000) + 30 * 86400;
  await sql('UPDATE workspaces SET trial_ends_at = $1 WHERE id = $2', [end, c.ws]);
  assert.equal((await c.get(`/api/w/${c.ws}`)).data.plan.id, 'pro');
  assert.equal((await c.get(`/api/w/${c.ws}/billing`)).data.trialEndsAt, end);
  for (let i = 0; i < 11; i++) assert.equal((await c.post(`/api/w/${c.ws}/books`, { name: 'T' + i })).status, 200, 'trial gets Pro limits');
  await sql('UPDATE workspaces SET trial_ends_at = $1 WHERE id = $2', [end - 31 * 86400, c.ws]);
  assert.equal((await c.get(`/api/w/${c.ws}`)).data.plan.id, 'free', 'trial over: Free');
  assert.equal((await c.post(`/api/w/${c.ws}/books`, { name: 'Twelve' })).status, 402);
});

test('owners can require two-step sign-in for the whole workspace', async () => {
  const owner = await account('strict@example.com');
  const pg = new (require('pg').Client)({ connectionString: dbUrl }); await pg.connect();
  await pg.query('UPDATE workspaces SET trial_ends_at = $1 WHERE id = $2', [Math.floor(Date.now() / 1000) + 86400, owner.ws]); // Pro seats
  await pg.end();
  assert.equal((await owner.patch(`/api/w/${owner.ws}`, { requireMfa: true })).status, 400, 'owner must use two-step first');
  const secret = (await owner.post('/api/me/mfa/setup')).data.secret;
  assert.equal((await owner.post('/api/me/mfa/enable', { code: totp(secret) })).status, 200);
  assert.equal((await owner.post(`/api/w/${owner.ws}/invites`, { email: 'strict-admin@example.com', role: 'admin' })).status, 200);
  const admin = new Client();
  assert.equal((await admin.post('/api/auth/signup', { name: 'Ad', email: 'strict-admin@example.com', password: PW, inviteToken: await lastLink('strict-admin@example.com', 'invite') })).data.signedIn, true);
  await skipEnrol('strict-admin@example.com');
  assert.equal((await admin.patch(`/api/w/${owner.ws}`, { requireMfa: true })).status, 403, 'admins cannot change it');
  assert.equal((await owner.patch(`/api/w/${owner.ws}`, { requireMfa: true })).status, 200);
  assert.equal((await owner.get(`/api/w/${owner.ws}`)).data.workspace.requireMfa, true);
  const blocked = await admin.get(`/api/w/${owner.ws}/books`);
  assert.equal(blocked.status, 403); assert.equal(blocked.data.code, 'mfa_required');
  const s2 = (await admin.post('/api/me/mfa/setup')).data.secret;
  assert.equal((await admin.post('/api/me/mfa/enable', { code: totp(s2) })).status, 200, 'account pages stay reachable');
  assert.equal((await admin.get(`/api/w/${owner.ws}/books`)).status, 200);
  const other = await account('strict-other@example.com');
  assert.equal((await other.patch(`/api/w/${owner.ws}`, { requireMfa: false })).status, 404, 'other tenants get 404');
});

test('Razorpay webhook: signature required, duplicates ignored, stale events ignored', async () => {
  const c = await account('hook@example.com');
  const subId = (await c.post(`/api/w/${c.ws}/billing/checkout`, { plan: 'pro' })).data.subscriptionId;
  const send = async (event, status, createdAt, { sig, id = crypto.randomUUID(), end = createdAt + 30 * 86400 } = {}) => {
    const body = JSON.stringify({ event, created_at: createdAt, payload: { subscription: { entity: { id: subId, status, current_end: end, notes: [] } } } });
    const s = sig ?? crypto.createHmac('sha256', WEBHOOK_SECRET).update(body).digest('hex');
    return fetch(BASE + '/api/billing/webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'x-razorpay-signature': s, 'x-razorpay-event-id': id }, body });
  };
  const t = Math.floor(Date.now() / 1000);
  assert.equal((await send('subscription.activated', 'active', t, { sig: 'deadbeef' })).status, 400);
  assert.equal((await send('subscription.activated', 'active', t, { id: 'evt_1' })).status, 200);
  assert.equal((await c.get(`/api/w/${c.ws}`)).data.plan.id, 'pro');
  assert.equal((await (await send('subscription.activated', 'active', t, { id: 'evt_1' })).json()).duplicate, true);
  assert.equal((await send('subscription.halted', 'halted', t + 100, { id: 'evt_2' })).status, 200);
  assert.equal((await c.get(`/api/w/${c.ws}`)).data.plan.id, 'free', 'halted subscription loses paid plan');
  await send('subscription.charged', 'active', t + 50, { id: 'evt_3' }); // older than the halt: ignored
  assert.equal((await c.get(`/api/w/${c.ws}`)).data.plan.id, 'free', 'out-of-order event ignored');
  await send('subscription.activated', 'active', t + 200, { id: 'evt_4' });
  await send('subscription.cancelled', 'cancelled', t + 300, { id: 'evt_5' });
  assert.equal((await c.get(`/api/w/${c.ws}`)).data.plan.id, 'pro', 'cancelled keeps the plan until the paid period ends');
  await send('subscription.cancelled', 'cancelled', t + 400, { id: 'evt_6', end: t - 60 });
  assert.equal((await c.get(`/api/w/${c.ws}`)).data.plan.id, 'free', 'cancelled and period over: Free');
});

test('cancelling moves the workspace to cancelled, Free once the period ends', async () => {
  const c = await account('quit@example.com');
  const subId = (await c.post(`/api/w/${c.ws}/billing/checkout`, { plan: 'pro' })).data.subscriptionId;
  await c.post(`/api/w/${c.ws}/billing/verify`, { razorpay_payment_id: 'pay_x', razorpay_subscription_id: subId, razorpay_signature: 'dev' });
  assert.equal((await c.post(`/api/w/${c.ws}/billing/cancel`, {})).status, 200);
  const b = (await c.get(`/api/w/${c.ws}/billing`)).data;
  assert.equal(b.status, 'cancelled');
  assert.equal(b.plan.id, 'pro', 'paid period still running');
  assert.equal((await c.post(`/api/w/${c.ws}/billing/cancel`, {})).status, 409, 'nothing left to cancel');
  // resume: new subscription continues after the paid period
  const again = (await c.post(`/api/w/${c.ws}/billing/checkout`, { plan: 'pro' })).data.subscriptionId;
  assert.equal((await c.post(`/api/w/${c.ws}/billing/verify`, { razorpay_payment_id: 'pay_y', razorpay_subscription_id: again, razorpay_signature: 'dev' })).status, 200);
  const r = (await c.get(`/api/w/${c.ws}/billing`)).data;
  assert.equal(r.status, 'active');
  assert.ok(r.currentPeriodEnd > b.currentPeriodEnd, 'resumed period starts after the one already paid');
});

test('operator console requires listed email and MFA, hides customer data', async () => {
  const normal = await account('normal@example.com');
  assert.equal((await normal.get('/api/ops/overview')).status, 404);
  const ops = await account('ops@example.com');
  assert.equal((await ops.get('/api/ops/overview')).data.code, 'mfa_required');
  const secret = (await ops.post('/api/me/mfa/setup')).data.secret;
  await ops.post('/api/me/mfa/enable', { code: totp(secret) });
  const o = await ops.get('/api/ops/overview');
  assert.equal(o.status, 200);
  assert.ok(o.data.totals.users >= 2);
  assert.ok(!JSON.stringify(o.data).includes('Alice Client'), 'no customer names in operator view');
  const target = o.data.workspaces.find(w => w.ownerEmail === 'normal@example.com');
  await ops.post(`/api/ops/workspaces/${target.id}/suspend`, { suspended: true });
  assert.equal((await normal.get(`/api/w/${normal.ws}`)).data.code, 'suspended');
});

test('data rights: export my data and delete account', async () => {
  const c = await account('gone@example.com');
  const ex = await c.get('/api/me/export');
  assert.equal(ex.data.user.email, 'gone@example.com');
  assert.equal((await c.post('/api/me/delete', { password: 'wrong' })).status, 401);
  assert.equal((await c.post('/api/me/delete', { password: PW })).status, 200);
  assert.equal((await new Client().post('/api/auth/login', { email: 'gone@example.com', password: PW })).status, 401);
});

test('input hardening: malformed JSON, oversized body, non-JSON content type', async () => {
  const c = await account('hard@example.com');
  const bad = await fetch(BASE + '/api/me', { method: 'PATCH', headers: { cookie: c.cookie, origin: BASE, 'x-csrf-token': c.csrf, 'content-type': 'application/json' }, body: '{nope' });
  assert.equal(bad.status, 400);
  const big = await fetch(BASE + '/api/me', { method: 'PATCH', headers: { cookie: c.cookie, origin: BASE, 'x-csrf-token': c.csrf, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'x'.repeat(400000) }) });
  assert.equal(big.status, 413);
  const form = await fetch(BASE + '/api/me', { method: 'PATCH', headers: { cookie: c.cookie, origin: BASE, 'x-csrf-token': c.csrf, 'content-type': 'text/plain' }, body: 'name=x' });
  assert.equal(form.status, 415);
  const x = await c.post(`/api/w/${c.ws}/books`, { name: '<img src=x onerror=alert(1)>' });
  assert.equal(x.status, 200, 'stored as text; the UI must escape it');
});

test('receivables desk: today queue, credit limits, GST and MSME interest, insights, undo, tenant isolation', async () => {
  const c = await account('desk@example.com'), other = await account('desk-other@example.com');
  await c.patch(`/api/w/${c.ws}`, { udyam: 'UDYAM-MH-01-0007777' });
  const mk = async (name, extra) => (await c.post(`/api/w/${c.ws}/books`, { name, ...extra })).data.id;
  const late = await mk('Late Ltd'), gst = await mk('Old Bill Co'), limit = await mk('Big Buyer', { creditLimit: 100000 }), fine = await mk('On Time');
  await inv(c, late, 'LT-1', 10000000, -30, -60);   // ₹1,00,000, 30 days late
  await inv(c, gst, 'GB-1', 500000, -40, -160);     // 160 days old: GST credit lapses at 180, 40 days late
  await inv(c, limit, 'BB-1', 500000, 10);          // ₹5,000 against a ₹1,000 limit, not due yet
  await inv(c, fine, 'OT-1', 100000, 10);
  const r = (await c.get(`/api/w/${c.ws}/books`)).data, by = Object.fromEntries(r.books.map(b => [b.name, b]));
  assert.deepEqual(r.queue, [limit, gst, late], 'stop supply, then GST deadline, then overdue; not-due customers left out');
  assert.equal(by['Big Buyer'].stop, 'limit'); assert.equal(by['Big Buyer'].creditLimit, 100000);
  assert.equal(by['Old Bill Co'].gstBy, day(20)); assert.equal(by['Late Ltd'].stop, null);
  await c.patch(`/api/w/${c.ws}/books/${late}`, { creditLimit: null });
  // statement: MSME interest (16.5% = 3 × 5.5% bank rate, compounded monthly from day 46 or the due date) and the GST line
  const b = (await c.get(`/api/w/${c.ws}/books/${late}`)).data;
  assert.equal(b.invoices[0].interest, 135604); assert.equal(b.msmeRate, 16.5);
  const s = (await new Client().get('/api/public/statement/' + tokenOf(b.statementUrl))).data;
  assert.equal(s.interest, 135604);
  const g = (await new Client().get('/api/public/statement/' + tokenOf((await c.get(`/api/w/${c.ws}/books/${gst}`)).data.statementUrl))).data;
  assert.equal(g.lines[0].gstBy, day(20));
  // a call takes the customer off today's list
  await c.post(`/api/w/${c.ws}/books/${limit}/activities`, { kind: 'call', text: 'Spoke to accounts' });
  await c.post(`/api/w/${c.ws}/books/${gst}/activities`, { kind: 'whatsapp' });
  assert.deepEqual((await c.get(`/api/w/${c.ws}/books`)).data.queue, [late]);
  assert.equal((await c.get(`/api/w/${c.ws}/books/${gst}`)).data.activities[0].text, 'Reminder sent on WhatsApp');
  // payments return their ids so the browser can undo
  const p = (await c.post(`/api/w/${c.ws}/books/${fine}/payments`, { amount: 40000, paidOn: day(), note: 'Bank UTR123456' })).data;
  assert.equal(p.payments.length, 1);
  const oi = (await c.get(`/api/w/${c.ws}/open-invoices`)).data;
  assert.equal(oi.invoices.length, 4); assert.deepEqual(oi.refs, ['Bank UTR123456']);
  assert.equal((await c.del(`/api/w/${c.ws}/books/${fine}/payments/${p.payments[0]}`)).status, 200);
  const ins = (await c.get(`/api/w/${c.ws}/insights`)).data;
  assert.equal(ins.scope, 'all');
  assert.equal(ins.weeks.reduce((a, x) => a + x, 0) + ins.later, 10000000 + 500000 + 500000 + 100000, 'every rupee owed lands in some week');
  // another company sees none of it
  for (const u of ['/open-invoices', '/insights']) assert.equal((await other.get(`/api/w/${c.ws}${u}`)).status, 404);
  const mine = (await other.get(`/api/w/${other.ws}/open-invoices`)).data;
  assert.deepEqual([mine.invoices, mine.refs], [[], []]);
  assert.equal((await other.patch(`/api/w/${other.ws}/books/${late}`, { creditLimit: 5 })).status, 404);
});

test('statement link replies: promise, dispute, paid; validated, logged, rate limited by customer, in the digest', async () => {
  const c = await account('replies@example.com');
  const bid = (await c.post(`/api/w/${c.ws}/books`, { name: 'Replying Buyer' })).data.id;
  await inv(c, bid, 'RB-1', 300000, -5);
  const url = '/api/public/statement/' + tokenOf((await c.get(`/api/w/${c.ws}/books/${bid}`)).data.statementUrl) + '/reply', pub = new Client();
  assert.equal((await pub.post(url, { kind: 'promise', on: day(5) }, { origin: 'https://evil.example' })).status, 403, 'cross-origin refused');
  assert.equal((await pub.post('/api/public/statement/nonsense/reply', { kind: 'promise', on: day(5) })).status, 404);
  assert.equal((await pub.post(url, { kind: 'promise', on: day(200) })).status, 400, 'within 90 days');
  assert.equal((await pub.post(url, { kind: 'dispute', invoice: 'NOT-MINE', note: 'wrong rate' })).status, 400, 'only invoices on the statement');
  assert.equal((await pub.post(url, { kind: 'paid', utr: 'x; drop', amount: 300000, on: day() })).status, 400);
  assert.equal((await pub.post(url, { kind: 'paid', utr: 'ABC123456789', amount: 300000, on: day(1) })).status, 400, 'not in the future');
  assert.equal((await pub.post(url, { kind: 'promise', on: day(5), note: 'cheque' })).status, 200);
  assert.equal((await pub.post(url, { kind: 'dispute', invoice: 'RB-1', note: 'Rate differs from PO' })).status, 200);
  assert.equal((await pub.post(url, { kind: 'paid', utr: 'ABC123456789', amount: 300000, on: day() })).status, 200);
  const d = (await c.get(`/api/w/${c.ws}/books/${bid}`)).data;
  assert.equal(d.book.promiseOn, day(5));
  assert.deepEqual(d.activities.slice(0, 3).map(a => [a.kind, a.by]), [['customer', 'Customer'], ['customer', 'Customer'], ['promise', 'Customer']]);
  assert.match(d.activities[0].text, /reference ABC123456789/);
  const ev = (await c.get(`/api/w/${c.ws}/audit`)).data.events.filter(e => e.action === 'statement.reply');
  assert.equal(ev.length, 3); assert.ok(!JSON.stringify(ev).includes('ABC123456789'), 'audit holds only the kind');
  for (let i = 0; i < 7; i++) await pub.post(url, { kind: 'promise', on: day(6) });
  assert.equal((await pub.post(url, { kind: 'promise', on: day(6) })).status, 429, 'ten replies a day per customer');
  // morning digest goes to the owner with the replies and today's list
  await (await fetch(BASE + '/api/dev/tick')).json();
  const m = (await outbox()).filter(x => x.to === 'replies@example.com' && /to call today/.test(x.subject)).pop();
  assert.ok(m, 'digest sent'); assert.match(m.text, /Replying Buyer: Customer disputed invoice RB-1/); assert.match(m.text, /#\/w\/.+\/today/);
  await c.patch(`/api/w/${c.ws}`, { digestOn: false });
  assert.equal((await c.get(`/api/w/${c.ws}`)).data.workspace.digestOn, false);
});

test('goals, inbox, calendar and risk: computed per workspace; other companies get 404', async () => {
  const c = await account('pulse@example.com'), other = await account('pulse-other@example.com');
  const sub = (await c.post(`/api/w/${c.ws}/billing/checkout`, { plan: 'pro' })).data.subscriptionId;
  await c.post(`/api/w/${c.ws}/billing/verify`, { razorpay_payment_id: 'pay_p', razorpay_subscription_id: sub, razorpay_signature: 'dev' });
  const bad = (await c.post(`/api/w/${c.ws}/books`, { name: 'Slow Payer', contactEmail: 'ap@slow.example' })).data.id;
  const good = (await c.post(`/api/w/${c.ws}/books`, { name: 'Quick Payer' })).data.id;
  await inv(c, bad, 'SP-1', 9000000, -100, -130);
  await inv(c, good, 'QP-1', 50000, 5);
  // goal: set, shown, cleared; collected counts this month's payments; my streak starts today
  assert.equal((await c.patch(`/api/w/${c.ws}`, { collectionGoal: -5 })).status, 400);
  assert.equal((await c.patch(`/api/w/${c.ws}`, { collectionGoal: 10000000 })).status, 200);
  assert.equal((await c.get(`/api/w/${c.ws}`)).data.workspace.collectionGoal, 10000000);
  await c.post(`/api/w/${c.ws}/books/${good}/payments`, { amount: 20000, paidOn: day() });
  let p = (await c.get(`/api/w/${c.ws}/pulse`)).data;
  assert.equal(p.goal, 10000000); assert.equal(p.collected, 20000); assert.equal(p.streak, 1);
  assert.deepEqual(p.team.map(t => [t.payments, t.me]), [[1, true]]);
  assert.equal(p.stats.older90, 9000000);
  // risk: the 100-days-late customer is high with a stop-supply nudge; the not-yet-due one is low
  const rk = (await c.get(`/api/w/${c.ws}/insights`)).data.risks;
  assert.deepEqual(rk.map(r => [r.name, r.band]), [['Slow Payer', 'high'], ['Quick Payer', 'low']]);
  assert.match(rk[0].nudges.join(' '), /hold supply/);
  // inbox: a customer dispute shows up, counts in the sidebar, and clears once handled
  const tok = tokenOf((await c.get(`/api/w/${c.ws}/books/${bad}`)).data.statementUrl);
  await new Client().post(`/api/public/statement/${tok}/reply`, { kind: 'dispute', invoice: 'SP-1', note: 'Short supplied' });
  const box = (await c.get(`/api/w/${c.ws}/inbox`)).data.items;
  assert.deepEqual(box.map(i => [i.type, i.name]), [['dispute', 'Slow Payer']]);
  assert.equal((await c.get(`/api/w/${c.ws}`)).data.inbox, 1);
  assert.equal((await other.post(`/api/w/${other.ws}/inbox/${box[0].id}/done`)).status, 404, 'another company cannot clear my reply');
  assert.equal((await c.post(`/api/w/${c.ws}/inbox/abc/done`)).status, 404);
  assert.equal((await c.post(`/api/w/${c.ws}/inbox/${box[0].id}/done`)).status, 200);
  assert.equal((await c.get(`/api/w/${c.ws}/inbox`)).data.items.length, 0);
  assert.ok((await c.get(`/api/w/${c.ws}/audit`)).data.events.some(e => e.action === 'inbox.handled'));
  // calendar: due dates, a promise, and the reminders that will go out (none while the promise is pending)
  await c.patch(`/api/w/${c.ws}`, { remindersOn: true, reminderDays: [1] });
  const due = day(5), month = due.slice(0, 7);
  const cal = (await c.get(`/api/w/${c.ws}/calendar?month=${month}`)).data;
  assert.ok(cal.events.some(e => e.type === 'due' && e.day === due && e.name === 'Quick Payer' && e.amount === 30000));
  assert.equal((await c.get(`/api/w/${c.ws}/calendar?month=2026-13`)).status, 400);
  await c.post(`/api/w/${c.ws}/books/${bad}/activities`, { kind: 'promise', promiseOn: day(3) });
  const cal2 = (await c.get(`/api/w/${c.ws}/calendar?month=${day(3).slice(0, 7)}`)).data;
  assert.ok(cal2.events.some(e => e.type === 'promise' && e.day === day(3) && e.bookId === bad));
  // other companies: every new read is 404, and their own pages hold none of my data
  for (const u of ['/pulse', '/inbox', `/calendar?month=${month}`]) assert.equal((await other.get(`/api/w/${c.ws}${u}`)).status, 404, u);
  const op = (await other.get(`/api/w/${other.ws}/pulse`)).data;
  assert.deepEqual([op.collected, op.stats.customers, (await other.get(`/api/w/${other.ws}/calendar?month=${month}`)).data.events], [0, 0, []]);
});

test('new accounts must turn on two-step sign-in before using the app', async () => {
  const c = new Client(), email = 'enrol@example.com';
  await c.post('/api/auth/signup', { name: 'En', email, password: PW });
  await c.post('/api/auth/verify', { token: await lastLink(email, 'verify') });
  await c.post('/api/auth/login', { email, password: PW });
  const me = (await c.get('/api/me')).data;
  assert.equal(me.user.mfaEnrol, true);
  const r = await c.get(`/api/w/${me.workspaces[0].id}/pulse`);
  assert.deepEqual([r.status, r.data.code], [403, 'mfa_enrol']);
  assert.equal((await c.get('/api/me/sessions')).data.code, 'mfa_enrol');
  const { secret } = (await c.post('/api/me/mfa/setup')).data;
  assert.equal((await c.post('/api/me/mfa/enable', { code: totp(secret) })).status, 200);
  assert.equal((await c.get('/api/me')).data.user.mfaEnrol, false);
  assert.equal((await c.get(`/api/w/${me.workspaces[0].id}/pulse`)).status, 200);
});
