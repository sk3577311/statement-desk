(() => {
'use strict';

/* ================================================================ basics */
const root = document.getElementById('root');
const G = { me: null, csrf: '', appName: 'Statement Desk', wsCache: new Map() };
const STATUS = { awaiting: 'Awaiting statement', received: 'Statement received', in_review: 'In review', done: 'Done' };
const ROLE_LABEL = { owner: 'Owner', admin: 'Admin', member: 'Staff', viewer: 'Viewer' };
const ROLE_HELP = { owner: 'Everything, including billing and deleting the workspace', admin: 'Manage people, clients and assignments; see activity', member: 'Work on assigned books: statuses, notes, rules', viewer: 'Open assigned books read-only' };
const nouns = ws => ws.kind === 'firm' ? { one: 'client', many: 'clients', One: 'Client', Many: 'Clients' } : { one: 'account', many: 'accounts', One: 'Account', Many: 'Accounts' };
const fmtDate = ms => ms ? new Date(ms).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '–';
const fmtDay = ms => ms ? new Date(ms).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '–';
const inr = n => '₹' + Number(n).toLocaleString('en-IN');
const monthLabel = m => { const [y, mo] = m.split('-').map(Number); return new Date(Date.UTC(y, mo - 1, 1)).toLocaleDateString('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' }); };
const shiftMonth = (m, d) => { const [y, mo] = m.split('-').map(Number); const t = new Date(Date.UTC(y, mo - 1 + d, 1)); return t.toISOString().slice(0, 7); };
const thisMonth = () => new Date().toISOString().slice(0, 7);

// Element builder. User data is only ever set as text, never parsed as HTML.
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'value') el.value = v;
    else if (k === 'checked' || k === 'disabled' || k === 'selected' || k === 'required') el[k] = !!v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) { if (kid == null || kid === false) continue; el.append(kid instanceof Node ? kid : document.createTextNode(String(kid))); }
  return el;
}
const field = (label, input, hint) => h('div', { class: 'field' }, h('label', { for: input.id }, label), input, hint ? h('span', { class: 'hint' }, hint) : null);
const input = (id, attrs = {}) => h('input', { id, name: id, class: 'input', ...attrs });
const errBox = () => h('div', { class: 'err', role: 'alert', hidden: true });
const showErr = (box, e) => { box.hidden = false; box.textContent = e?.message || String(e); };

async function api(method, url, body) {
  const res = await fetch(url, { method, credentials: 'same-origin', headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(G.csrf ? { 'x-csrf-token': G.csrf } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (data.csrf) G.csrf = data.csrf;
  if (!res.ok) {
    const e = new Error(data.error || `Request failed (${res.status}).`); e.code = data.code; e.status = res.status;
    if (res.status === 401 && !url.startsWith('/api/auth/')) { G.me = null; go('/login'); }
    throw e;
  }
  return data;
}
let toastT;
function toast(msg, bad) { const t = document.getElementById('toast'); t.textContent = msg; t.className = 'toast' + (bad ? ' bad' : ''); t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, 3500); }
function dialog(title, body, actions) {
  const prev = document.activeElement;
  const close = () => { wrap.remove(); prev?.focus?.(); };
  const panel = h('div', { class: 'panel', role: 'dialog', 'aria-modal': 'true', 'aria-label': title }, h('h2', null, title), body, h('div', { class: 'row', style: 'justify-content:flex-end' }, actions(close)));
  const wrap = h('div', { class: 'dialog', onclick: e => { if (e.target === wrap) close(); }, onkeydown: e => { if (e.key === 'Escape') close(); } }, panel);
  document.body.append(wrap);
  (panel.querySelector('input,select,textarea,button.primary') || panel).focus();
  return close;
}
function busy(btn, fn) {
  return async (e) => { e?.preventDefault?.(); if (btn.disabled) return; btn.disabled = true; try { await fn(); } finally { btn.disabled = false; } };
}
function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = h('a', { href: url, download: name }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 3000);
}

/* ================================================================ routing */
const go = path => { if (location.hash !== '#' + path) location.hash = path; else route(); };
async function loadMe() {
  const me = await api('GET', '/api/me');
  G.me = me; G.appName = me.appName || G.appName; document.title = G.appName;
  return me;
}
async function wsInfo(wid, fresh) {
  if (!fresh && G.wsCache.has(wid)) return G.wsCache.get(wid);
  const d = await api('GET', `/api/w/${wid}`); G.wsCache.set(wid, d); return d;
}
async function route() {
  const hash = location.hash.slice(1) || '/';
  const [p0, p1, p2, p3] = hash.split('?')[0].split('/').filter(Boolean);
  window.scrollTo(0, 0);
  let me;
  try { me = await loadMe(); } catch (e) { root.replaceChildren(h('div', { class: 'auth' }, h('div', { class: 'auth-card panel' }, h('h2', null, 'Cannot reach the server'), h('p', { class: 'muted' }, e.message), h('button', { class: 'btn', onclick: route }, 'Try again')))); return; }
  const pub = { login: pageLogin, signup: pageSignup, forgot: pageForgot, reset: pageReset, verify: pageVerify, invite: pageInvite, mfa: pageMfa };
  if (pub[p0]) return pub[p0](p1);
  if (!me.user) { sessionStorage.setItem('after', hash); return go(me.mfaPending ? '/mfa' : '/login'); }
  const pendingInvite = sessionStorage.getItem('invite');
  if (pendingInvite) { sessionStorage.removeItem('invite'); return go('/invite/' + pendingInvite); }
  if (p0 === 'account') return shell(null, 'account', await pageAccount());
  if (p0 === 'ops') return shell(null, 'ops', await pageOps());
  if (p0 === 'w' && p1) {
    let info;
    try { info = await wsInfo(p1, true); } catch (e) { return shell(null, '', h('div', { class: 'panel' }, h('h2', null, 'Workspace not available'), h('p', { class: 'muted' }, e.message))); }
    localStorage.setItem('lastWs', p1);
    if (!p2) return shell(info, 'board', await pageBoard(info));
    if (p2 === 'books' && p3) return shell(info, 'board', await pageBook(info, p3));
    if (p2 === 'team') return shell(info, 'team', await pageTeam(info));
    if (p2 === 'billing') return shell(info, 'billing', await pageBilling(info));
    if (p2 === 'activity') return shell(info, 'activity', await pageActivity(info));
    if (p2 === 'settings') return shell(info, 'settings', await pageSettings(info));
  }
  const last = localStorage.getItem('lastWs');
  const ws = me.workspaces.find(w => w.id === last) || me.workspaces[0];
  if (ws) return go('/w/' + ws.id);
  shell(null, '', pageNoWorkspace());
}
window.addEventListener('hashchange', route);
function afterLogin() { const a = sessionStorage.getItem('after'); sessionStorage.removeItem('after'); G.wsCache.clear(); go(a && !/^\/?(login|signup|mfa)/.test(a) ? a : '/'); }

/* ================================================================ shell */
function brand(small) { return h('div', { class: 'brand' }, h('span', { class: 'brand-mark', 'aria-hidden': 'true' }, '₹'), small ? null : G.appName); }
function shell(info, active, content) {
  const me = G.me;
  const wid = info?.workspace.id;
  const n = info ? nouns(info.workspace) : null;
  const link = (key, href, label) => h('a', { href: '#' + href, 'aria-current': active === key ? 'page' : null }, label);
  const nav = h('nav', { class: 'nav', 'aria-label': 'Sections' },
    info && link('board', `/w/${wid}`, n.Many),
    info && (info.workspace.kind === 'firm' || info.plan.seats > 1) && link('team', `/w/${wid}/team`, 'Team'),
    info?.permissions['billing.read'] && link('billing', `/w/${wid}/billing`, 'Plan & billing'),
    info?.permissions['audit.read'] && link('activity', `/w/${wid}/activity`, 'Activity'),
    info?.permissions['workspace.update'] && link('settings', `/w/${wid}/settings`, 'Settings'),
  );
  const pick = h('select', { class: 'ws-pick', 'aria-label': 'Workspace', onchange: e => go('/w/' + e.target.value) },
    me.workspaces.map(w => h('option', { value: w.id, selected: w.id === wid }, w.name)), !wid ? h('option', { value: '', selected: true, disabled: true }, 'Choose workspace') : null);
  const rail = h('aside', { class: 'rail' }, brand(), me.workspaces.length ? pick : null, nav,
    h('div', { class: 'rail-foot' },
      h('a', { href: '#/account', 'aria-current': active === 'account' ? 'page' : null }, me.user.name),
      me.user.operator ? h('a', { href: '#/ops' }, 'Operator console') : null,
      h('button', { onclick: async () => { await api('POST', '/api/auth/logout', {}); G.me = null; G.csrf = ''; G.wsCache.clear(); go('/login'); } }, 'Sign out')));
  const banners = [];
  if (!me.user.mfa && info && ['owner', 'admin'].includes(info.role)) banners.push(h('div', { class: 'banner' }, h('span', { class: 'pill warn' }, 'Security'), 'You manage people and financial records. Turn on two-step sign-in.', h('a', { href: '#/account' }, 'Set it up')));
  root.replaceChildren(h('div', { class: 'shell' }, rail, h('main', { class: 'main', id: 'main' }, banners, content)));
}
function pageNoWorkspace() {
  return h('div', { class: 'panel empty' }, h('h2', null, 'You are not in any workspace'), h('p', null, 'Ask your firm to invite you, or create your own by signing up with a different email.'));
}
function authFrame(...kids) {
  root.replaceChildren(h('div', { class: 'auth' }, h('div', { class: 'auth-card' }, brand(), h('div', { class: 'panel form' }, kids),
    h('p', { class: 'promise' }, 'Statements are read inside your browser and never uploaded to our servers.'))));
}

/* ================================================================ auth pages */
function pageLogin() {
  if (G.me?.user) return afterLogin();
  const email = input('email', { type: 'email', autocomplete: 'username', required: true });
  const pw = input('password', { type: 'password', autocomplete: 'current-password', required: true });
  const err = errBox(), btn = h('button', { class: 'btn primary block', type: 'submit' }, 'Sign in');
  const extra = h('div');
  const form = h('form', { class: 'form', onsubmit: busy(btn, async () => {
    err.hidden = true; extra.replaceChildren();
    try {
      const r = await api('POST', '/api/auth/login', { email: email.value, password: pw.value });
      if (r.mfaRequired) return go('/mfa');
      afterLogin();
    } catch (e) {
      showErr(err, e);
      if (e.code === 'unverified') extra.append(h('button', { class: 'btn sm', type: 'button', onclick: async () => { await api('POST', '/api/auth/resend-verification', { email: email.value }); toast('If the account exists, a new link is on its way.'); } }, 'Send the link again'));
    }
  }) }, h('h1', null, 'Sign in'), err, extra, field('Email', email), field('Password', pw), btn,
    h('div', { class: 'auth-foot' }, h('a', { href: '#/signup' }, 'Create an account'), h('a', { href: '#/forgot' }, 'Forgot password?')));
  authFrame(form); email.focus();
}
function pageMfa() {
  if (G.me?.user) return afterLogin();
  if (!G.me?.mfaPending) return go('/login');
  const code = input('code', { inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 20, required: true });
  const err = errBox(), btn = h('button', { class: 'btn primary block', type: 'submit' }, 'Verify');
  authFrame(h('form', { class: 'form', onsubmit: busy(btn, async () => {
    try { await api('POST', '/api/auth/mfa', { code: code.value }); afterLogin(); }
    catch (e) { showErr(err, e); if (e.status === 429 || e.code === 'unauthenticated') setTimeout(() => go('/login'), 1500); }
  }) }, h('h1', null, 'Two-step sign-in'), h('p', { class: 'muted small' }, 'Enter the 6-digit code from your authenticator app, or one of your recovery codes.'), err, field('Code', code), btn,
    h('div', { class: 'auth-foot' }, h('a', { href: '#/login' }, 'Use a different account'))));
  code.focus();
}
function pageSignup() {
  if (G.me?.user) return afterLogin();
  const inviteToken = sessionStorage.getItem('signupInvite');
  let kind = 'firm';
  const name = input('name', { autocomplete: 'name', required: true, maxlength: 80 });
  const email = input('email', { type: 'email', autocomplete: 'email', required: true });
  const pw = input('password', { type: 'password', autocomplete: 'new-password', required: true, minlength: 10 });
  const wsName = input('wsname', { maxlength: 80, placeholder: 'e.g. Malik & Co' });
  const wsLabel = h('label', { for: 'wsname' }, 'Firm name');
  const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Who is this for' },
    h('button', { type: 'button', 'aria-pressed': 'true', 'data-v': 'firm' }, 'My clients'), h('button', { type: 'button', 'aria-pressed': 'false', 'data-v': 'personal' }, 'Just me'));
  seg.addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; kind = b.dataset.v; [...seg.children].forEach(x => x.setAttribute('aria-pressed', String(x === b))); wsLabel.textContent = kind === 'firm' ? 'Firm name' : 'Workspace name'; wsName.placeholder = kind === 'firm' ? 'e.g. Malik & Co' : 'e.g. My accounts'; });
  const err = errBox(), btn = h('button', { class: 'btn primary block', type: 'submit' }, 'Create account');
  const form = h('form', { class: 'form', onsubmit: busy(btn, async () => {
    err.hidden = true;
    try {
      const r = await api('POST', '/api/auth/signup', { name: name.value, email: email.value, password: pw.value, kind, workspaceName: wsName.value || undefined, inviteToken: inviteToken || undefined });
      sessionStorage.removeItem('signupInvite');
      if (r.signedIn) sessionStorage.removeItem('invite'); // the invitation was accepted as part of sign-up
      if (r.signedIn) { G.wsCache.clear(); return go('/w/' + r.workspaceId); }
      authFrame(h('h1', null, 'Check your email'), h('p', null, `We sent a confirmation link to ${email.value}. Open it to finish creating your account.`), h('p', { class: 'muted small' }, 'Nothing arrived? Check spam, or sign in and we can send it again.'), h('a', { class: 'btn', href: '#/login' }, 'Go to sign in'));
    } catch (e) { showErr(err, e); }
  }) }, h('h1', null, inviteToken ? 'Join your team' : 'Create your account'), err,
    inviteToken ? h('p', { class: 'muted small' }, 'Use the email address the invitation was sent to.') : h('div', { class: 'field' }, h('span', { class: 'hint' }, 'Who are you reviewing statements for?'), seg),
    field('Your name', name), field('Email', email), field('Password', pw, 'At least 10 characters. A short sentence works well.'),
    inviteToken ? null : h('div', { class: 'field' }, wsLabel, wsName), btn,
    h('div', { class: 'auth-foot' }, h('a', { href: '#/login' }, 'I already have an account')));
  authFrame(form); name.focus();
}
function pageForgot() {
  const email = input('email', { type: 'email', autocomplete: 'email', required: true });
  const err = errBox(), btn = h('button', { class: 'btn primary block', type: 'submit' }, 'Send reset link');
  authFrame(h('form', { class: 'form', onsubmit: busy(btn, async () => {
    try { await api('POST', '/api/auth/forgot', { email: email.value }); authFrame(h('h1', null, 'Check your email'), h('p', null, 'If an account uses that address, a reset link is on its way. It works once and expires in an hour.'), h('a', { class: 'btn', href: '#/login' }, 'Back to sign in')); }
    catch (e) { showErr(err, e); }
  }) }, h('h1', null, 'Reset your password'), err, field('Email', email), btn, h('div', { class: 'auth-foot' }, h('a', { href: '#/login' }, 'Back to sign in'))));
}
function pageReset(token) {
  const pw = input('password', { type: 'password', autocomplete: 'new-password', required: true, minlength: 10 });
  const err = errBox(), btn = h('button', { class: 'btn primary block', type: 'submit' }, 'Set new password');
  authFrame(h('form', { class: 'form', onsubmit: busy(btn, async () => {
    try { await api('POST', '/api/auth/reset', { token, password: pw.value }); authFrame(h('h1', null, 'Password changed'), h('p', null, 'You were signed out everywhere. Sign in with your new password.'), h('a', { class: 'btn primary', href: '#/login' }, 'Sign in')); }
    catch (e) { showErr(err, e); }
  }) }, h('h1', null, 'Choose a new password'), err, field('New password', pw, 'At least 10 characters.'), btn));
}
async function pageVerify(token) {
  authFrame(h('h1', null, 'Confirming your email…'));
  try { await api('POST', '/api/auth/verify', { token }); authFrame(h('h1', null, 'Email confirmed'), h('p', null, 'Your account is ready.'), h('a', { class: 'btn primary', href: '#/login' }, 'Sign in')); }
  catch (e) { authFrame(h('h1', null, 'This link did not work'), h('p', { class: 'muted' }, e.message), h('a', { class: 'btn', href: '#/login' }, 'Go to sign in')); }
}
async function pageInvite(token) {
  if (!G.me?.user) {
    sessionStorage.setItem('invite', token); sessionStorage.setItem('signupInvite', token);
    return authFrame(h('h1', null, 'You have been invited'), h('p', null, 'Create an account with the email address the invitation was sent to, or sign in if you already have one.'),
      h('a', { class: 'btn primary', href: '#/signup' }, 'Create an account'), h('a', { class: 'btn', href: '#/login', onclick: () => sessionStorage.removeItem('signupInvite') }, 'I already have an account'));
  }
  sessionStorage.removeItem('signupInvite');
  const err = errBox(), btn = h('button', { class: 'btn primary' }, 'Accept invitation');
  btn.addEventListener('click', busy(btn, async () => {
    try { const r = await api('POST', '/api/invites/accept', { token }); G.wsCache.clear(); toast('You joined the workspace.'); go('/w/' + r.workspaceId); }
    catch (e) { showErr(err, e); }
  }));
  authFrame(h('h1', null, 'Join workspace'), h('p', null, `Signed in as ${G.me.user.email}.`), err, btn, h('a', { href: '#/' }, 'Not now'));
}

/* ================================================================ board (clients for the month) */
async function pageBoard(info) {
  const wid = info.workspace.id, n = nouns(info.workspace);
  const q = new URLSearchParams(location.hash.split('?')[1] || '');
  const month = /^\d{4}-\d{2}$/.test(q.get('m') || '') ? q.get('m') : thisMonth();
  const data = await api('GET', `/api/w/${wid}/books?month=${month}`);
  let filter = q.get('s') || 'all', search = '';
  const counts = { awaiting: 0, received: 0, in_review: 0, done: 0 };
  data.books.forEach(b => counts[b.status]++);
  const canStatus = info.permissions['months.update'];

  const tbody = h('tbody');
  const render = () => {
    const rows = data.books.filter(b => (filter === 'all' || b.status === filter) && (!search || (b.name + ' ' + b.contactEmail + ' ' + b.assignees.map(a => a.name).join(' ')).toLowerCase().includes(search)));
    tbody.replaceChildren(...(rows.length ? rows.map(b => h('tr', null,
      h('td', { class: 'name' }, h('a', { href: `#/w/${wid}/books/${b.id}` }, b.name), b.contactEmail ? h('div', { class: 'tiny faint' }, b.contactEmail) : null),
      h('td', null, h('div', { class: 'chips' }, b.assignees.length ? b.assignees.map(a => h('span', { class: 'chip' }, a.name)) : h('span', { class: 'tiny faint' }, info.workspace.kind === 'firm' ? 'Unassigned' : ''))),
      h('td', null, canStatus ? statusSelect(wid, b, month, () => { counts[b.status]++; }) : h('span', null, h('span', { class: 'dot st-' + b.status }), STATUS[b.status])),
      h('td', { class: 'small muted' }, b.statusUpdatedAt ? fmtDay(b.statusUpdatedAt) : '–'),
      h('td', null, h('a', { class: 'btn sm', href: `/explorer.html?w=${wid}&b=${b.id}` }, 'Open statement')),
    )) : [h('tr', null, h('td', { colspan: 5 }, h('div', { class: 'empty' }, data.books.length ? 'Nothing matches.' : emptyBoard(info))))]));
  };
  const statBar = h('div', { class: 'statbar', role: 'group', 'aria-label': 'Filter by status' },
    Object.keys(STATUS).map(k => h('button', { 'aria-pressed': String(filter === k), onclick: e => { filter = filter === k ? 'all' : k; [...statBar.children].forEach(x => x.setAttribute('aria-pressed', 'false')); if (filter !== 'all') e.currentTarget.setAttribute('aria-pressed', 'true'); render(); } },
      h('span', { class: 'small muted' }, h('span', { class: 'dot st-' + k }), STATUS[k]), h('span', { class: 'v' }, counts[k]))));
  const usageNote = `${info.usage.books} of ${info.plan.books} ${info.plan.books === 1 ? n.one : n.many} on ${info.plan.name}`;
  const addBtn = info.permissions['books.create'] ? h('button', { class: 'btn primary', onclick: () => addBookDialog(info) }, `Add ${n.one}`) : null;
  render();
  return h('div', null,
    h('div', { class: 'page-head' },
      h('div', null, h('div', { class: 'eyebrow' }, info.workspace.name), h('h1', null, `${n.Many} for ${monthLabel(month)}`), h('div', { class: 'small muted' }, usageNote)),
      h('div', { class: 'row' },
        h('div', { class: 'month-nav' }, h('a', { class: 'btn sm', href: `#/w/${wid}?m=${shiftMonth(month, -1)}`, 'aria-label': 'Previous month' }, '‹'), h('span', { class: 'label' }, monthLabel(month)), h('a', { class: 'btn sm', href: `#/w/${wid}?m=${shiftMonth(month, 1)}`, 'aria-label': 'Next month' }, '›')),
        addBtn)),
    statBar,
    h('div', { class: 'row', style: 'margin-bottom:12px' }, h('input', { class: 'input', type: 'search', placeholder: `Search ${n.many} or staff`, 'aria-label': 'Search', style: 'max-width:340px', oninput: e => { search = e.target.value.trim().toLowerCase(); render(); } })),
    h('div', { class: 'tbl-wrap' }, h('table', { class: 'board' }, h('thead', null, h('tr', null, h('th', null, n.One), h('th', null, 'Assigned'), h('th', null, 'Status'), h('th', null, 'Updated'), h('th', null, ''))), tbody)));
}
function emptyBoard(info) {
  const n = nouns(info.workspace);
  if (info.permissions['books.create']) return [h('strong', null, `Add your first ${n.one}`), h('span', null, info.workspace.kind === 'firm' ? 'Each client gets a monthly status, assigned staff, notes and saved merchant rules.' : 'Add the bank account you want to review each month.'), h('button', { class: 'btn primary', onclick: () => addBookDialog(info) }, `Add ${n.one}`)];
  return [h('strong', null, `No ${n.many} assigned to you yet`), h('span', null, 'Ask an admin to assign you.')];
}
function statusSelect(wid, b, month) {
  const sel = h('select', { class: 'status-sel', 'aria-label': 'Status for ' + b.name, onchange: async () => {
    const prev = b.status; sel.disabled = true;
    try { await api('PUT', `/api/w/${wid}/books/${b.id}/months/${month}`, { status: sel.value }); b.status = sel.value; b.statusUpdatedAt = Date.now(); toast(`${b.name}: ${STATUS[sel.value]}`); route(); }
    catch (e) { sel.value = prev; toast(e.message, true); } finally { sel.disabled = false; }
  } }, Object.entries(STATUS).map(([k, v]) => h('option', { value: k, selected: k === b.status }, v)));
  return sel;
}
function bookForm(b = {}) {
  const f = { name: input('b-name', { value: b.name || '', required: true, maxlength: 120 }), email: input('b-email', { type: 'email', value: b.contactEmail || '' }), phone: input('b-phone', { value: b.contactPhone || '', inputmode: 'tel' }), notes: h('textarea', { id: 'b-notes', class: 'input', maxlength: 4000 }, b.notes || '') };
  return { f, node: h('div', { class: 'form' }, field('Name', f.name), h('div', { class: 'grid2' }, field('Contact email', f.email), field('Contact phone', f.phone)), field('Notes', f.notes, 'Private to your team. Do not paste statement details here.')), values: () => ({ name: f.name.value, contactEmail: f.email.value, contactPhone: f.phone.value, notes: f.notes.value }) };
}
function addBookDialog(info) {
  const n = nouns(info.workspace), form = bookForm(), err = errBox();
  dialog(`Add ${n.one}`, h('div', { class: 'form' }, err, form.node), close => {
    const save = h('button', { class: 'btn primary' }, 'Add');
    save.addEventListener('click', busy(save, async () => {
      try { const r = await api('POST', `/api/w/${info.workspace.id}/books`, form.values()); close(); G.wsCache.delete(info.workspace.id); toast(`${form.f.name.value} added.`); go(`/w/${info.workspace.id}/books/${r.id}`); }
      catch (e) { showErr(err, e); if (e.code === 'plan_limit') err.append(' ', h('a', { href: `#/w/${info.workspace.id}/billing`, onclick: close }, 'See plans')); }
    }));
    return [h('button', { class: 'btn ghost', onclick: close }, 'Cancel'), save];
  });
}

/* ================================================================ book detail */
async function pageBook(info, bid) {
  const wid = info.workspace.id, n = nouns(info.workspace);
  const { book, canEdit } = await api('GET', `/api/w/${wid}/books/${bid}`);
  const form = bookForm(book), err = errBox();
  Object.values(form.f).forEach(el => { el.disabled = !canEdit; });
  const saveBtn = h('button', { class: 'btn primary', hidden: !canEdit }, 'Save details');
  saveBtn.addEventListener('click', busy(saveBtn, async () => { err.hidden = true; try { await api('PATCH', `/api/w/${wid}/books/${bid}`, form.values()); toast('Saved.'); } catch (e) { showErr(err, e); } }));

  let assignPanel = null;
  if (info.permissions['books.assign'] && info.workspace.kind === 'firm') {
    const { members } = await api('GET', `/api/w/${wid}/members`);
    const chosen = new Set(book.assignees.map(a => a.id));
    const boxes = members.map(m => h('label', { class: 'row small' }, h('input', { type: 'checkbox', checked: chosen.has(m.id), onchange: e => { e.target.checked ? chosen.add(m.id) : chosen.delete(m.id); } }), `${m.name} · ${ROLE_LABEL[m.role]}`));
    const ab = h('button', { class: 'btn sm' }, 'Save assignment');
    ab.addEventListener('click', busy(ab, async () => { try { await api('PUT', `/api/w/${wid}/books/${bid}/assignees`, { userIds: [...chosen] }); toast('Assignment saved.'); } catch (e) { toast(e.message, true); } }));
    assignPanel = h('section', { class: 'panel stack' }, h('div', null, h('h2', null, 'Assigned staff'), h('p', { class: 'small muted' }, 'Staff and viewers only see clients assigned to them. Owners and admins see everything.')), h('div', { class: 'stack', style: 'gap:6px' }, boxes), h('div', null, ab));
  }
  const months = [];
  for (let i = 0; i < 6; i++) months.push(shiftMonth(thisMonth(), -i));
  const byMonth = Object.fromEntries(book.months.map(m => [m.month, m]));
  const history = h('table', null, h('thead', null, h('tr', null, h('th', null, 'Month'), h('th', null, 'Status'), h('th', null, 'Updated'))),
    h('tbody', null, months.map(m => { const r = byMonth[m]; const b = { id: bid, name: book.name, status: r?.status || 'awaiting' };
      return h('tr', null, h('td', { class: 'num' }, monthLabel(m)), h('td', null, info.permissions['months.update'] ? statusSelect(wid, b, m) : h('span', null, h('span', { class: 'dot st-' + b.status }), STATUS[b.status])), h('td', { class: 'small muted' }, r ? fmtDay(r.updated_at) : '–')); })));

  const archive = info.permissions['books.archive'] ? h('button', { class: 'btn danger sm', onclick: () => dialog(`Archive ${book.name}?`, h('p', null, `It disappears from the board and frees a ${n.one} slot on your plan. Saved rules are kept.`), close => {
    const b = h('button', { class: 'btn danger' }, 'Archive');
    b.addEventListener('click', busy(b, async () => { await api('POST', `/api/w/${wid}/books/${bid}/archive`, {}); close(); G.wsCache.delete(wid); toast('Archived.'); go('/w/' + wid); }));
    return [h('button', { class: 'btn ghost', onclick: close }, 'Cancel'), b];
  }) }, 'Archive') : null;

  return h('div', { class: 'stack' },
    h('div', { class: 'page-head' }, h('div', null, h('a', { href: '#/w/' + wid, class: 'small' }, '← All ' + n.many), h('h1', null, book.name)),
      h('a', { class: 'btn primary', href: `/explorer.html?w=${wid}&b=${bid}` }, 'Open statement explorer')),
    h('div', { class: 'note' }, 'The explorer reads statements in your browser. Nothing from the statement is uploaded; only merchant rules you save are stored with this ' + n.one + '.'),
    h('div', { class: 'grid2' },
      h('section', { class: 'panel stack' }, h('h2', null, 'Details'), err, form.node, h('div', { class: 'row' }, saveBtn, archive)),
      h('div', { class: 'stack' }, h('section', { class: 'panel stack' }, h('h2', null, 'Monthly status'), h('div', { class: 'tbl-wrap' }, history)), assignPanel)));
}

/* ================================================================ team */
async function pageTeam(info) {
  const wid = info.workspace.id, manage = info.permissions['members.manage'];
  const { members, invites } = await api('GET', `/api/w/${wid}/members`);
  const me = G.me.user;
  const roleOptions = target => ['owner', 'admin', 'member', 'viewer'].filter(r => info.role === 'owner' || (r !== 'owner' && r !== 'admin') || r === target);
  const rows = members.map(m => {
    const editable = manage && m.id !== me.id && (info.role === 'owner' || !['owner', 'admin'].includes(m.role));
    const role = editable ? h('select', { class: 'status-sel', 'aria-label': 'Role for ' + m.name, onchange: async e => { try { await api('PATCH', `/api/w/${wid}/members/${m.id}`, { role: e.target.value }); toast('Role updated.'); } catch (er) { toast(er.message, true); route(); } } },
      roleOptions(m.role).map(r => h('option', { value: r, selected: r === m.role }, ROLE_LABEL[r]))) : ROLE_LABEL[m.role];
    const rm = (editable || m.id === me.id) ? h('button', { class: 'btn sm ghost danger', onclick: () => dialog(m.id === me.id ? 'Leave this workspace?' : `Remove ${m.name}?`, h('p', null, m.id === me.id ? 'You will lose access immediately.' : 'They lose access immediately, on every device.'), close => {
      const b = h('button', { class: 'btn danger' }, m.id === me.id ? 'Leave' : 'Remove');
      b.addEventListener('click', busy(b, async () => { try { await api('DELETE', `/api/w/${wid}/members/${m.id}`); close(); G.wsCache.clear(); if (m.id === me.id) go('/'); else { toast('Removed.'); route(); } } catch (e) { close(); toast(e.message, true); } }));
      return [h('button', { class: 'btn ghost', onclick: close }, 'Cancel'), b];
    }) }, m.id === me.id ? 'Leave' : 'Remove') : null;
    return h('tr', null, h('td', null, h('strong', null, m.name), m.id === me.id ? h('span', { class: 'tiny faint' }, ' (you)') : null, h('div', { class: 'tiny faint' }, m.email)), h('td', null, role),
      h('td', null, m.mfa ? h('span', { class: 'pill good' }, 'On') : h('span', { class: 'pill warn' }, 'Off')), h('td', { class: 'small muted' }, fmtDay(m.joinedAt)), h('td', null, rm));
  });
  let invitePanel = null;
  if (manage) {
    const em = input('inv-email', { type: 'email', required: true, placeholder: 'colleague@firm.in' });
    const role = h('select', { id: 'inv-role', class: 'input' }, ['member', 'viewer', ...(info.role === 'owner' ? ['admin'] : [])].map(r => h('option', { value: r }, `${ROLE_LABEL[r]} — ${ROLE_HELP[r]}`)));
    const err = errBox(), b = h('button', { class: 'btn primary', type: 'submit' }, 'Send invitation');
    invitePanel = h('section', { class: 'panel stack' }, h('div', { class: 'spread' }, h('h2', null, 'Invite someone'), h('span', { class: 'small muted' }, `${info.usage.seats} of ${info.plan.seats} seats used (members + pending invitations)`)),
      h('form', { class: 'form', onsubmit: busy(b, async () => { err.hidden = true; try { await api('POST', `/api/w/${wid}/invites`, { email: em.value, role: role.value }); toast('Invitation sent.'); G.wsCache.delete(wid); route(); } catch (e) { showErr(err, e); } }) },
        err, h('div', { class: 'grid2' }, field('Email', em), field('Role', role)), h('div', null, b)),
      invites.length ? h('div', { class: 'tbl-wrap' }, h('table', null, h('thead', null, h('tr', null, h('th', null, 'Pending'), h('th', null, 'Role'), h('th', null, 'Expires'), h('th', null, ''))),
        h('tbody', null, invites.map(i => h('tr', null, h('td', null, i.email), h('td', null, ROLE_LABEL[i.role]), h('td', { class: 'small muted' }, fmtDay(i.expires_at)),
          h('td', null, h('button', { class: 'btn sm ghost', onclick: async () => { await api('DELETE', `/api/w/${wid}/invites/${i.id}`); toast('Invitation withdrawn.'); route(); } }, 'Withdraw'))))))) : null);
  }
  return h('div', { class: 'stack' },
    h('div', { class: 'page-head' }, h('h1', null, 'Team')),
    h('section', { class: 'panel stack' }, h('h2', null, 'Roles'), h('dl', { class: 'kv' }, Object.entries(ROLE_HELP).flatMap(([k, v]) => [h('dt', null, ROLE_LABEL[k]), h('dd', null, v)]))),
    h('div', { class: 'tbl-wrap' }, h('table', null, h('thead', null, h('tr', null, h('th', null, 'Person'), h('th', null, 'Role'), h('th', null, 'Two-step'), h('th', null, 'Joined'), h('th', null, ''))), h('tbody', null, rows))),
    invitePanel);
}

/* ================================================================ billing */
async function pageBilling(info) {
  const wid = info.workspace.id;
  const b = await api('GET', `/api/w/${wid}/billing`);
  const meter = (used, max, label) => h('div', { class: 'stack', style: 'gap:4px' }, h('div', { class: 'spread small' }, h('span', null, label), h('span', { class: 'num' }, `${used} / ${max}`)), h('div', { class: 'meter' + (used >= max ? ' full' : '') }, h('span', { style: `width:${Math.min(100, Math.round(used / max * 100))}%` })));
  const paid = ['active', 'authenticated', 'pending'].includes(b.status);
  const cards = b.plans.map(p => {
    const current = p.id === b.plan.id;
    let action = null;
    if (b.canManage && p.id !== 'free' && !current && !paid) {
      const btn = h('button', { class: 'btn primary block' }, `Upgrade to ${p.name}`);
      btn.addEventListener('click', busy(btn, () => checkout(wid, p, b)));
      action = btn;
    }
    return h('div', { class: 'panel plan' + (current ? ' current' : '') }, h('div', { class: 'spread' }, h('h2', null, p.name), current ? h('span', { class: 'pill' }, 'Current') : null),
      h('div', null, h('span', { class: 'price' }, p.priceInr ? inr(p.priceInr) : '₹0'), h('span', { class: 'small muted' }, p.priceInr ? ' / month' : '')), h('p', { class: 'small muted', style: 'margin:0' }, p.blurb), action);
  });
  let cancel = null;
  if (b.canManage && paid) {
    cancel = h('button', { class: 'btn danger sm', onclick: () => dialog('Cancel subscription?', h('p', null, 'You keep the paid plan until the end of the current billing period, then move to Free. Nothing is deleted; you just cannot add more than the Free limits.'), close => {
      const x = h('button', { class: 'btn danger' }, 'Cancel subscription');
      x.addEventListener('click', busy(x, async () => { try { await api('POST', `/api/w/${wid}/billing/cancel`, {}); close(); toast('Subscription will end at the period end.'); route(); } catch (e) { close(); toast(e.message, true); } }));
      return [h('button', { class: 'btn ghost', onclick: close }, 'Keep it'), x];
    }) }, 'Cancel subscription');
  }
  return h('div', { class: 'stack' },
    h('div', { class: 'page-head' }, h('h1', null, 'Plan & billing')),
    b.mode === 'dev' ? h('div', { class: 'banner' }, h('span', { class: 'pill warn' }, 'Test mode'), 'Payments are simulated because Razorpay keys are not configured. No money moves.') : null,
    b.mode === 'off' ? h('div', { class: 'banner' }, 'Payments are not set up yet. Contact support to upgrade.') : null,
    h('section', { class: 'panel stack' }, h('div', { class: 'spread' }, h('h2', null, `You are on ${b.plan.name}`), b.status ? h('span', { class: 'pill' + (paid ? ' good' : ' warn') }, b.status) : null),
      h('div', { class: 'grid2' }, meter(b.usage.books, b.plan.books, nouns(info.workspace).Many), meter(b.usage.seats, b.plan.seats, 'Seats (members + invitations)')),
      b.currentPeriodEnd ? h('p', { class: 'small muted', style: 'margin:0' }, `Current period ends ${fmtDay(b.currentPeriodEnd * 1000)}.`) : null, cancel ? h('div', null, cancel) : null,
      !b.canManage ? h('p', { class: 'small muted', style: 'margin:0' }, 'Only owners can change the plan.') : null),
    h('div', { class: 'plans' }, cards),
    h('p', { class: 'small faint' }, 'Prices in INR. Taxes may apply. Payments are processed by Razorpay; card and UPI details never reach our servers.'));
}
function loadRazorpay() {
  if (window.Razorpay) return Promise.resolve();
  return new Promise((res, rej) => { const s = h('script', { src: 'https://checkout.razorpay.com/v1/checkout.js' }); s.onload = res; s.onerror = () => rej(new Error('Could not load the payment window. Check your connection.')); document.head.append(s); });
}
async function checkout(wid, plan, billing) {
  try {
    const c = await api('POST', `/api/w/${wid}/billing/checkout`, { plan: plan.id });
    const verify = async resp => { await api('POST', `/api/w/${wid}/billing/verify`, resp); G.wsCache.delete(wid); toast(`You are on ${plan.name}.`); route(); };
    if (c.mode === 'dev') {
      return dialog(`Test checkout: ${plan.name}`, h('p', null, `This simulates a ${inr(plan.priceInr)}/month subscription. Configure Razorpay keys to take real payments.`), close => {
        const ok = h('button', { class: 'btn primary' }, 'Simulate successful payment');
        ok.addEventListener('click', busy(ok, async () => { await verify({ razorpay_payment_id: 'pay_dev', razorpay_subscription_id: c.subscriptionId, razorpay_signature: 'dev' }); close(); }));
        return [h('button', { class: 'btn ghost', onclick: close }, 'Cancel'), ok];
      });
    }
    await loadRazorpay();
    const rz = new window.Razorpay({ key: c.keyId, subscription_id: c.subscriptionId, name: c.name, description: c.description, prefill: c.prefill, theme: { color: '#145c7a' },
      handler: r => verify({ razorpay_payment_id: r.razorpay_payment_id, razorpay_subscription_id: r.razorpay_subscription_id, razorpay_signature: r.razorpay_signature }).catch(e => toast(e.message, true)) });
    rz.on('payment.failed', r => toast('Payment failed: ' + (r?.error?.description || 'try again'), true));
    rz.open();
  } catch (e) { toast(e.message, true); }
}

/* ================================================================ activity */
const ACTION_LABEL = { 'user.signup': 'Created account', 'user.login': 'Signed in', 'member.removed': 'Removed a member', 'member.left': 'Left workspace', 'member.role_changed': 'Changed a role', 'invite.sent': 'Sent an invitation', 'invite.accepted': 'Joined via invitation', 'invite.revoked': 'Withdrew an invitation',
  'book.created': 'Added a book', 'book.updated': 'Edited book details', 'book.archived': 'Archived a book', 'book.assigned': 'Changed assignment', 'book.month_status': 'Changed monthly status', 'book.rules_updated': 'Updated merchant rules', 'book.statement_opened': 'Opened a statement', 'book.export': 'Exported transactions',
  'workspace.renamed': 'Renamed workspace', 'billing.checkout_started': 'Started checkout', 'billing.cancel_requested': 'Requested cancellation' };
async function pageActivity(info) {
  const wid = info.workspace.id;
  const tbody = h('tbody'); let before = '';
  const more = h('button', { class: 'btn sm' }, 'Load older');
  const load = async () => {
    const { events } = await api('GET', `/api/w/${wid}/audit${before ? '?before=' + before : ''}`);
    tbody.append(...events.map(e => h('tr', null, h('td', { class: 'small num' }, fmtDate(e.at)), h('td', { class: 'small' }, e.by), h('td', null, ACTION_LABEL[e.action] || e.action,
      e.meta?.status ? h('span', { class: 'tiny faint' }, ` → ${STATUS[e.meta.status] || e.meta.status} (${e.meta.month})`) : null, e.meta?.rows != null ? h('span', { class: 'tiny faint' }, ` · ${e.meta.rows} rows, ${e.meta.format}`) : null,
      e.meta?.to ? h('span', { class: 'tiny faint' }, ` → ${ROLE_LABEL[e.meta.to] || e.meta.to}`) : null), h('td', { class: 'tiny faint' }, e.ip || ''))));
    if (events.length) before = events[events.length - 1].id;
    more.hidden = events.length < 100;
  };
  more.addEventListener('click', busy(more, load));
  await load();
  return h('div', { class: 'stack' }, h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Activity'), h('p', { class: 'small muted', style: 'margin:4px 0 0' }, 'Who did what in this workspace. Entries cannot be edited.'))),
    h('div', { class: 'tbl-wrap' }, h('table', null, h('thead', null, h('tr', null, h('th', null, 'When'), h('th', null, 'Who'), h('th', null, 'What'), h('th', null, 'IP'))), tbody)), h('div', null, more));
}

/* ================================================================ workspace settings */
async function pageSettings(info) {
  const wid = info.workspace.id;
  const name = input('ws-name', { value: info.workspace.name, maxlength: 80 });
  const save = h('button', { class: 'btn primary' }, 'Save');
  save.addEventListener('click', busy(save, async () => { try { await api('PATCH', `/api/w/${wid}`, { name: name.value }); G.wsCache.clear(); toast('Saved.'); route(); } catch (e) { toast(e.message, true); } }));
  const del = info.permissions['workspace.delete'] ? h('section', { class: 'panel stack' }, h('h2', null, 'Delete workspace'),
    h('p', { class: 'small muted', style: 'margin:0' }, `Permanently deletes ${info.workspace.name}, its ${nouns(info.workspace).many}, rules, members and activity log. This cannot be undone.`),
    h('div', null, h('button', { class: 'btn danger', onclick: () => {
      const pw = input('del-pw', { type: 'password', autocomplete: 'current-password' }), cn = input('del-name'), err = errBox();
      dialog('Delete workspace', h('div', { class: 'form' }, err, field(`Type “${info.workspace.name}” to confirm`, cn), field('Your password', pw)), close => {
        const b = h('button', { class: 'btn danger' }, 'Delete forever');
        b.addEventListener('click', busy(b, async () => { try { await api('POST', `/api/w/${wid}/delete`, { password: pw.value, confirmName: cn.value }); close(); G.wsCache.clear(); localStorage.removeItem('lastWs'); toast('Workspace deleted.'); go('/'); } catch (e) { showErr(err, e); } }));
        return [h('button', { class: 'btn ghost', onclick: close }, 'Cancel'), b];
      });
    } }, 'Delete workspace'))) : null;
  return h('div', { class: 'stack' }, h('div', { class: 'page-head' }, h('h1', null, 'Workspace settings')),
    h('section', { class: 'panel stack' }, field('Workspace name', name), h('div', null, save)), del);
}

/* ================================================================ account & security */
async function pageAccount() {
  const me = G.me.user;
  const name = input('acc-name', { value: me.name, maxlength: 80 });
  const saveName = h('button', { class: 'btn sm' }, 'Save name');
  saveName.addEventListener('click', busy(saveName, async () => { try { await api('PATCH', '/api/me', { name: name.value }); toast('Saved.'); } catch (e) { toast(e.message, true); } }));

  const cur = input('pw-cur', { type: 'password', autocomplete: 'current-password' }), nxt = input('pw-new', { type: 'password', autocomplete: 'new-password', minlength: 10 });
  const pwErr = errBox(), pwBtn = h('button', { class: 'btn primary', type: 'submit' }, 'Change password');
  const pwForm = h('form', { class: 'form', onsubmit: busy(pwBtn, async () => { pwErr.hidden = true; try { await api('POST', '/api/me/password', { current: cur.value, next: nxt.value }); cur.value = nxt.value = ''; toast('Password changed. Other devices were signed out.'); } catch (e) { showErr(pwErr, e); } }) },
    pwErr, h('div', { class: 'grid2' }, field('Current password', cur), field('New password', nxt, 'At least 10 characters.')), h('div', null, pwBtn));

  const mfaBox = h('div', { class: 'stack' });
  const renderMfa = () => {
    if (G.me.user.mfa) {
      mfaBox.replaceChildren(h('p', { style: 'margin:0' }, h('span', { class: 'pill good' }, 'On'), ` Recovery codes left: ${G.me.recoveryCodesLeft ?? '–'}`),
        h('div', { class: 'row' },
          h('button', { class: 'btn sm', onclick: () => passwordDialog('New recovery codes', 'Your old codes stop working.', async pw => { const r = await api('POST', '/api/me/mfa/recovery-codes', { password: pw }); showCodes(r.recoveryCodes); }) }, 'New recovery codes'),
          h('button', { class: 'btn sm danger', onclick: () => {
            const pw = input('mfa-off-pw', { type: 'password' }), code = input('mfa-off-code', { inputmode: 'numeric', maxlength: 6 }), err = errBox();
            dialog('Turn off two-step sign-in', h('div', { class: 'form' }, err, field('Password', pw), field('Current 6-digit code', code)), close => {
              const b = h('button', { class: 'btn danger' }, 'Turn off');
              b.addEventListener('click', busy(b, async () => { try { await api('POST', '/api/me/mfa/disable', { password: pw.value, code: code.value }); close(); toast('Two-step sign-in is off.'); route(); } catch (e) { showErr(err, e); } }));
              return [h('button', { class: 'btn ghost', onclick: close }, 'Cancel'), b];
            });
          } }, 'Turn off')));
    } else {
      const start = h('button', { class: 'btn primary' }, 'Set up two-step sign-in');
      start.addEventListener('click', busy(start, async () => {
        const s = await api('POST', '/api/me/mfa/setup', {});
        const code = input('mfa-code', { inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 6 }), err = errBox(), b = h('button', { class: 'btn primary', type: 'submit' }, 'Turn on');
        mfaBox.replaceChildren(h('ol', { class: 'small', style: 'margin:0; padding-left:1.2rem' }, h('li', null, 'Open an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, Authy).'), h('li', null, 'Scan this code, or enter the key below.'), h('li', null, 'Type the 6-digit code it shows.')),
          h('img', { class: 'qr', alt: 'QR code for your authenticator app', src: 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(s.qrSvg))) }),
          h('div', { class: 'small' }, 'Key: ', h('code', { class: 'num' }, s.secret.replace(/(.{4})/g, '$1 ').trim())),
          h('form', { class: 'form', onsubmit: busy(b, async () => { try { const r = await api('POST', '/api/me/mfa/enable', { code: code.value }); G.me.user.mfa = true; G.me.recoveryCodesLeft = 10; showCodes(r.recoveryCodes); renderMfa(); } catch (e) { showErr(err, e); } }) }, err, field('6-digit code', code), h('div', null, b)));
        code.focus();
      }));
      mfaBox.replaceChildren(h('p', { class: 'small muted', style: 'margin:0' }, 'Protect your account with a code from your phone in addition to your password. Strongly recommended for owners and admins.'), h('div', null, start));
    }
  };
  renderMfa();

  const { sessions } = await api('GET', '/api/me/sessions');
  const sessTbl = h('div', { class: 'tbl-wrap' }, h('table', null, h('thead', null, h('tr', null, h('th', null, 'Device'), h('th', null, 'Last active'), h('th', null, 'IP'), h('th', null, ''))),
    h('tbody', null, sessions.map(s => h('tr', null, h('td', { class: 'small' }, shortUA(s.userAgent), s.current ? h('span', { class: 'pill', style: 'margin-left:6px' }, 'This device') : null), h('td', { class: 'small muted' }, fmtDate(s.lastSeenAt)), h('td', { class: 'tiny faint' }, s.ip || ''),
      h('td', null, s.current ? null : h('button', { class: 'btn sm ghost', onclick: async () => { await api('DELETE', '/api/me/sessions/' + s.id); toast('Signed out that device.'); route(); } }, 'Sign out')))))));
  const others = h('button', { class: 'btn sm', disabled: sessions.length < 2 }, 'Sign out all other devices');
  others.addEventListener('click', busy(others, async () => { const r = await api('POST', '/api/me/sessions/revoke-others', {}); toast(`Signed out ${r.count} device(s).`); route(); }));

  const exportBtn = h('button', { class: 'btn sm' }, 'Download my data');
  exportBtn.addEventListener('click', busy(exportBtn, async () => { const d = await api('GET', '/api/me/export'); download('my-account-data.json', JSON.stringify(d, null, 2)); }));
  const delBtn = h('button', { class: 'btn sm danger', onclick: () => passwordDialog('Delete your account', 'This deletes your login and any workspace where you are the only member. It cannot be undone.', async pw => { await api('POST', '/api/me/delete', { password: pw }); G.me = null; G.csrf = ''; go('/login'); toast('Account deleted.'); }, 'Delete my account') }, 'Delete my account');

  return h('div', { class: 'stack' }, h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Your account'), h('div', { class: 'small muted' }, me.email))),
    h('section', { class: 'panel stack' }, h('h2', null, 'Profile'), h('div', { class: 'row', style: 'align-items:end' }, h('div', { style: 'flex:1 1 240px' }, field('Name', name)), saveName)),
    h('section', { class: 'panel stack' }, h('h2', null, 'Password'), pwForm),
    h('section', { class: 'panel stack' }, h('h2', null, 'Two-step sign-in'), mfaBox),
    h('section', { class: 'panel stack' }, h('div', { class: 'spread' }, h('h2', null, 'Signed-in devices'), others), sessTbl),
    h('section', { class: 'panel stack' }, h('h2', null, 'Your data'), h('p', { class: 'small muted', style: 'margin:0' }, 'Download what we hold about you, or delete your account.'), h('div', { class: 'row' }, exportBtn, delBtn)));
}
function shortUA(ua = '') {
  const b = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '';
  return os ? `${b} on ${os}` : b;
}
function passwordDialog(title, text, fn, label = 'Continue') {
  const pw = input('confirm-pw', { type: 'password', autocomplete: 'current-password' }), err = errBox();
  dialog(title, h('div', { class: 'form' }, h('p', { style: 'margin:0' }, text), err, field('Your password', pw)), close => {
    const b = h('button', { class: label.startsWith('Delete') ? 'btn danger' : 'btn primary' }, label);
    b.addEventListener('click', busy(b, async () => { try { await fn(pw.value); close(); } catch (e) { showErr(err, e); } }));
    return [h('button', { class: 'btn ghost', onclick: close }, 'Cancel'), b];
  });
}
function showCodes(codes) {
  dialog('Save your recovery codes', h('div', { class: 'stack' }, h('p', { style: 'margin:0' }, 'Each code signs you in once if you lose your phone. They are shown only now. Store them in a password manager.'),
    h('div', { class: 'codes' }, codes.map(c => h('span', null, c)))), close => [
    h('button', { class: 'btn', onclick: () => download('recovery-codes.txt', codes.join('\n')) }, 'Download'),
    h('button', { class: 'btn primary', onclick: close }, 'I saved them')]);
}

/* ================================================================ operator console */
async function pageOps() {
  let d;
  try { d = await api('GET', '/api/ops/overview'); }
  catch (e) { return h('div', { class: 'panel' }, h('h2', null, 'Operator console'), h('p', { class: 'muted' }, e.message), e.code === 'mfa_required' ? h('a', { class: 'btn', href: '#/account' }, 'Set up two-step sign-in') : null); }
  const t = d.totals;
  const tile = (label, v) => h('div', { class: 'panel', style: 'display:grid; gap:4px' }, h('span', { class: 'eyebrow' }, label), h('span', { class: 'num', style: 'font-size:1.4rem' }, v));
  return h('div', { class: 'stack' }, h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Operator console'), h('p', { class: 'small muted', style: 'margin:4px 0 0' }, 'Account-level data only. Client names and rules are not shown here.'))),
    h('div', { class: 'plans' }, tile('MRR (active subscriptions)', inr(t.mrrInr)), tile('Workspaces', `${t.workspaces} · ${t.byPlan.pro} Pro · ${t.byPlan.firm} Firm`), tile('Users', `${t.users} · ${t.signups30d} new in 30 days`), tile('Active users, 7 days', t.activeUsers7d)),
    h('div', { class: 'tbl-wrap' }, h('table', { style: 'min-width:760px' }, h('thead', null, h('tr', null, ['Workspace', 'Owner', 'Plan', 'Members', 'Books', 'Created', ''].map(x => h('th', null, x)))),
      h('tbody', null, d.workspaces.map(w => h('tr', null, h('td', null, h('strong', null, w.name), h('div', { class: 'tiny faint' }, w.kind)), h('td', { class: 'small' }, w.ownerEmail || '–'),
        h('td', null, h('span', { class: 'pill' + (w.plan === 'free' ? '' : ' good') }, w.plan), w.status ? h('span', { class: 'tiny faint' }, ' ' + w.status) : null), h('td', { class: 'num' }, w.members), h('td', { class: 'num' }, w.books), h('td', { class: 'small muted' }, fmtDay(w.createdAt)),
        h('td', null, h('button', { class: 'btn sm ' + (w.suspended ? '' : 'danger'), onclick: async () => { await api('POST', `/api/ops/workspaces/${w.id}/suspend`, { suspended: !w.suspended }); toast(w.suspended ? 'Reinstated.' : 'Suspended.'); route(); } }, w.suspended ? 'Reinstate' : 'Suspend'))))))));
}

route();
})();
