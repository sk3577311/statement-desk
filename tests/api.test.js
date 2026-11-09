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
async function account(email, { kind = 'firm', name = 'Test User' } = {}) {
  const c = new Client();
  const s = await c.post('/api/auth/signup', { name, email, password: PW, kind, workspaceName: name + ' Co' });
  assert.equal(s.status, 200, JSON.stringify(s.data));
  const token = await lastLink(email, 'verify');
  assert.equal((await c.post('/api/auth/verify', { token })).status, 200);
  const l = await c.post('/api/auth/login', { email, password: PW });
  assert.equal(l.status, 200, JSON.stringify(l.data));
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

test('tenant isolation: another workspace cannot read or write my books', async () => {
  const a = await account('alice@example.com');
  const b = await account('bob@example.com');
  const book = (await a.post(`/api/w/${a.ws}/books`, { name: 'Alice Client' })).data.id;
  assert.equal((await b.get(`/api/w/${a.ws}`)).status, 404);
  assert.equal((await b.get(`/api/w/${a.ws}/books`)).status, 404);
  assert.equal((await b.get(`/api/w/${b.ws}/books/${book}`)).status, 404, 'book id from another tenant via own workspace');
  assert.equal((await b.put(`/api/w/${b.ws}/books/${book}/rules`, { version: 0, doc: { nameRules: {}, overrides: {}, selfKw: '' } })).status, 404);
  assert.equal((await b.put(`/api/w/${b.ws}/books/${book}/months/2026-10`, { status: 'done' })).status, 404);
  assert.equal((await b.get(`/api/w/${a.ws}/audit`)).status, 404);
  assert.equal((await b.post(`/api/w/${b.ws}/books/${book}/events`, { type: 'statement_opened', rows: 5, format: 'csv', month: '2026-10' })).status, 404);
  assert.equal((await b.get(`/api/w/${b.ws}/books`)).data.books.length, 0);
});

test('autopilot: opening a statement starts the review for that month, never moves it backwards', async () => {
  const c = await account('autopilot@example.com');
  const b = (await c.post(`/api/w/${c.ws}/books`, { name: 'Auto Client' })).data.id;
  const status = async m => (await c.get(`/api/w/${c.ws}/books?month=${m}`)).data.books.find(x => x.id === b).status;
  const ev = (month, rows = 12) => c.post(`/api/w/${c.ws}/books/${b}/events`, { type: 'statement_opened', rows, format: 'pdf', month });
  assert.equal((await ev('2026-10')).data.status, 'in_review');
  assert.equal(await status('2026-10'), 'in_review');
  assert.equal(await status('2026-09'), 'awaiting', 'other months untouched');
  assert.equal((await c.put(`/api/w/${c.ws}/books/${b}/months/2026-10`, { status: 'done' })).status, 200);
  assert.equal((await ev('2026-10')).data.status, undefined);
  assert.equal(await status('2026-10'), 'done', 'done is never reopened');
  assert.equal((await ev('2026-09', 0)).data.status, undefined, 'empty statement changes nothing');
  assert.equal((await ev('2026-13')).status, 400);
  const actions = (await c.get(`/api/w/${c.ws}/audit`)).data.events.filter(e => e.action === 'book.month_status' && e.meta.auto);
  assert.equal(actions.length, 1);
});

test('roles: invites, member sees only assigned books, viewer is read-only, admin limits', async () => {
  const owner = await account('owner@example.com');
  await owner.post(`/api/w/${owner.ws}/billing/checkout`, { plan: 'firm' });
  const sub = (await owner.get(`/api/w/${owner.ws}/billing`)).data;
  assert.equal(sub.mode, 'dev');
  const meWs = (await owner.get(`/api/w/${owner.ws}`)).data;
  // complete dev checkout
  const st = (await owner.get(`/api/w/${owner.ws}/billing`));
  const subId = (await owner.post(`/api/w/${owner.ws}/billing/checkout`, { plan: 'firm' })).data.subscriptionId;
  assert.equal((await owner.post(`/api/w/${owner.ws}/billing/verify`, { razorpay_payment_id: 'pay_x', razorpay_subscription_id: subId, razorpay_signature: 'forged' })).status, 400);
  assert.equal((await owner.post(`/api/w/${owner.ws}/billing/verify`, { razorpay_payment_id: 'pay_x', razorpay_subscription_id: subId, razorpay_signature: 'dev' })).status, 200);
  assert.equal((await owner.get(`/api/w/${owner.ws}`)).data.plan.id, 'firm');

  const b1 = (await owner.post(`/api/w/${owner.ws}/books`, { name: 'Client One' })).data.id;
  const b2 = (await owner.post(`/api/w/${owner.ws}/books`, { name: 'Client Two' })).data.id;
  // invite a member and a viewer
  for (const [mail, role] of [['staff@example.com', 'member'], ['view@example.com', 'viewer'], ['adm@example.com', 'admin']]) {
    assert.equal((await owner.post(`/api/w/${owner.ws}/invites`, { email: mail, role })).status, 200);
  }
  const join = async (mail) => {
    const token = await lastLink(mail, 'invite');
    const c = new Client();
    const s = await c.post('/api/auth/signup', { name: mail.split('@')[0], email: mail, password: PW, inviteToken: token });
    assert.equal(s.data.signedIn, true); c.ws = owner.ws; c.user = (await c.get('/api/me')).data.user; return c;
  };
  const staff = await join('staff@example.com'), viewer = await join('view@example.com'), admin = await join('adm@example.com');
  // invite token cannot be reused or used for a different email
  const reuse = await new Client().post('/api/auth/signup', { name: 'x', email: 'other@example.com', password: PW, inviteToken: await lastLink('staff@example.com', 'invite') });
  assert.equal(reuse.status, 400);

  assert.equal((await staff.get(`/api/w/${owner.ws}/books`)).data.books.length, 0, 'member sees nothing until assigned');
  assert.equal((await staff.get(`/api/w/${owner.ws}/books/${b1}`)).status, 404);
  assert.equal((await owner.put(`/api/w/${owner.ws}/books/${b1}/assignees`, { userIds: [staff.user.id, viewer.user.id] })).status, 200);
  assert.deepEqual((await staff.get(`/api/w/${owner.ws}/books`)).data.books.map(b => b.name), ['Client One']);
  // Statements never leave the browser that opened them, so the book tells others who opened one and when.
  assert.equal((await staff.get(`/api/w/${owner.ws}/books/${b1}`)).data.lastOpened, null);
  await owner.post(`/api/w/${owner.ws}/books/${b1}/events`, { type: 'statement_opened', rows: 7, format: 'csv', month: '2026-10' });
  const seen = (await staff.get(`/api/w/${owner.ws}/books/${b1}`)).data.lastOpened;
  assert.deepEqual({ ...seen, at: typeof seen.at }, { by: 'Test User', mine: false, at: 'number', rows: 7, format: 'csv', month: '2026-10' });
  assert.equal((await owner.get(`/api/w/${owner.ws}/books/${b1}`)).data.lastOpened.mine, true);
  assert.equal((await staff.get(`/api/w/${owner.ws}/books/${b2}`)).status, 404, 'unassigned book hidden');
  assert.equal((await staff.put(`/api/w/${owner.ws}/books/${b1}/months/2026-10`, { status: 'in_review' })).status, 200);
  assert.equal((await staff.post(`/api/w/${owner.ws}/books`, { name: 'Sneaky' })).status, 403, 'member cannot create books');
  assert.equal((await staff.post(`/api/w/${owner.ws}/invites`, { email: 'x@example.com', role: 'viewer' })).status, 403);
  assert.equal((await staff.get(`/api/w/${owner.ws}/audit`)).status, 403);
  assert.equal((await staff.post(`/api/w/${owner.ws}/billing/checkout`, { plan: 'pro' })).status, 403);

  assert.equal((await viewer.get(`/api/w/${owner.ws}/books/${b1}/rules`)).status, 200);
  assert.equal((await viewer.put(`/api/w/${owner.ws}/books/${b1}/rules`, { version: 0, doc: { nameRules: { swiggy: 'purchase' }, overrides: {}, selfKw: '' } })).status, 403, 'viewer cannot edit rules');
  assert.equal((await viewer.put(`/api/w/${owner.ws}/books/${b1}/months/2026-10`, { status: 'done' })).status, 403);

  // admin cannot change owner or create owners, cannot remove the last owner
  assert.equal((await admin.patch(`/api/w/${owner.ws}/members/${owner.user.id}`, { role: 'viewer' })).status, 403);
  assert.equal((await admin.patch(`/api/w/${owner.ws}/members/${staff.user.id}`, { role: 'owner' })).status, 403);
  assert.equal((await admin.patch(`/api/w/${owner.ws}/members/${staff.user.id}`, { role: 'viewer' })).status, 200);
  assert.equal((await owner.del(`/api/w/${owner.ws}/members/${owner.user.id}`)).status, 409, 'last owner cannot leave');
  // removal revokes access immediately
  assert.equal((await owner.del(`/api/w/${owner.ws}/members/${staff.user.id}`)).status, 200);
  assert.equal((await staff.get(`/api/w/${owner.ws}/books`)).status, 404);
  // audit trail captured the actions
  const actions = (await owner.get(`/api/w/${owner.ws}/audit`)).data.events.map(e => e.action);
  for (const a of ['member.removed', 'member.role_changed', 'book.assigned', 'invite.sent', 'book.created', 'book.month_status']) assert.ok(actions.includes(a), 'audit has ' + a);
});

test('rules: optimistic concurrency and size/shape validation', async () => {
  const c = await account('rules@example.com');
  const b = (await c.post(`/api/w/${c.ws}/books`, { name: 'Me' })).data.id;
  const doc = { nameRules: { 'rahul kumar': 'transfer' }, overrides: {}, selfKw: 'MY NAME' };
  assert.equal((await c.put(`/api/w/${c.ws}/books/${b}/rules`, { version: 0, doc })).data.version, 1);
  assert.equal((await c.put(`/api/w/${c.ws}/books/${b}/rules`, { version: 0, doc })).status, 409, 'stale version refused');
  assert.equal((await c.put(`/api/w/${c.ws}/books/${b}/rules`, { version: 1, doc: { ...doc, nameRules: { x: 'not-a-category' } } })).status, 400);
  assert.deepEqual((await c.get(`/api/w/${c.ws}/books/${b}/rules`)).data.doc, doc);
  assert.equal((await c.put(`/api/w/${c.ws}/books/${b}/rules`, { version: 1, doc: { ...doc, overrides: { '2026-09-01|0|1762|UPI/DR/123/STARBUCKS': 'purchase' } } })).status, 400, 'statement lines refused');
  const tally = { bank: 'HDFC Bank A/c', ledgers: { income: 'Professional Fees' }, parties: { 'sharma traders': 'Sharma Traders (Creditor)' } };
  assert.equal((await c.put(`/api/w/${c.ws}/books/${b}/rules`, { version: 1, doc: { ...doc, tally: { ...tally, parties: { x: 'y'.repeat(101) } } } })).status, 400, 'over-long party ledger refused');
  assert.equal((await c.put(`/api/w/${c.ws}/books/${b}/rules`, { version: 1, doc: { ...doc, tally: { ...tally, ledgers: { salary: 'x' } } } })).status, 400, 'unknown type in Tally map refused');
  assert.equal((await c.put(`/api/w/${c.ws}/books/${b}/rules`, { version: 1, doc: { ...doc, tally } })).status, 200);
  assert.deepEqual((await c.get(`/api/w/${c.ws}/books/${b}/rules`)).data.doc.tally, tally, 'Tally ledger names saved');
});

test('plan limits enforced on the server', async () => {
  const c = await account('free@example.com', { kind: 'personal' });
  assert.equal((await c.post(`/api/w/${c.ws}/books`, { name: 'One' })).status, 200);
  const r = await c.post(`/api/w/${c.ws}/books`, { name: 'Two' });
  assert.equal(r.status, 402); assert.equal(r.data.code, 'plan_limit');
  assert.equal((await c.post(`/api/w/${c.ws}/invites`, { email: 'friend@example.com', role: 'viewer' })).status, 402, 'free plan has one seat');
});

test('free Pro trial: Pro limits until it ends, then Free', async () => {
  const c = await account('trial@example.com', { kind: 'personal' });
  assert.equal((await new Client().get('/api/me')).data.trialDays, 0, 'trial length is public for the landing page');
  const pg = new (require('pg').Client)({ connectionString: dbUrl }); await pg.connect();
  const end = Math.floor(Date.now() / 1000) + 30 * 86400;
  await pg.query('UPDATE workspaces SET trial_ends_at = $1 WHERE id = $2', [end, c.ws]);
  assert.equal((await c.get(`/api/w/${c.ws}`)).data.plan.id, 'pro');
  assert.equal((await c.get(`/api/w/${c.ws}/billing`)).data.trialEndsAt, end);
  for (const name of ['One', 'Two']) assert.equal((await c.post(`/api/w/${c.ws}/books`, { name })).status, 200, 'trial gets Pro limits');
  await pg.query('UPDATE workspaces SET trial_ends_at = $1 WHERE id = $2', [end - 31 * 86400, c.ws]);
  await pg.end();
  assert.equal((await c.get(`/api/w/${c.ws}`)).data.plan.id, 'free', 'trial over: Free');
  assert.equal((await c.post(`/api/w/${c.ws}/books`, { name: 'Three' })).status, 402);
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

test('operator console requires listed email and MFA, hides client data', async () => {
  const normal = await account('normal@example.com');
  assert.equal((await normal.get('/api/ops/overview')).status, 404);
  const ops = await account('ops@example.com');
  assert.equal((await ops.get('/api/ops/overview')).data.code, 'mfa_required');
  const secret = (await ops.post('/api/me/mfa/setup')).data.secret;
  await ops.post('/api/me/mfa/enable', { code: totp(secret) });
  const o = await ops.get('/api/ops/overview');
  assert.equal(o.status, 200);
  assert.ok(o.data.totals.users >= 2);
  assert.ok(!JSON.stringify(o.data).includes('Alice Client'), 'no book names in operator view');
  const target = o.data.workspaces.find(w => w.ownerEmail === 'normal@example.com');
  await ops.post(`/api/ops/workspaces/${target.id}/suspend`, { suspended: true });
  assert.equal((await normal.get(`/api/w/${normal.ws}`)).data.code, 'suspended');
});

test('data rights: export my data and delete account', async () => {
  const c = await account('gone@example.com', { kind: 'personal' });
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
