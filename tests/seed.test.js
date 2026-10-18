'use strict';
// The demo seed creates working logins with the right roles and data.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');

test('demo seed: owner, staff and viewer can sign in and see what their role allows', async () => {
  const testDb = require('./pg-test-db'), dbUrl = await testDb.create(), PORT = 3980 + Math.floor(Math.random() * 15), BASE = `http://127.0.0.1:${PORT}`;
  const env = { ...process.env, NODE_ENV: 'test', DATABASE_URL: dbUrl, APP_URL: BASE, PORT: String(PORT), SCRYPT_N: '16384', IP_LIMIT_SCALE: '50' };
  const script = path.join(__dirname, '..', 'scripts', 'seed-demo.js');
  const out = execFileSync(process.execPath, [script], { env }).toString();
  const cred = role => out.match(new RegExp(`demo-${role}@example\\.com\\s+(\\S+)`))[1];
  assert.throws(() => execFileSync(process.execPath, [script], { env, stdio: 'pipe' }), 'second run without --reset refuses');
  assert.throws(() => execFileSync(process.execPath, [script], { env: { ...env, NODE_ENV: 'production' }, stdio: 'pipe' }), 'refuses production');
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'index.js')], { env, stdio: 'ignore' });
  try {
    for (let i = 0; i < 100; i++) { try { if ((await fetch(BASE + '/healthz')).ok) break; } catch {} await new Promise(r => setTimeout(r, 100)); }
    const login = async role => {
      const r = await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE }, body: JSON.stringify({ email: `demo-${role}@example.com`, password: cred(role) }) });
      assert.equal(r.status, 200, role + ' login');
      const cookie = r.headers.getSetCookie().filter(c => /^sid=[^;]/.test(c)).pop().split(';')[0];
      const get = async u => (await fetch(BASE + u, { headers: { cookie } })).json();
      const me = await get('/api/me');
      const firm = me.workspaces.find(w => w.kind === 'firm');
      return { me, firm, books: (await get(`/api/w/${firm.id}/books`)).books, get };
    };
    const owner = await login('owner'), staff = await login('staff'), viewer = await login('viewer');
    assert.equal(owner.me.workspaces.length, 2);
    assert.equal(owner.firm.plan, 'firm');
    assert.equal(owner.books.length, 8);
    assert.equal(staff.books.length, 5);
    assert.equal(viewer.books.length, 2);
    assert.equal(new Set(owner.books.map(b => b.status)).size, 4, 'all four statuses present this month');
    assert.ok((await owner.get(`/api/w/${owner.firm.id}/audit`)).events.length > 10);
  } finally { srv.kill(); await new Promise(r => setTimeout(r, 300)); await testDb.drop(dbUrl); }
});
