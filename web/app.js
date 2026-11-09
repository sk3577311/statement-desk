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
try { document.documentElement.dataset.theme = localStorage.getItem('theme') || localStorage.getItem('lpTheme') || 'dark'; const dn = localStorage.getItem('density'); if (dn) document.documentElement.dataset.density = dn; } catch {}
const isComfy = () => document.documentElement.dataset.density === 'comfortable';
function toggleDensity() { const d = isComfy() ? 'compact' : 'comfortable'; document.documentElement.dataset.density = d; try { localStorage.setItem('density', d); } catch {} toast(d === 'compact' ? 'Compact view' : 'Comfortable view'); }
const isDark = () => document.documentElement.dataset.theme ? document.documentElement.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
function toggleTheme(btn) { const t = isDark() ? 'light' : 'dark'; document.documentElement.dataset.theme = t; try { localStorage.setItem('theme', t); } catch {} if (btn) btn.textContent = t === 'dark' ? 'Light theme' : 'Dark theme'; }

// ---- Command palette (Cmd/Ctrl+K): jump to any page, client or workspace. Built from what is already on screen, so it respects permissions. ----
const MOD = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+';
function openPalette() {
  if (!G.me?.user || document.querySelector('.pal')) return;
  const items = [], prev = document.activeElement;
  const add = (group, label, run, hint) => items.push({ group, label, run, hint: hint || '', key: (label + ' ' + (hint || '')).toLowerCase() });
  document.querySelectorAll('.nav a').forEach(a => add('Go to', a.textContent, () => { location.hash = a.getAttribute('href').slice(1); }));
  add('Go to', 'My account', () => { location.hash = '/account'; }); if (G.me?.user?.operator) add('Go to', 'Operator console', () => { location.hash = '/ops'; });
  const wid = (location.hash.match(/^#\/w\/([^/?]+)/) || [])[1];
  if (G.books && G.books.wid === wid) G.books.list.forEach(b => add('Clients', b.name, () => go(`/w/${wid}/books/${b.id}`), b.contactEmail));
  (G.me.workspaces || []).forEach(w => add('Workspaces', 'Switch to ' + w.name, () => go('/w/' + w.id)));
  add('Actions', isDark() ? 'Switch to light theme' : 'Switch to dark theme', () => toggleTheme(document.querySelector('.theme-toggle')));
  add('Actions', isComfy() ? 'Switch to compact view' : 'Switch to comfortable view', toggleDensity);
  if (document.querySelector('.shell')) add('Actions', document.querySelector('.shell.pinned') ? 'Unpin sidebar' : 'Pin sidebar open', togglePin, MOD + '\\');
  add('Actions', 'Sign out', signOut);
  let sel = 0, shown = [];
  const list = h('ul', { class: 'pal-list', role: 'listbox' });
  const input = h('input', { class: 'pal-input', type: 'text', placeholder: 'Search pages, clients, workspaces…', 'aria-label': 'Command palette', autocomplete: 'off', spellcheck: 'false' });
  const close = () => { wrap.remove(); prev?.focus?.(); };
  const run = i => { const it = shown[i]; if (!it) return; close(); it.run(); };
  const draw = () => {
    const terms = input.value.toLowerCase().split(/\s+/).filter(Boolean);
    shown = items.filter(it => terms.every(t => it.key.includes(t))).slice(0, 40);
    sel = Math.min(sel, Math.max(shown.length - 1, 0));
    let last = '';
    list.replaceChildren(...(shown.length ? shown.flatMap((it, i) => {
      const row = h('li', { class: 'pal-item' + (i === sel ? ' on' : ''), role: 'option', 'aria-selected': String(i === sel), onclick: () => run(i), onmousemove: () => { if (sel !== i) { sel = i; draw(); } } }, h('span', null, it.label), it.hint ? h('span', { class: 'tiny faint' }, it.hint) : null);
      const head = it.group !== last ? h('li', { class: 'pal-group eyebrow', role: 'presentation' }, it.group) : null; last = it.group;
      return head ? [head, row] : [row];
    }) : [h('li', { class: 'pal-empty' }, 'No matches')]));
    list.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
  };
  input.addEventListener('input', () => { sel = 0; draw(); });
  const wrap = h('div', { class: 'dialog pal', onclick: e => { if (e.target === wrap) close(); }, onkeydown: e => {
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(sel + 1, shown.length - 1); draw(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(sel - 1, 0); draw(); }
    else if (e.key === 'Enter') { e.preventDefault(); run(sel); }
  } }, h('div', { class: 'panel palette', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Command palette' }, input, list, h('div', { class: 'pal-foot tiny faint' }, '↑↓ to move · Enter to open · Esc to close')));
  document.body.append(wrap); draw(); input.focus();
}
addEventListener('keydown', e => { if (!(e.metaKey || e.ctrlKey)) return; if (e.key.toLowerCase() === 'k') { e.preventDefault(); openPalette(); } else if (e.key === '\\') { e.preventDefault(); togglePin(); } });
async function signOut() { await api('POST', '/api/auth/logout', {}); try { indexedDB.deleteDatabase('sd-statements'); } catch {} G.me = null; G.csrf = ''; G.wsCache.clear(); go('/login'); }
function togglePin() {
  const sh = document.querySelector('.shell'); if (!sh) return;
  const on = sh.classList.toggle('pinned');
  try { localStorage.setItem('dock', on ? 'pinned' : ''); } catch {}
  const b = sh.querySelector('.dk.pin'); if (b) { b.setAttribute('aria-pressed', String(on)); const t = on ? 'Unpin sidebar (' + MOD + '\\)' : 'Pin sidebar open (' + MOD + '\\)'; b.title = t; b.setAttribute('aria-label', t); }
}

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
  barStart();
  try { return await apiRaw(method, url, body); } finally { barDone(); }
}
async function apiRaw(method, url, body) {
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
  return async (e) => { e?.preventDefault?.(); if (btn.disabled) return; btn.disabled = true; btn.classList.add('loading'); try { await fn(); } finally { btn.disabled = false; btn.classList.remove('loading'); } };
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
const bar = h('i', { class: 'topbar' }); document.body.append(bar);
let barN = 0;
const barStart = () => { barN++; bar.className = 'topbar on'; };
const barDone = () => { if (--barN > 0) return; bar.className = 'topbar end'; setTimeout(() => { if (!barN) bar.className = 'topbar'; }, 300); };
// Placeholder shaped like the page that is loading: header, stat cards, table or form.
function skeleton() {
  const sub = location.hash.slice(1).split('?')[0].split('/').filter(Boolean)[2];
  const i = c => h('i', { class: 'sk ' + c });
  const card = (...c) => h('div', { class: 'sk-card' }, c.map(i));
  const cards = n => h('div', { class: 'sk-cards' }, Array.from({ length: n }, () => card('label', 'value')));
  const rows = n => h('div', { class: 'sk-table' }, h('div', { class: 'sk-row th' }, i('c1'), i('c2'), i('c3'), i('c4')), Array.from({ length: n }, () => h('div', { class: 'sk-row' }, i('c1'), i('c2'), i('c3'), i('c4'))));
  const form = card('label', 'field', 'line', 'btn');
  const body = !sub ? [cards(4), rows(5)] : sub === 'books' ? [cards(4), card('label', 'blk')] : sub === 'team' || sub === 'activity' ? [rows(6)] : sub === 'billing' ? [cards(3), form] : [form];
  return h('div', { class: 'boot in-main', role: 'status', 'aria-label': 'Loading' }, h('div', { class: 'sk-head' }, i('eyebrow'), i('title')), body);
}
// One route at a time: a slow earlier page must not finish after (and draw over) the page the user moved to.
let routing = Promise.resolve();
function route() { return (routing = routing.then(routeOnce, routeOnce)); }
async function routeOnce() {
  document.querySelectorAll('.sheet-wrap,.dialog,.pal').forEach(x => x.remove());
  const m = document.getElementById('main');
  if (m && location.hash.startsWith('#/w/')) m.replaceChildren(skeleton());
  await routeInner();
}
async function routeInner() {
  const hash = location.hash.slice(1) || '/';
  const [p0, p1, p2, p3] = hash.split('?')[0].split('/').filter(Boolean);
  window.scrollTo(0, 0);
  let me;
  try { me = await loadMe(); } catch (e) {
    if (hash === '/') { root.replaceChildren(pageHome()); return; }
    authFrame(h('h2', null, 'Cannot reach the server'), h('p', { class: 'muted' }, e.message), h('button', { class: 'btn', onclick: route }, 'Try again')); return;
  }
  const pub = { login: pageLogin, signup: pageSignup, forgot: pageForgot, reset: pageReset, verify: pageVerify, invite: pageInvite, mfa: pageMfa, security: pageDoc, privacy: pageDoc, terms: pageDoc };
  if (pub[p0]) return pub[p0](p0 in DOCS ? p0 : p1);
  if (!me.user) { if (hash === '/') return root.replaceChildren(pageHome()); sessionStorage.setItem('after', hash); return go(me.mfaPending ? '/mfa' : '/login'); }
  const pendingInvite = sessionStorage.getItem('invite');
  if (pendingInvite) { sessionStorage.removeItem('invite'); return go('/invite/' + pendingInvite); }
  if (p0 === 'account') return shell(null, 'account', await pageAccount());
  if (p0 === 'ops') return shell(null, 'ops', await pageOps());
  if (p0 === 'w' && p1) {
    let info;
    try { info = await wsInfo(p1, true); } catch (e) {
      if (e.code === 'mfa_required') return shell(null, '', h('div', { class: 'panel stack' }, h('h2', null, 'Two-step sign-in required'), h('p', { class: 'muted', style: 'margin:0' }, 'The owner of this workspace requires two-step sign-in for everyone. Turn it on for your account, then come back.'), h('div', null, h('a', { class: 'btn primary', href: '#/account' }, 'Set up two-step sign-in'))));
      return shell(null, '', h('div', { class: 'panel' }, h('h2', null, 'Workspace not available'), h('p', { class: 'muted' }, e.message)));
    }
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
const ICONS = {
  home: 'M3 10.5 12 3l9 7.5V21h-6v-6H9v6H3z',
  board: 'M3 3h7v9H3z M14 3h7v5h-7z M14 12h7v9h-7z M3 16h7v5H3z',
  team: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2 M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8 M22 21v-2a4 4 0 0 0-3-3.87 M16 3.13a4 4 0 0 1 0 7.75',
  billing: 'M2 5h20v14H2z M2 10h20',
  activity: 'M22 12h-4l-3 9L9 3l-3 9H2',
  settings: 'M4 21v-7 M4 10V3 M12 21v-9 M12 8V3 M20 21v-5 M20 12V3 M1 14h6 M9 8h6 M17 16h6',
  search: 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16z M21 21l-4.3-4.3',
  pin: 'M3 4h18v16H3z M9 4v16',
  more: 'M5 12h.01 M12 12h.01 M19 12h.01',
};
function icon(name) {
  const NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg'), p = document.createElementNS(NS, 'path');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': name === 'more' ? '3' : '1.7', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(k, v);
  p.setAttribute('d', ICONS[name]); svg.append(p); return svg;
}
const initials = t => (String(t || '?').replace(/[^\p{L}\p{N}\s]/gu, ' ').trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('') || '?').toUpperCase();
function openMenu(info, active) {
  const me = G.me, prev = document.activeElement;
  const close = () => { wrap.remove(); prev?.focus?.(); };
  const item = (label, fn, cls) => h('button', { class: 'mi ' + (cls || ''), type: 'button', onclick: () => { close(); fn(); } }, label);
  const mobileNav = [...document.querySelectorAll('.dock .nav a')].map(a => item(a.textContent, () => { location.hash = a.getAttribute('href').slice(1); }, 'mob-only' + (a.getAttribute('aria-current') ? ' on' : '')));
  const sheet = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Menu' },
    h('div', { class: 'sheet-who' }, h('span', { class: 'av' }, initials(me.user.name)), h('div', null, h('b', null, me.user.name), h('small', null, me.user.email || ''))),
    me.workspaces.length ? h('div', { class: 'sheet-h' }, 'Workspace') : null,
    me.workspaces.map(w => h('button', { class: 'mi ws' + (w.id === info?.workspace.id ? ' on' : ''), type: 'button', onclick: () => { close(); go('/w/' + w.id); } }, h('span', { class: 'av sm' }, initials(w.name)), w.name)),
    mobileNav.length ? h('div', { class: 'sheet-h mob-only' }, 'Go to') : null, mobileNav,
    h('div', { class: 'sheet-h' }, 'You'),
    item('My account', () => go('/account'), active === 'account' ? 'on' : ''),
    me.user.operator ? item('Operator console', () => go('/ops')) : null,
    item('Search', openPalette),
    item(isDark() ? 'Light theme' : 'Dark theme', () => toggleTheme()),
    item(isComfy() ? 'Compact view' : 'Comfortable view', toggleDensity),
    item('Sign out', signOut, 'danger'));
  const wrap = h('div', { class: 'sheet-wrap', onclick: e => { if (e.target === wrap) close(); }, onkeydown: e => { if (e.key === 'Escape') close(); } }, sheet);
  document.body.append(wrap); sheet.querySelector('.mi')?.focus();
}
function shell(info, active, content) {
  const me = G.me;
  const wid = info?.workspace.id;
  const n = info ? nouns(info.workspace) : null;
  const link = (key, href, label) => h('a', { href: '#' + href, 'aria-current': active === key ? 'page' : null, title: label }, icon(key), h('span', { class: 'lbl' }, label));
  const nav = h('nav', { class: 'nav', 'aria-label': 'Sections' },
    info ? link('board', `/w/${wid}`, n.Many) : link('home', '/', 'Home'),
    info && (info.workspace.kind === 'firm' || info.plan.seats > 1) && link('team', `/w/${wid}/team`, 'Team'),
    info?.permissions['billing.read'] && link('billing', `/w/${wid}/billing`, 'Billing'),
    info?.permissions['audit.read'] && link('activity', `/w/${wid}/activity`, 'Activity'),
    info?.permissions['workspace.update'] && link('settings', `/w/${wid}/settings`, 'Settings'),
  );
  const menuBtn = (cls, kids, label) => h('button', { class: 'dk ' + cls, type: 'button', 'aria-label': label, title: label, onclick: () => openMenu(info, active) }, kids);
  let pinned = false; try { pinned = localStorage.getItem('dock') === 'pinned'; } catch {}
  const dock = h('aside', { class: 'dock' }, h('div', { class: 'dock-in' },
    h('div', { class: 'dock-top' },
      h('a', { class: 'dk logo', href: '#/', 'aria-label': G.appName, title: G.appName }, h('span', { class: 'brand-mark', 'aria-hidden': 'true' }, '₹'), h('span', { class: 'lbl' }, G.appName)),
      h('button', { class: 'dk pin', type: 'button', 'aria-pressed': String(pinned), 'aria-label': pinned ? 'Unpin sidebar' : 'Pin sidebar open', title: (pinned ? 'Unpin sidebar (' : 'Pin sidebar open (') + MOD + '\\)', onclick: togglePin }, icon('pin'))),
    me.workspaces.length ? menuBtn('wsb', [h('span', { class: 'av sm' }, initials(info?.workspace.name || '+')), h('span', { class: 'lbl' }, info?.workspace.name || 'Choose workspace')], 'Switch workspace') : null,
    nav,
    h('div', { class: 'dock-end' },
      h('button', { class: 'dk', type: 'button', 'aria-label': 'Search', title: 'Search', onclick: openPalette }, icon('search'), h('span', { class: 'lbl' }, 'Search'), h('kbd', null, MOD + 'K')),
      menuBtn('me', [h('span', { class: 'av sm' }, initials(me.user.name)), h('span', { class: 'lbl' }, me.user.name)], 'Menu'),
      menuBtn('more', [icon('more'), h('span', { class: 'lbl' }, 'More')], 'More'))));
  const banners = [];
  if (!me.user.mfa && info && ['owner', 'admin'].includes(info.role)) banners.push(h('div', { class: 'banner' }, h('span', { class: 'pill warn' }, 'Security'), 'You manage people and financial records. Turn on two-step sign-in.', h('a', { href: '#/account' }, 'Set it up')));
  root.replaceChildren(h('div', { class: 'shell' + (pinned ? ' pinned' : '') }, dock, h('main', { class: 'main', id: 'main' }, banners, content)));
}
function pageNoWorkspace() {
  return h('div', { class: 'panel empty' }, h('h2', null, 'You are not in any workspace'), h('p', null, 'Ask your firm to invite you, or create your own by signing up with a different email.'));
}
function authFrame(...kids) {
  // Split screen: brand panel on the left (hidden on phones), the form on the right.
  root.replaceChildren(h('div', { class: 'auth' },
    h('aside', { class: 'auth-side' }, h('div', { class: 'auth-side-in' }, brand(), h('p', null, 'Monthly bank statement review for accounting firms. Statements stay in your browser.'))),
    h('div', { class: 'auth-main' }, h('a', { class: 'auth-home', href: '#/' }, '← Home'),
      h('div', { class: 'auth-card' }, brand(), h('div', { class: 'panel form' }, kids),
        h('p', { class: 'promise' }, 'Statements are read inside your browser and never uploaded to our servers. ', h('a', { href: '#/security' }, 'Security'))))));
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
// Length of the free Pro period, from the server (TRIAL_DAYS); '' when there is none.
// Statements stay in the browser that opened them, so tell everyone else whom to ask for the file.
function openedText(o) {
  const what = (o.month ? `the ${monthLabel(o.month)} statement` : 'a statement') + (o.format ? ` (${o.format.toUpperCase()}${o.rows != null ? `, ${o.rows} entries` : ''})` : '');
  return `${o.mine ? 'You' : o.by} opened ${what} on ${fmtDay(o.at)}. Statements stay in the browser that opened them and are never uploaded, so ${o.mine ? 'open the file again in the explorer' : `ask ${o.by} for the file and open it in the explorer`}.`;
}
function trialText() { const d = G.me?.trialDays || 0; return !d ? '' : d >= 60 ? `${Math.round(d / 30)} months` : `${d} days`; }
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
    inviteToken ? h('p', { class: 'muted small' }, 'Use the email address the invitation was sent to.') : trialText() ? h('p', { class: 'muted small', style: 'margin:0' }, `Pro is free for your first ${trialText()}. No card needed.`) : null,
    inviteToken ? null : h('div', { class: 'field' }, h('span', { class: 'hint' }, 'Who are you reviewing statements for?'), seg),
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
  G.books = { wid, list: data.books };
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
  const ORDER = ['done', 'in_review', 'received', 'awaiting'];
  const prog = h('div', { class: 'prog', role: 'img', 'aria-label': `${counts.done} of ${data.books.length} done` }, ORDER.map(k => h('span', { class: 'st-' + k, title: STATUS[k] + ': ' + counts[k], style: 'flex-grow:0' })));
  requestAnimationFrame(() => [...prog.children].forEach((el, i) => { el.style.flexGrow = counts[ORDER[i]]; }));
  const usageNote = `${info.usage.books} of ${info.plan.books} ${info.plan.books === 1 ? n.one : n.many} on ${info.plan.name}`;
  const addBtn = info.permissions['books.create'] ? h('button', { class: 'btn primary', onclick: () => addBookDialog(info) }, `Add ${n.one}`) : null;
  render();
  return h('div', null,
    h('div', { class: 'page-head' },
      h('div', null, h('div', { class: 'eyebrow' }, info.workspace.name), h('h1', null, `${n.Many} for `, h('em', null, monthLabel(month))), h('div', { class: 'small muted' }, usageNote)),
      h('div', { class: 'row' },
        h('div', { class: 'month-nav' }, h('a', { class: 'btn sm', href: `#/w/${wid}?m=${shiftMonth(month, -1)}`, 'aria-label': 'Previous month' }, '‹'), h('span', { class: 'label' }, monthLabel(month)), h('a', { class: 'btn sm', href: `#/w/${wid}?m=${shiftMonth(month, 1)}`, 'aria-label': 'Next month' }, '›')),
        addBtn)),
    data.books.length ? autopilotBar(info, data.books, counts, month, k => { filter = k; [...statBar.children].forEach((x, i) => x.setAttribute('aria-pressed', String(Object.keys(STATUS)[i] === k))); render(); }) : null,
    data.books.length ? h('div', { class: 'prog-wrap' }, prog, h('div', { class: 'small muted' }, `${counts.done} of ${data.books.length} done for ${monthLabel(month)}`)) : null,
    statBar,
    h('div', { class: 'row', style: 'margin-bottom:12px' }, h('input', { class: 'input', type: 'search', placeholder: `Search ${n.many} or staff`, 'aria-label': 'Search', style: 'max-width:340px', oninput: e => { search = e.target.value.trim().toLowerCase(); render(); } })),
    h('div', { class: 'tbl-wrap' }, h('table', { class: 'board' }, h('thead', null, h('tr', null, h('th', null, n.One), h('th', null, 'Assigned'), h('th', null, 'Status'), h('th', null, 'Updated'), h('th', null, ''))), tbody)));
}
// Autopilot for the month board: what to do next, worked out from statuses only (never statement contents).
function autopilotBar(info, books, counts, month, show) {
  const n = nouns(info.workspace), firm = info.workspace.kind === 'firm', items = [];
  if (counts.awaiting) items.push(h('div', { class: 'ap-item' }, h('span', { class: 'dot st-awaiting' }),
    h('span', null, h('b', null, counts.awaiting), ` ${counts.awaiting === 1 ? n.one : n.many} still awaiting a statement`),
    firm ? h('button', { class: 'btn sm primary', onclick: () => remindDialog(books.filter(b => b.status === 'awaiting'), month) }, 'Draft reminders') : h('button', { class: 'btn sm', onclick: () => show('awaiting') }, 'Show')));
  if (counts.received) items.push(h('div', { class: 'ap-item' }, h('span', { class: 'dot st-received' }), h('span', null, h('b', null, counts.received), ' received, review not started'), h('button', { class: 'btn sm', onclick: () => show('received') }, 'Show')));
  if (counts.in_review) items.push(h('div', { class: 'ap-item' }, h('span', { class: 'dot st-in_review' }), h('span', null, h('b', null, counts.in_review), ' in review'), h('button', { class: 'btn sm', onclick: () => show('in_review') }, 'Show')));
  if (!items.length) items.push(h('div', { class: 'ap-item' }, h('span', { class: 'dot st-done' }), h('span', null, `All caught up for ${monthLabel(month)}.`)));
  return h('section', { class: 'ap-bar', 'aria-label': 'Autopilot' },
    h('div', { class: 'ap-bar-head' }, h('span', { class: 'ap-badge' }, h('span', { class: 'ap-spark', 'aria-hidden': 'true' }), 'Autopilot'),
      h('span', { class: 'small muted' }, 'Opening a statement moves it to In review. On-device AI sorts the entries and flags what needs a look.')),
    h('div', { class: 'ap-items' }, items));
}
function remindDialog(books, month) {
  const to = books.filter(b => b.contactEmail), missing = books.length - to.length;
  const subject = `Bank statement for ${monthLabel(month)}`;
  const body = `Hello,\n\nCould you please send your bank statement for ${monthLabel(month)}? A PDF or Excel download from your bank's website is perfect.\n\nThank you.`;
  const text = h('textarea', { id: 'rm-msg', class: 'input', rows: 7 }, body);
  const subj = h('input', { id: 'rm-subj', class: 'input', value: subject, maxlength: 200 });
  const mail = () => 'mailto:?bcc=' + encodeURIComponent(to.map(b => b.contactEmail).join(',')) + '&subject=' + encodeURIComponent(subj.value) + '&body=' + encodeURIComponent(text.value);
  dialog(`Remind ${books.length} ${books.length === 1 ? 'client' : 'clients'}`, h('div', { class: 'form' },
    h('p', { class: 'small muted' }, `Drafted for you. Recipients go in BCC so clients don't see each other.${missing ? ` ${missing} ${missing === 1 ? 'has' : 'have'} no contact email and ${missing === 1 ? 'is' : 'are'} left out.` : ''}`),
    h('div', { class: 'chips' }, to.map(b => h('span', { class: 'chip' }, b.name))),
    field('Subject', subj),
    field('Message', text)), close => [
    h('button', { class: 'btn ghost', onclick: () => navigator.clipboard.writeText(text.value).then(() => toast('Message copied.'), () => toast('Could not copy.', true)) }, 'Copy message'),
    to.length ? h('a', { class: 'btn primary', href: '#', onclick: e => { e.preventDefault(); location.href = mail(); close(); } }, 'Open in email app') : null]);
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
  const { book, canEdit, lastOpened } = await api('GET', `/api/w/${wid}/books/${bid}`);
  const form = bookForm(book), err = errBox();
  Object.values(form.f).forEach(el => { el.disabled = !canEdit; });
  const saveBtn = h('button', { class: 'btn primary', hidden: !canEdit }, 'Save details');
  saveBtn.addEventListener('click', busy(saveBtn, async () => { err.hidden = true; try { await api('PATCH', `/api/w/${wid}/books/${bid}`, form.values()); toast('Saved.'); } catch (e) { showErr(err, e); } }));

  let assignPanel = null;
  // Firms always assign; a personal workspace needs it as soon as someone else joins.
  const members = info.permissions['books.assign'] ? (await api('GET', `/api/w/${wid}/members`)).members : [];
  if (members.length && (info.workspace.kind === 'firm' || members.length > 1)) {
    const chosen = new Set(book.assignees.map(a => a.id));
    const boxes = members.map(m => h('label', { class: 'row small' }, h('input', { type: 'checkbox', checked: chosen.has(m.id), onchange: e => { e.target.checked ? chosen.add(m.id) : chosen.delete(m.id); } }), `${m.name} · ${ROLE_LABEL[m.role]}`));
    const ab = h('button', { class: 'btn sm' }, 'Save assignment');
    ab.addEventListener('click', busy(ab, async () => { try { await api('PUT', `/api/w/${wid}/books/${bid}/assignees`, { userIds: [...chosen] }); toast('Assignment saved.'); } catch (e) { toast(e.message, true); } }));
    assignPanel = h('section', { class: 'panel stack' }, h('div', null, h('h2', null, 'Assigned staff'), h('p', { class: 'small muted' }, `Staff and viewers only see ${nouns(info.workspace).many} assigned to them. Owners and admins see everything.`)), h('div', { class: 'stack', style: 'gap:6px' }, boxes), h('div', null, ab));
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
    lastOpened && !lastOpened.mine ? h('div', { class: 'panel stack', style: 'gap:6px' }, h('strong', null, 'Statement opened by ' + lastOpened.by),
      h('p', { class: 'muted', style: 'margin:0' }, openedText(lastOpened))) : null,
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
    } else if (b.canManage && current && b.trialEndsAt && b.mode !== 'off') {
      const btn = h('button', { class: 'btn primary block' }, `Keep ${p.name} after the trial`);
      btn.addEventListener('click', busy(btn, () => checkout(wid, p, b)));
      action = h('div', { class: 'stack', style: 'gap:6px' }, btn, h('p', { class: 'small muted', style: 'margin:0' }, `No charge until ${fmtDay(b.trialEndsAt * 1000)}.`));
    } else if (b.canManage && current && p.id !== 'free' && b.status === 'cancelled' && b.mode !== 'off') {
      const btn = h('button', { class: 'btn primary block' }, `Resume ${p.name}`);
      btn.addEventListener('click', busy(btn, () => checkout(wid, p, b)));
      action = h('div', { class: 'stack', style: 'gap:6px' }, btn, h('p', { class: 'small muted', style: 'margin:0' }, `No charge until ${fmtDay(b.currentPeriodEnd * 1000)}.`));
    }
    return h('div', { class: 'panel plan' + (current ? ' current' : '') }, h('div', { class: 'spread' }, h('h2', null, p.name), current ? h('span', { class: 'pill' }, 'Current') : null),
      h('div', null, h('span', { class: 'price' }, p.priceInr ? inr(p.priceInr) : '₹0'), h('span', { class: 'small muted' }, p.priceInr ? ' / month' : '')), h('p', { class: 'small muted', style: 'margin:0' }, p.blurb), action);
  });
  let cancel = null;
  if (b.canManage && paid) {
    cancel = h('button', { class: 'btn danger sm', onclick: () => dialog('Cancel subscription?', h('p', null, 'You keep the paid plan until the end of the current billing period, then move to Free. Nothing is deleted; you just cannot add more than the Free limits.'), close => {
      const x = h('button', { class: 'btn danger' }, 'Cancel subscription');
      x.addEventListener('click', busy(x, async () => { try { await api('POST', `/api/w/${wid}/billing/cancel`, {}); close(); toast('Subscription cancelled. No further charges.'); route(); } catch (e) { close(); toast(e.message, true); } }));
      return [h('button', { class: 'btn ghost', onclick: close }, 'Keep it'), x];
    }) }, 'Cancel subscription');
  }
  return h('div', { class: 'stack' },
    h('div', { class: 'page-head' }, h('h1', null, 'Plan & billing')),
    b.mode === 'dev' ? h('div', { class: 'banner' }, h('span', { class: 'pill warn' }, 'Test mode'), 'Payments are simulated because Razorpay keys are not configured. No money moves.') : null,
    b.mode === 'off' ? h('div', { class: 'banner' }, 'Payments are not set up yet. Contact support to upgrade.') : null,
    h('section', { class: 'panel stack' }, h('div', { class: 'spread' }, h('h2', null, `You are on ${b.plan.name}`), b.trialEndsAt ? h('span', { class: 'pill good' }, 'free trial') : b.status ? h('span', { class: 'pill' + (paid ? ' good' : ' warn') }, b.status) : null),
      h('div', { class: 'grid2' }, meter(b.usage.books, b.plan.books, nouns(info.workspace).Many), meter(b.usage.seats, b.plan.seats, 'Seats (members + invitations)')),
      b.trialEndsAt ? h('p', { class: 'small muted', style: 'margin:0' }, `${b.plan.name} is free until ${fmtDay(b.trialEndsAt * 1000)}. After that you move to Free unless you choose a plan. Nothing is deleted either way.`)
      : b.status === 'cancelled' && b.plan.id !== 'free' ? h('p', { class: 'small muted', style: 'margin:0' }, `Cancelled. You keep ${b.plan.name} until ${fmtDay(b.currentPeriodEnd * 1000)}, then move to Free.`)
        : b.currentPeriodEnd && paid ? h('p', { class: 'small muted', style: 'margin:0' }, `Current period ends ${fmtDay(b.currentPeriodEnd * 1000)}.`) : null, cancel ? h('div', null, cancel) : null,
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
  'workspace.require_mfa': 'Changed the two-step requirement', 'book.created': 'Added a book', 'book.updated': 'Edited book details', 'book.archived': 'Archived a book', 'book.assigned': 'Changed assignment', 'book.month_status': 'Changed monthly status', 'book.rules_updated': 'Updated merchant rules', 'book.statement_opened': 'Opened a statement', 'book.export': 'Exported transactions',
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
  let sec = null;
  if (info.permissions['workspace.security']) {
    const { members } = await api('GET', `/api/w/${wid}/members`);
    const without = members.filter(m => !m.mfa).map(m => m.name);
    const box = h('input', { type: 'checkbox', id: 'req-mfa', checked: !!info.workspace.requireMfa });
    box.addEventListener('change', async () => {
      try { await api('PATCH', `/api/w/${wid}`, { requireMfa: box.checked }); G.wsCache.clear(); toast(box.checked ? 'Two-step sign-in is now required.' : 'Two-step sign-in is no longer required.'); }
      catch (e) { box.checked = !box.checked; toast(e.message, true); }
    });
    sec = h('section', { class: 'panel stack' }, h('h2', null, 'Security'),
      h('label', { class: 'row', for: 'req-mfa' }, box, 'Require two-step sign-in for everyone in this workspace'),
      h('p', { class: 'small muted', style: 'margin:0' }, without.length
        ? `Not set up yet: ${without.join(', ')}. They will be asked to turn it on before they can open this workspace.`
        : 'Everyone here already uses two-step sign-in.'),
      G.me.user.mfa ? null : h('p', { class: 'small muted', style: 'margin:0' }, 'Turn it on for your own account first, on the ', h('a', { href: '#/account' }, 'Account'), ' page.'));
  }
  return h('div', { class: 'stack' }, h('div', { class: 'page-head' }, h('h1', null, 'Workspace settings')),
    h('section', { class: 'panel stack' }, field('Workspace name', name), h('div', null, save)), sec, del);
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

function pageHome() {
  const scroll = id => e => { e.preventDefault(); document.getElementById(id)?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' }); };
  const jump = (id, label, cls) => h('a', { href: '#/', class: cls, onclick: scroll(id) }, label);
  const tick = h('span', { class: 'lp-tick', 'aria-hidden': 'true' }, '✓');
  const NS = 'http://www.w3.org/2000/svg';
  const row = (date, name, cat, amt, kind) => h('div', { class: 'lp-tr' }, h('span', { class: 'lp-d' }, date), h('span', { class: 'lp-m' }, name), h('span', { class: 'lp-c lp-c-' + kind }, cat), h('span', { class: 'lp-a' + (amt.startsWith('+') ? ' cr' : '') }, amt));
  const feat = (i, t, p) => h('div', { class: 'lp-card' }, ico(i), h('h3', null, t), h('p', null, p));
  const step = (n, t, p) => h('li', { class: 'lp-step' }, h('span', { class: 'lp-n' }, n), h('h3', null, t), h('p', null, p));
  const plan = (name, price, blurb, items, featured) => h('div', { class: 'lp-plan' + (featured ? ' feat' : '') },
    featured ? h('span', { class: 'lp-flag' }, trial ? `Free for ${trial}` : 'Most popular') : null,
    h('h3', null, name), h('p', { class: 'lp-pb' }, blurb),
    h('div', { class: 'lp-price' }, price, h('span', null, price === '₹0' ? ' forever' : ' / month')),
    h('ul', null, items.map(i => h('li', null, tick.cloneNode(true), i))),
    h('a', { class: 'lp-btn ' + (featured ? 'solid' : 'line'), href: '#/signup' }, price === '₹0' ? 'Start free' : 'Get ' + name));
  const faq = (q, a) => h('details', { class: 'lp-q' }, h('summary', null, q), h('p', null, a));
  const trial = trialText();

  const page = h('div', { class: 'lp' },
    h('a', { class: 'lp-announce', href: '#/signup' }, trial ? `New workspaces get Pro free for ${trial}` : 'Statements are read on your device and never uploaded', h('span', { 'aria-hidden': 'true' }, ' →')),
    lpNav([jump('features', 'Features'), jump('how', 'How it works'), jump('pricing', 'Pricing'), h('a', { href: '#/security' }, 'Security'), jump('faq', 'FAQ')]),
    h('main', null,
      h('section', { class: 'lp-hero' }, h('div', { class: 'lp-wrap lp-hero-in' },
        h('div', { class: 'lp-hero-copy' },
          h('p', { class: 'lp-kicker' }, h('i', null), 'Bank statement review for CA firms'),
          h('h1', null, 'Monthly statement review, ', h('em', null, 'on autopilot.')),
          h('p', { class: 'lp-sub' }, 'On-device AI sorts every transaction, flags duplicates and unusual payments, writes your review notes and exports to Tally. Your clients’ statements never leave your browser.'),
          h('div', { class: 'lp-cta' }, h('a', { class: 'lp-btn solid lg', href: '#/signup' }, 'Get started'), jump('how', 'See how it works', 'lp-btn line lg')),
          h('p', { class: 'lp-fine' }, trial ? `Pro free for your first ${trial}. No card needed.` : 'Free plan available. No card needed.')),
        h('div', { class: 'lp-glow', 'aria-hidden': 'true' }, Array.from({ length: 9 }, (_, i) => h('i', { style: `--i:${i}` }))))),
      h('section', { class: 'lp-trust' }, h('div', { class: 'lp-wrap lp-trust-in' },
        ['Reads PDF, CSV and Excel', 'Exports to Tally', 'On-device AI, zero uploads', 'Two-step sign-in', 'Full audit trail'].map(t => h('span', null, tick.cloneNode(true), t)))),
      h('section', { class: 'lp-sec lp-demo' }, h('div', { class: 'lp-wrap' },
        h('p', { class: 'lp-eyebrow' }, 'The review screen'), h('h2', null, 'Every entry sorted before you look'),
        h('div', { class: 'lp-shot', role: 'img', 'aria-label': 'Preview of the Statement Desk review screen with sample data' },
          h('div', { class: 'lp-bar' }, h('i', null), h('i', null), h('i', null), h('span', null, 'statementdesk · March review')),
          h('div', { class: 'lp-app' },
            h('aside', null, h('b', null, 'Clients'), ...['Acme Traders', 'Bright Dental', 'Kapoor & Sons', 'Nova Studio'].map((n, i) => h('span', { class: i === 1 ? 'on' : '' }, n, h('em', { class: 'dot s' + i }))), h('b', { class: 'gap' }, 'This month'), h('span', null, '3 of 4 received')),
            h('div', { class: 'lp-main' },
              h('div', { class: 'lp-stats' }, [['Money in', '₹4,82,300', 'cr'], ['Sorted by AI', '96%', ''], ['To check', '2', 'warn']].map(([a, b, c]) => h('div', null, h('small', null, a), h('strong', { class: c }, b)))),
              h('div', { class: 'lp-table' },
                row('02 Mar', 'Zomato Ltd', 'Meals', '−₹1,240', 'a'), row('03 Mar', 'Amazon Web Services', 'Software', '−₹8,615', 'b'),
                row('05 Mar', 'Client payment · Acme', 'Income', '+₹92,000', 'c'), row('07 Mar', 'Indian Oil', 'Travel', '−₹3,150', 'd'),
                row('09 Mar', 'Unknown merchant', 'Needs review', '−₹2,400', 'w')))))
      )),
      h('section', { class: 'lp-sec', id: 'features' }, h('div', { class: 'lp-wrap' },
        h('p', { class: 'lp-eyebrow' }, 'Features'), h('h2', null, 'The busywork, done for you'),
        h('p', { class: 'lp-lead' }, 'Autopilot does the sorting, checking and chasing. Your team only looks at what needs a human.'),
        h('div', { class: 'lp-grid' },
          feat('M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z', 'AI categorisation', 'Learns from your merchant rules and labels new merchants with a confidence score. Accept every suggestion in one click and it remembers.'),
          feat('M12 9v4 M12 17h.01 M10.3 3.9L2 18a2 2 0 001.7 3h16.6a2 2 0 001.7-3L13.7 3.9a2 2 0 00-3.4 0z', 'Exceptions found for you', 'Possible duplicate payments, unusually large debits, unexplained credits and broken balance chains are flagged before you start.'),
          feat('M6 3h12v18l-3-2-3 2-3-2-3 2z M9 8h6 M9 12h6', 'Review notes, written', 'A ready summary of totals, top spending, reconciliation and open items. Copy it into working papers or a client email.'),
          feat('M4 6h16M4 12h16M4 18h10', 'A board that moves itself', 'Opening a statement moves the client to In review. Clients who have not sent one get a drafted reminder.'),
          feat('M12 3l8 3v6c0 4.5-3.2 8-8 9-4.8-1-8-4.5-8-9V6z', 'Private AI, on your device', 'The model runs in your browser. Transactions, balances and descriptions never reach our servers or any AI provider.'),
          feat('M16 20v-1a4 4 0 00-4-4H7a4 4 0 00-4 4v1 M9.5 11a3.5 3.5 0 100-7 3.5 3.5 0 000 7 M21 20v-1a4 4 0 00-3-3.9 M16 4.1a3.5 3.5 0 010 6.8', 'Teams, roles and audit', 'Staff see only their assigned clients. Two-step sign-in and a full audit trail of who did what.')))),
      h('section', { class: 'lp-sec alt', id: 'how' }, h('div', { class: 'lp-wrap' },
        h('p', { class: 'lp-eyebrow' }, 'How it works'), h('h2', null, 'From statement to done in three steps'),
        h('ol', { class: 'lp-steps' },
          step('1', 'Add your clients', 'Create a book for each client or account and assign it to a team member.'),
          step('2', 'Drop in the statement', 'AI sorts every entry, checks the balances and flags exceptions in seconds, on your device.'),
          step('3', 'Check the flags, mark done', 'Accept the suggestions, look at what was flagged, copy the review notes and close the month.')))),
      h('section', { class: 'lp-sec' }, h('div', { class: 'lp-wrap lp-split' },
        h('div', null, h('p', { class: 'lp-eyebrow' }, 'Privacy'), h('h2', null, 'We cannot leak what we never receive'),
          h('p', { class: 'lp-lead' }, 'Most tools upload your statements. Statement Desk does the reading on your own device, so the sensitive part never reaches a server.')),
        h('div', { class: 'lp-two' },
          h('div', { class: 'lp-box' }, h('h3', null, 'Stays in your browser'), h('ul', null, ['Transactions and amounts', 'Balances and descriptions', 'Reference numbers', 'The statement file itself'].map(t => h('li', null, t)))),
          h('div', { class: 'lp-box' }, h('h3', null, 'Saved to your workspace'), h('ul', null, ['Merchant-name rules', 'Your own-account keywords', 'Client names and status', 'Counts and file types'].map(t => h('li', null, t))))),
        h('a', { class: 'lp-more', href: '#/security' }, 'How we protect your data →'))),
      h('section', { class: 'lp-sec alt', id: 'pricing' }, h('div', { class: 'lp-wrap' },
        h('p', { class: 'lp-eyebrow' }, 'Pricing'), h('h2', null, 'Simple plans that scale with your clients'),
        h('p', { class: 'lp-lead' }, trial ? `Every new workspace gets Pro free for the first ${trial}, so you can try it on real clients. Keep it, or stay on Free.` : 'Start free. Upgrade when you add clients or teammates.'),
        h('div', { class: 'lp-plans' },
          plan('Free', '₹0', 'One book, one person.', ['1 client book', '1 seat', 'AI autopilot', 'Exception flags']),
          plan('Pro', '₹499', 'For small teams and freelancers.', ['15 client books', '3 seats', 'Everything in Free', 'Audit trail'], true),
          plan('Firm', '₹2,499', 'For growing accounting firms.', ['150 client books', '15 seats', 'Everything in Pro', 'Role-based access'])))),
      h('section', { class: 'lp-sec', id: 'faq' }, h('div', { class: 'lp-wrap lp-faq' },
        h('p', { class: 'lp-eyebrow' }, 'FAQ'), h('h2', null, 'Questions, answered'),
        faq('Are my bank statements uploaded?', 'No. Files are read in your browser. Only merchant rules, own-account keywords, counts and file types are sent to the server.'),
        faq('Does the AI send my statements to an AI company?', 'No. The model runs inside your browser and learns from your saved merchant rules. No statement data reaches us or any AI provider.'),
        faq('Which file types are supported?', 'PDF, CSV and Excel statements.'),
        faq('Can I invite my team?', 'Yes. Pro includes 3 seats and Firm includes 15. Staff only see the books assigned to them.'),
        trial ? faq('What happens when the free Pro period ends?', `Nothing is charged automatically. After ${trial} you move to Free unless you choose a plan, and your books and rules stay as they are.`) : null,
        faq('Can I change plans later?', 'Yes. Upgrade or cancel from your account at any time.'))),
      h('section', { class: 'lp-final' }, h('div', { class: 'lp-wrap' },
        h('h2', null, 'Make this month’s review the easy one'),
        h('p', { class: 'lp-lead' }, 'Create a free workspace in under a minute.'),
        h('div', { class: 'lp-cta' }, h('a', { class: 'lp-btn solid lg', href: '#/signup' }, 'Start free'), h('a', { class: 'lp-btn line lg', href: '#/login' }, 'Sign in'))))),
    lpFoot());
  lpInit(page);
  return page;
}

function lpIco(d) { const NS = 'http://www.w3.org/2000/svg', s = document.createElementNS(NS, 'svg'), p = document.createElementNS(NS, 'path'); for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.7', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })) s.setAttribute(k, v); p.setAttribute('d', d); s.append(p); return h('span', { class: 'lp-ico', 'aria-hidden': 'true' }, s); }
const ico = lpIco;
// Header shared by the landing and policy pages.
function lpNav(links) {
  return h('header', { class: 'lp-nav' }, h('div', { class: 'lp-wrap lp-nav-in' },
    h('a', { class: 'lp-brand', href: '#/' }, h('span', { class: 'lp-logo', 'aria-hidden': 'true' }), h('span', { class: 'lp-brand-t' }, 'Statement Desk')),
    h('nav', { class: 'lp-links', 'aria-label': 'Primary' }, links),
    h('div', { class: 'lp-nav-cta' },
      h('button', { class: 'lp-theme', type: 'button', 'aria-label': 'Toggle light and dark theme' }, lpIco('M21 12.8A9 9 0 1111.2 3a7 7 0 009.8 9.8z'), lpIco('M12 8a4 4 0 100 8 4 4 0 000-8z M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4')),
      G.me?.user ? h('a', { class: 'lp-btn solid sm', href: '#/w' }, 'Open app') : [h('a', { class: 'lp-btn line sm', href: '#/login' }, 'Log in'), h('a', { class: 'lp-btn solid sm', href: '#/signup' }, 'Sign up')])));
}
function lpFoot() {
  const mail = G.me?.contactEmail;
  return h('footer', { class: 'lp-foot' }, h('div', { class: 'lp-wrap lp-foot-in' },
    h('div', { class: 'lp-foot-brand' }, h('a', { class: 'lp-brand', href: '#/' }, h('span', { class: 'lp-logo', 'aria-hidden': 'true' }), 'Statement Desk'), h('p', null, 'Statements never leave your browser.')),
    h('nav', { class: 'lp-foot-links', 'aria-label': 'Footer' }, h('a', { href: '#/security' }, 'Security'), h('a', { href: '#/privacy' }, 'Privacy'), h('a', { href: '#/terms' }, 'Terms'), mail ? h('a', { href: 'mailto:' + mail }, 'Contact') : null, h('a', { href: '#/login' }, 'Log in')),
    h('p', { class: 'lp-foot-c' }, '© ' + new Date().getFullYear() + ' Statement Desk')));
}

/* ================================================================ public policy pages */
// Plain statements of what the code does. Keep them true: change the page when the behaviour changes.
const DOCS = {
  security: () => ({ eyebrow: 'Security', title: 'How we protect your data', lead: 'Statement Desk is built so the most sensitive part of your work, the bank statement itself, never reaches us. This page says exactly what we hold and how it is protected.', sections: [
    ['Statements stay on your device', 'Statement files are opened and read inside your browser. Transactions, amounts, balances, descriptions and reference numbers are never sent to our servers or to any AI provider. The AI that sorts entries runs in your browser too.',
      'The server stores only what is needed to run your workspace:', ['Your account: name, email, a hash of your password and your two-step sign-in settings', 'Your workspace: its members and their roles, client (book) names, monthly status and assignments', 'Merchant-name rules, your own-account keywords and Tally ledger names', 'Counts and file types of the statements you open'],
      'Every release runs an automated test that opens real statements end to end, then searches every database table for statement text. A release that stores any cannot ship.',
      'To let you reopen a statement later, the last one you opened for a book can be kept in this browser’s own storage. It stays on that device; clear it from your browser settings at any time.'],
    ['Signing in', ['Passwords are hashed with scrypt, a slow, memory-hard algorithm. We never store or see them in plain text.', 'Two-step sign-in works with any authenticator app (TOTP), with one-time recovery codes. Authenticator secrets are encrypted with AES-256-GCM; recovery codes are stored only as hashes.', 'Workspace owners can require two-step sign-in for every member.', 'Sessions use HttpOnly, Secure, SameSite cookies that scripts cannot read. They expire after a period without use and after a maximum age, and you can sign out any device from your account page.', 'Changing your password signs out your other devices.', 'Sign-in, sign-up and password-reset attempts are rate limited per account and per network address.']],
    ['Inside your workspace', ['Every request is checked against the workspace it belongs to. Automated tests try to read and change other firms’ records on every route, and each attempt must be refused.', 'Four roles: owner, admin, member and viewer. Members see only the client books assigned to them.', 'An activity log records changes to members, books, rules, settings and billing: who made them and when.']],
    ['On the wire and in the browser', ['All traffic uses HTTPS, with HSTS so browsers refuse plain HTTP.', 'A strict Content Security Policy allows scripts only from our own site, which blocks injected code.', 'Every change is protected against cross-site request forgery with per-session tokens and origin checks.', 'Fonts and libraries are served from our own domain. The only outside script is Razorpay’s checkout, loaded when you choose to pay. Card and UPI details are entered with Razorpay and never reach our servers.', 'No analytics, advertising or tracking scripts.']],
    ['Infrastructure', 'The application runs on Render, the database is managed PostgreSQL on Neon, and email is sent through Brevo. Payments are handled by Razorpay. Each is reached over encrypted connections, and production refuses to start without HTTPS and its encryption key.'],
    ['Your data, your control', ['Download your account data as a file from your account page.', 'Delete your account from the same page.', 'Owners can delete a workspace, which removes its books, rules and activity log.']],
    ['Reporting a vulnerability', () => P('If you find a security problem, email ', mailLink(), ' with the steps to reproduce it. We will acknowledge your report and keep you updated while we fix it.'),
      'Please do not access or change other people’s data, and do not disrupt the service while testing. We will not take action against good-faith research that follows these rules.',
      () => P('Our contact details are also published at ', h('a', { href: '/.well-known/security.txt' }, '/.well-known/security.txt'), '.')],
  ] }),
  privacy: () => ({ eyebrow: 'Privacy policy', title: 'Your privacy', lead: 'This policy explains what personal data Statement Desk handles, why, and the rights you have under India’s Digital Personal Data Protection Act, 2023.', sections: [
    ['Who we are', 'Statement Desk provides software for reviewing bank statements. We decide how your account data is used, so for that data we are the data fiduciary. Information you add about your own clients, such as client names, is processed on behalf of your firm, which decides why it is used.',
      () => P('Questions or requests: ', mailLink(), '.')],
    ['What we never collect', 'The contents of bank statements. Files are read inside your browser; transactions, amounts, balances, descriptions and reference numbers are not sent to us.'],
    ['What we collect', ['Account: your name, email address, a hash of your password, and your two-step sign-in settings.', 'Workspace: its name, members and their roles, invitations (the invitee’s email address), client book names, monthly status, assignments, merchant-name rules, own-account keywords and Tally ledger names.', 'Usage counts: how many statements were opened and their file types.', 'Billing: your plan and the subscription and payment references from Razorpay. Card and UPI details are held by Razorpay, not by us.', 'Security records: the IP address and browser type of your signed-in sessions, and the IP address on activity-log entries.']],
    ['Why we use it', ['To provide the service and keep your workspace working.', 'To sign you in securely and protect accounts from abuse.', 'To send emails about your account: verification, password resets, invitations and billing.', 'To process payments for paid plans.', 'To meet legal obligations.'],
      'We do not sell your data, use it for advertising, or share it for anyone else’s marketing.'],
    ['Who processes it for us', ['Render: hosts the application.', 'Neon: hosts the database.', 'Brevo: sends our emails.', 'Razorpay: processes payments.'], 'These providers act on our instructions and may store data outside India.'],
    ['Cookies and browser storage', ['One cookie keeps you signed in. It is strictly necessary and is not used for tracking.', 'Your browser’s local storage remembers preferences such as theme, density and the last workspace you opened.', 'Your browser’s own database can keep the last statement you opened for a book so you can reopen it. It never leaves your device.'], 'We do not use analytics or advertising cookies.'],
    ['How long we keep it', ['Account and workspace data: while your account exists. Deleting your account or workspace removes it.', 'Expired sessions and sign-in links are deleted automatically.', 'Billing records may be kept longer where tax or accounting law requires.']],
    ['Your rights', ['Access: download your account data from your account page.', 'Correction: change your name and email from your account page, or ask us.', 'Erasure: delete your account from your account page, or ask us.', 'Withdraw consent: stop using the service and delete your account.', 'Nominate: name someone to exercise these rights if you cannot.', 'Grievance: complain to us, and if you are not satisfied, to the Data Protection Board of India.'],
      () => P('Our grievance officer can be reached at ', mailLink(), '. We will respond within the time the law requires.')],
    ['Children', 'Statement Desk is meant for professionals and is not for anyone under 18.'],
    ['Changes', 'If we change this policy we will update the date on this page, and tell you by email before any change that reduces your rights.'],
  ] }),
  terms: () => ({ eyebrow: 'Terms of service', title: 'Terms of service', lead: 'These terms apply when you use Statement Desk. By creating an account you agree to them.', sections: [
    ['Your account', ['You must be at least 18 and able to accept these terms, for yourself or for the firm you sign up for.', 'Keep your password and two-step sign-in device safe. You are responsible for what happens in your account.', 'Workspace owners decide who joins their workspace and what role each person has.']],
    ['Your data', ['You own the data you add. We use it only to provide the service, as described in the privacy policy.', 'Statements are read on your device and are not stored by us, so keep your own copies.', 'You confirm you are allowed to process your clients’ information in Statement Desk.']],
    ['Fair use', ['Do not break the law, harm other users, or try to get around security, rate limits or plan limits.', 'Do not probe the service in a way that disrupts it, or access data that is not yours. See the security page for how to report a vulnerability.', 'Do not resell the service without our written permission.']],
    ['Plans and payment', () => ['Prices are shown in Indian rupees on our website. Paid plans renew each month through Razorpay until you cancel.', trialText() ? `New workspaces get Pro free for ${trialText()}. Nothing is charged when it ends unless you choose a plan.` : null, 'You can cancel at any time from the billing page. Your plan continues until the end of the period you paid for.', 'Payments already made are not refunded for part of a month, except where the law requires.', 'We may change prices with at least 30 days’ notice by email.'].filter(Boolean)],
    ['AI suggestions are not advice', 'Categories, exception flags, review notes and Tally exports are produced automatically to save you time. They can be wrong. Check them before you rely on them; they are not accounting, tax or legal advice.'],
    ['Availability and changes', 'We work to keep Statement Desk available and secure but cannot promise it will never be interrupted. We may improve or change features; we will tell you before removing anything you pay for.'],
    ['Suspension and closing', 'We may suspend an account that breaks these terms or puts other users at risk. You can delete your account at any time from your account page.'],
    ['Liability', 'Statement Desk is provided as is. As far as the law allows, we are not liable for indirect or consequential losses, and our total liability for any claim is limited to the amount you paid us in the 12 months before it.'],
    ['Law', 'These terms are governed by the laws of India, and the courts of India have jurisdiction.'],
    ['Contact', () => P('Questions about these terms: ', mailLink(), '.')],
  ] }),
};
const P = (...parts) => h('p', null, ...parts);
function mailLink() { const m = G.me?.contactEmail || ''; return h('a', { href: 'mailto:' + m }, m); }
function pageDoc(kind) {
  const d = DOCS[kind](), body = b => { b = typeof b === 'function' ? b() : b; return Array.isArray(b) ? h('ul', null, b.map(x => h('li', null, x))) : typeof b === 'string' ? P(b) : b; };
  const others = Object.keys(DOCS).filter(k => k !== kind).map(k => h('a', { href: '#/' + k }, DOCS[k]().eyebrow));
  const page = h('div', { class: 'lp' },
    lpNav([h('a', { href: '#/' }, 'Product'), ...Object.keys(DOCS).map(k => h('a', { href: '#/' + k, 'aria-current': k === kind ? 'page' : null }, k[0].toUpperCase() + k.slice(1)))]),
    h('main', { class: 'lp-doc' }, h('div', { class: 'lp-wrap lp-doc-in' },
      h('header', { class: 'lp-doc-head' }, h('p', { class: 'lp-eyebrow' }, d.eyebrow), h('h1', null, d.title), h('p', { class: 'lp-lead' }, d.lead), h('p', { class: 'lp-fine' }, 'Last updated 9 November 2026')),
      d.sections.map(([t, ...b]) => h('section', null, h('h2', null, t), b.map(body))),
      h('p', { class: 'lp-doc-more' }, 'See also: ', others.flatMap((a, i) => i ? [' · ', a] : [a])))),
    lpFoot());
  lpInit(page);
  document.title = d.eyebrow + ' · ' + G.appName;
  root.replaceChildren(page);
}

// Landing page motion + theme. Transform/opacity only; one IntersectionObserver; honours reduced motion.
function lpInit(page) {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  // One theme for landing, sign-in and the app: the same 'theme' key and the same OS default.
  page.dataset.theme = isDark() ? 'dark' : 'light';
  page.querySelector('.lp-theme').addEventListener('click', () => { toggleTheme(); page.dataset.theme = isDark() ? 'dark' : 'light'; });
  const nav = page.querySelector('.lp-nav');
  const onScroll = () => { if (!page.isConnected) return removeEventListener('scroll', onScroll); nav.classList.toggle('stuck', scrollY > 8); };
  addEventListener('scroll', onScroll, { passive: true });
  page.addEventListener('pointermove', e => {
    const c = e.target.closest?.('.lp-card,.lp-plan,.lp-box,.lp-step'); if (!c) return;
    const b = c.getBoundingClientRect(); c.style.setProperty('--mx', e.clientX - b.left + 'px'); c.style.setProperty('--my', e.clientY - b.top + 'px');
  }, { passive: true });
  if (reduce) return;
  const els = [...page.querySelectorAll('.lp-sec .lp-eyebrow,.lp-sec h2,.lp-sec .lp-lead,.lp-card,.lp-step,.lp-plan,.lp-box,.lp-q,.lp-trust-in span,.lp-final .lp-wrap > *')];
  els.forEach(el => { el.classList.add('rv'); el.style.setProperty('--d', Math.min([...el.parentNode.children].indexOf(el), 6) * 70 + 'ms'); });
  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }), { rootMargin: '0px 0px -8% 0px' });
    requestAnimationFrame(() => els.forEach(el => io.observe(el)));
  } else els.forEach(el => el.classList.add('in'));
  // Hero demo: rows stagger in, totals count up, then the AI sorts the last unknown row.
  page.querySelectorAll('.lp-tr').forEach((r, i) => r.style.setProperty('--i', i));
  const nums = [...page.querySelectorAll('.lp-stats strong')], goal = [482300, 94, 2];
  const show = (el, n, i) => { el.textContent = i === 0 ? '₹' + Math.round(n).toLocaleString('en-IN') : Math.round(n) + (i === 1 ? '%' : ''); };
  nums.forEach((el, i) => show(el, 0, i));
  setTimeout(() => {
    const t0 = performance.now();
    const tick = t => { const p = Math.min((t - t0) / 1200, 1), k = 1 - Math.pow(1 - p, 3); nums.forEach((el, i) => show(el, goal[i] * k, i)); if (p < 1 && page.isConnected) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  }, 900);
  setTimeout(() => {
    if (!page.isConnected) return;
    const chip = page.querySelector('.lp-c-w'); if (!chip) return;
    chip.classList.replace('lp-c-w', 'lp-c-d'); chip.textContent = 'Travel · AI 92%';
    goal[1] = 96; nums[1].textContent = '96%'; nums[1].classList.add('pop'); chip.previousElementSibling.textContent = 'Uber India';
  }, 3600);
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
