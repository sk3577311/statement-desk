(() => {
'use strict';

/* ================================================================ basics */
const root = document.getElementById('root');
const G = { me: null, csrf: '', appName: 'Statement Desk', wsCache: new Map() };
const ROLE_LABEL = { owner: 'Owner', admin: 'Admin', member: 'Staff', viewer: 'Viewer' };
const ROLE_HELP = { owner: 'Everything, including billing and deleting the workspace', admin: 'Manage people and customers, import invoices, assign staff; see activity', member: 'Follow up assigned customers: payments, notes, promises, reminders', viewer: 'See assigned customers read-only' };
const nouns = () => ({ one: 'customer', many: 'customers', One: 'Customer', Many: 'Customers' }); // a book is a customer
const fmtDate = ms => ms ? new Date(ms).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '–';
const fmtDay = ms => ms ? new Date(ms).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '–';
const inr = n => '₹' + Number(n).toLocaleString('en-IN', Number.isInteger(+n) ? {} : { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// Element builder. User data is only ever set as text, never parsed as HTML.
try { document.documentElement.dataset.theme = localStorage.getItem('theme') || localStorage.getItem('lpTheme') || 'light'; const dn = localStorage.getItem('density'); if (dn) document.documentElement.dataset.density = dn; } catch {}
const isComfy = () => document.documentElement.dataset.density === 'comfortable';
function toggleDensity() { const d = isComfy() ? 'compact' : 'comfortable'; document.documentElement.dataset.density = d; try { localStorage.setItem('density', d); } catch {} toast(d === 'compact' ? 'Compact view' : 'Comfortable view'); }
const isDark = () => document.documentElement.dataset.theme ? document.documentElement.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
function toggleTheme(btn) { const t = isDark() ? 'light' : 'dark'; document.documentElement.dataset.theme = t; try { localStorage.setItem('theme', t); } catch {} if (btn) btn.textContent = t === 'dark' ? 'Light theme' : 'Dark theme'; }

// ---- Command palette (Cmd/Ctrl+K): jump to any page, customer or workspace. Built from what is already on screen, so it respects permissions. ----
const MOD = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+';
function openPalette() {
  if (!G.me?.user || document.querySelector('.pal')) return;
  const items = [], prev = document.activeElement;
  const add = (group, label, run, hint) => items.push({ group, label, run, hint: hint || '', key: (label + ' ' + (hint || '')).toLowerCase() });
  document.querySelectorAll('.nav a').forEach(a => add('Go to', a.querySelector('.lbl').textContent, () => { location.hash = a.getAttribute('href').slice(1); }));
  add('Go to', 'My account', () => { location.hash = '/account'; }); if (G.me?.user?.operator) add('Go to', 'Operator console', () => { location.hash = '/ops'; });
  const wid = (location.hash.match(/^#\/w\/([^/?]+)/) || [])[1];
  const addBooks = () => G.books.list.forEach(b => add('Customers', b.name, () => go(`/w/${wid}/books/${b.id}`), b.contactEmail));
  if (G.books && G.books.wid === wid) addBooks();
  else if (wid) api('GET', `/api/w/${wid}/books`).then(d => { G.books = { wid, list: d.books }; addBooks(); if (wrap.isConnected) draw(); }, () => {});
  const canAct = () => wid && G.books?.wid === wid && G.wsCache.get(wid)?.permissions['books.update'];
  const LABEL = {
    pay: c => [`Record ${rs(c.amount)} from ${c.b.name}`, `${rs(c.b.outstanding)} outstanding`],
    call: c => [`Log a call with ${c.b.name}`, c.b.contactPhone], remind: c => [`Email ${c.b.name} their statement`, c.b.contactEmail || 'no email yet'],
    promise: c => c.on ? [`${c.b.name} promised to pay by ${dayLabel(c.on)}`, rs(c.b.overdue || c.b.outstanding)] : [`${c.b.name} promised…`, 'add a date, like 20 nov'],
    whatsapp: c => [`WhatsApp ${c.b.name} a reminder`, c.b.contactPhone || 'no number yet'],
  };
  const cmdItems = () => canAct() ? parseCommand(input.value, G.books.list, todayIST()).map(c => {
    const [label, hint] = LABEL[c.verb](c);
    return { group: 'Do it', label, hint: hint || '', run: () => c.verb === 'promise' && !c.on ? toast('Add the date, like “promise mehta 20 nov”.', true) : doAction(wid, c.verb, c.b, c).then(refresh, e => toast(e.message, true)) };
  }) : [];
  (G.me.workspaces || []).forEach(w => add('Workspaces', 'Switch to ' + w.name, () => go('/w/' + w.id)));
  add('Actions', isDark() ? 'Switch to light theme' : 'Switch to dark theme', () => toggleTheme(document.querySelector('.theme-toggle')));
  add('Actions', isComfy() ? 'Switch to compact view' : 'Switch to comfortable view', toggleDensity);
  if (document.querySelector('.shell')) add('Actions', document.querySelector('.shell.pinned') ? 'Unpin sidebar' : 'Pin sidebar open', togglePin, MOD + '\\');
  add('Actions', 'Sign out', signOut);
  let sel = 0, shown = [];
  const list = h('ul', { class: 'pal-list', role: 'listbox' });
  const input = h('input', { class: 'pal-input', type: 'text', placeholder: 'Search, or type: pay 30k kiran · promise mehta 20 nov', 'aria-label': 'Command palette', autocomplete: 'off', spellcheck: 'false' });
  const close = () => { wrap.remove(); prev?.focus?.(); };
  const run = i => { const it = shown[i]; if (!it) return; close(); it.run(); };
  const draw = () => {
    const terms = input.value.toLowerCase().split(/\s+/).filter(Boolean);
    const cmds = cmdItems();
    shown = [...cmds, ...(cmds.length ? [] : items.filter(it => terms.every(t => it.key.includes(t))))].slice(0, 40);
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
  } }, h('div', { class: 'panel palette', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Command palette' }, input, list, h('div', { class: 'pal-foot tiny faint' }, '↑↓ to move · Enter to run · Esc to close · Try: pay 1.2L sharma, call nova, remind bhatia, wa kiran')));
  document.body.append(wrap); draw(); input.focus();
}
addEventListener('keydown', e => { if (!(e.metaKey || e.ctrlKey)) return; if (e.key.toLowerCase() === 'k') { e.preventDefault(); openPalette(); } else if (e.key === '\\') { e.preventDefault(); togglePin(); } });
async function signOut() { await api('POST', '/api/auth/logout', {}); G.me = null; G.csrf = ''; G.wsCache.clear(); go('/login'); }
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
// action: { label, run } adds a button, such as Undo.
function toast(msg, bad, action) {
  const t = document.getElementById('toast');
  t.replaceChildren(msg, action ? h('button', { class: 'toast-act', type: 'button', onclick: () => { t.hidden = true; action.run(); } }, action.label) : '');
  t.className = 'toast' + (bad ? ' bad' : ''); t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, action ? 10000 : 7000);
}

/* ---- motion: rolling figures, gliding rows, page cross-fade. All off under prefers-reduced-motion. ---- */
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const rolled = new Map(); // last value shown per key, so a figure rolls from where it was
function roll(key, value, fmt) {
  const el = h('span', { class: 'v' }, fmt(value)), from = rolled.get(key) ?? 0;
  rolled.set(key, value);
  if (from === value || calm.matches) return el;
  const t0 = performance.now(), step = t => { const k = Math.min(1, (t - t0) / 700); el.textContent = fmt(from + (value - from) * (1 - (1 - k) ** 3)); if (k < 1) requestAnimationFrame(step); };
  el.textContent = fmt(from); requestAnimationFrame(step);
  return el;
}
// FLIP: children keyed by data-k glide from where they were to where update() puts them.
function flip(box, update) {
  const was = new Map([...box.children].map(el => [el.dataset.k, el.getBoundingClientRect().top]));
  update();
  if (calm.matches || !was.size) return;
  for (const el of box.children) {
    const top = was.get(el.dataset.k);
    if (top == null) el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220 });
    else if (top !== el.getBoundingClientRect().top) el.animate([{ transform: `translateY(${top - el.getBoundingClientRect().top}px)` }, { transform: 'none' }], { duration: 320, easing: 'cubic-bezier(.2,.7,.2,1)' });
  }
}
// Re-draws the current page in place after an action (so figures roll and rows glide); pages that can't, re-route.
const refresh = () => (G.refresh ? G.refresh() : route());

/* ---- command bar: "pay 30k kiran", "promise mehta 20 nov", "call bhatia", "remind nova", "wa sharma" ---- */
const VERB = { pay: 'pay', paid: 'pay', got: 'pay', received: 'pay', call: 'call', called: 'call', remind: 'remind', email: 'remind', promise: 'promise', promised: 'promise', wa: 'whatsapp', whatsapp: 'whatsapp' };
const UNIT = { k: 1e3, l: 1e5, lac: 1e5, lakh: 1e5, lakhs: 1e5, cr: 1e7, crore: 1e7 };
const cmdAmount = w => { const m = w.replace(/[₹,]/g, '').match(/^(?:rs\.?)?(\d+(?:\.\d+)?)(k|l|lac|lakhs?|cr|crore)?$/i); return m ? Math.round(+m[1] * (UNIT[(m[2] || '').toLowerCase()] || 1) * 100) : null; };
const MONTHS = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
function cmdDate(s, today) {
  const T = new Date(today + 'T00:00:00Z'), y = T.getUTCFullYear();
  const fut = (m, d) => { const v = ymd(y, m, d); return v && v < today ? ymd(y + 1, m, d) : v; };
  const rules = [
    [/\btoday\b/, () => today], [/\b(tomorrow|tmrw)\b/, () => addDays(today, 1)], [/\bnext week\b/, () => addDays(today, 7)],
    [/\bin (\d{1,2}) days?\b/, m => addDays(today, +m[1])],
    [/\b(sun|mon|tue|wed|thu|fri|sat)(?:day|sday|nesday|rsday|urday)?\b/, m => addDays(today, (DAYS.indexOf(m[1]) - T.getUTCDay() + 7) % 7 || 7)],
    [new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)? (${MONTHS})\\b`), m => fut(MON[m[2].slice(0, 3)], +m[1])],
    [new RegExp(`\\b(${MONTHS}) (\\d{1,2})(?:st|nd|rd|th)?\\b`), m => fut(MON[m[1].slice(0, 3)], +m[2])],
    [/\b(\d{1,2})[/-](\d{1,2})\b/, m => fut(+m[2], +m[1])],
  ];
  for (const [re, f] of rules) { const m = s.match(re), on = m && f(m); if (on) return { on, rest: s.replace(m[0], ' ') }; }
  return { on: null, rest: s };
}
function cmdCustomers(rest, books) {
  const words = rest.toLowerCase().split(/\s+/).filter(w => w && !['from', 'to', 'for', 'with', 'by', 'on', 'rs', 'inr', 'pay', 'paid'].includes(w));
  if (!words.length) return [];
  return books.map(b => {
    const n = b.name.toLowerCase(), parts = n.split(/[^\p{L}\p{N}]+/u);
    if (!words.every(w => n.includes(w))) return null;
    return [b, words.filter(w => parts.some(p => p.startsWith(w))).length * 2 + (b.overdue ? 1 : 0)];
  }).filter(Boolean).sort((a, b) => b[1] - a[1]).slice(0, 4).map(x => x[0]);
}
function parseCommand(q, books, today) {
  const m = q.trim().toLowerCase().match(/^(\S+)\s+(.+)$/), verb = m && VERB[m[1]];
  if (!verb) return [];
  let rest = m[2], amount = null, on = null;
  if (verb === 'pay') rest = rest.split(/\s+/).filter(w => { const a = amount == null && cmdAmount(w); if (a) amount = a; return !a; }).join(' ');
  if (verb === 'promise') ({ on, rest } = cmdDate(rest, today));
  return cmdCustomers(rest, books).map(b => ({ verb, b, amount: verb === 'pay' ? amount ?? b.outstanding : null, on }));
}
// One place that runs a follow-up action, for the command bar and the Today list. Throws on failure.
async function doAction(wid, verb, b, x = {}) {
  const base = `/api/w/${wid}/books/${b.id}`;
  if (verb === 'pay') {
    const r = await api('POST', `${base}/payments`, { amount: x.amount, paidOn: todayIST(), note: x.note || undefined });
    toast(`${rs(x.amount)} from ${b.name} recorded.`, false, { label: 'Undo', run: async () => { try { for (const id of r.payments) await api('DELETE', `${base}/payments/${id}`); toast('Payment removed.'); refresh(); } catch (e) { toast(e.message, true); } } });
  } else if (verb === 'call') { await api('POST', `${base}/activities`, { kind: 'call', text: x.text || 'Called' }); toast(`Call with ${b.name} logged.`); }
  else if (verb === 'promise') { await api('POST', `${base}/activities`, { kind: 'promise', promiseOn: x.on, text: x.text || '' }); toast(`${b.name} promised to pay by ${dayLabel(x.on)}. Reminders wait until then.`); }
  else if (verb === 'remind') { await api('POST', `${base}/remind`, {}); toast(`Statement emailed to ${b.contactEmail}.`); }
  else if (verb === 'whatsapp') await whatsapp(wid, b.id);
}
// WhatsApp: opens a chat with the reminder typed in, from the user's own WhatsApp, and logs it. No WhatsApp Business account needed.
const waNumber = p => { let d = String(p || '').replace(/\D/g, '').replace(/^0+/, ''); if (d.length === 10) d = '91' + d; return d.length >= 11 && d.length <= 15 ? d : null; };
async function whatsapp(wid, bid) {
  const d = await api('GET', `/api/w/${wid}/books/${bid}`), b = d.book, num = waNumber(b.contactPhone);
  if (!num) throw new Error(`Add a mobile number for ${b.name} first.`);
  const ws = G.wsCache.get(wid)?.workspace.name || '';
  const url = `https://wa.me/${num}?text=${encodeURIComponent(`Hello ${b.name}, a reminder from ${ws}: ${b.overdue ? `${rs(b.overdue)} is overdue` : `${rs(b.outstanding)} is due`} on your account. Statement${G.wsCache.get(wid)?.workspace.upiId ? ' and UPI payment' : ''}: ${d.statementUrl}`)}`;
  const win = open(url, '_blank', 'noopener');
  await api('POST', `/api/w/${wid}/books/${bid}/activities`, { kind: 'whatsapp' });
  toast(`WhatsApp reminder for ${b.name} logged.`, false, win ? null : { label: 'Open WhatsApp', run: () => open(url, '_blank', 'noopener') });
}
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
function download(name, text, type = 'application/json') {
  const url = URL.createObjectURL(new Blob([text], { type }));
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
  G.refresh = null;
  const m = document.getElementById('main');
  if (m && location.hash.startsWith('#/w/')) m.replaceChildren(skeleton());
  await routeInner();
}
async function routeInner() {
  const hash = location.hash.slice(1) || '/';
  const [p0, p1, p2, p3, p4] = hash.split('?')[0].split('/').filter(Boolean);
  window.scrollTo(0, 0);
  let me;
  try { me = await loadMe(); } catch (e) {
    if (hash === '/') { root.replaceChildren(pageHome()); return; }
    authFrame(h('h2', null, 'Cannot reach the server'), h('p', { class: 'muted' }, e.message), h('button', { class: 'btn', onclick: route }, 'Try again')); return;
  }
  const pub = { login: pageLogin, signup: pageSignup, forgot: pageForgot, reset: pageReset, verify: pageVerify, invite: pageInvite, mfa: pageMfa, s: pageStatement, security: pageDoc, privacy: pageDoc, terms: pageDoc, demo: pageDemo };
  const TITLES = { login: 'Log in', signup: 'Sign up', forgot: 'Forgot password', reset: 'New password', verify: 'Confirm email', invite: 'Invitation', mfa: 'Two-step sign-in' };
  if (pub[p0]) { document.title = TITLES[p0] ? `${TITLES[p0]} · ${G.appName}` : G.appName; return pub[p0](p0 in DOCS ? p0 : p1); }
  if (!me.user) { if (hash === '/') return root.replaceChildren(pageHome()); sessionStorage.setItem('after', hash); return go(me.mfaPending ? '/mfa' : '/login'); }
  if (p0 === 'secure') return me.user.mfaEnrol ? pageSecure() : go('/');
  if (me.user.mfaEnrol) return go('/secure');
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
    if (p2 === 'books' && p3 && p4 === 'case') return pageCase(info, p3);
    if (p2 === 'books' && p3) return shell(info, 'board', await pageBook(info, p3));
    if (p2 === 'today') return shell(info, 'today', await pageToday(info));
    if (p2 === 'insights') return shell(info, 'insights', await pageInsights(info));
    if (p2 === 'inbox') return shell(info, 'inbox', await pageInbox(info));
    if (p2 === 'calendar') return shell(info, 'calendar', await pageCalendar(info));
    if (p2 === 'goals') return shell(info, 'goals', await pageGoals(info));
    if (p2 === 'risk') return shell(info, 'risk', await pageRisk(info));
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
function afterLogin() { const a = sessionStorage.getItem('after'); sessionStorage.removeItem('after'); G.wsCache.clear(); go(a && !/^\/?(login|signup|mfa|secure)/.test(a) ? a : '/'); }

/* ================================================================ shell */
function brand(small) { return h('div', { class: 'brand' }, h('span', { class: 'brand-mark', 'aria-hidden': 'true' }, '₹'), small ? null : G.appName); }
const ICONS = {
  home: 'M3 10.5 12 3l9 7.5V21h-6v-6H9v6H3z',
  today: 'M9 11l3 3 8-8 M20 12v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h9',
  insights: 'M3 3v18h18 M7 15l4-4 3 3 6-6',
  board: 'M3 3h7v9H3z M14 3h7v5h-7z M14 12h7v9h-7z M3 16h7v5H3z',
  team: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2 M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8 M22 21v-2a4 4 0 0 0-3-3.87 M16 3.13a4 4 0 0 1 0 7.75',
  billing: 'M2 5h20v14H2z M2 10h20',
  activity: 'M22 12h-4l-3 9L9 3l-3 9H2',
  settings: 'M4 21v-7 M4 10V3 M12 21v-9 M12 8V3 M20 21v-5 M20 12V3 M1 14h6 M9 8h6 M17 16h6',
  search: 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16z M21 21l-4.3-4.3',
  pin: 'M3 4h18v16H3z M9 4v16',
  more: 'M5 12h.01 M12 12h.01 M19 12h.01',
  inbox: 'M22 12h-6l-2 3h-4l-2-3H2 M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z',
  calendar: 'M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z M16 2v4 M8 2v4 M3 10h18',
  goals: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z M12 18a6 6 0 1 0 0-12 6 6 0 0 0 0 12z M12 14a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
  risk: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z M12 8v4 M12 16h.01',
  flame: 'M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.07-2.14-.22-4.05 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.15.43-2.29 1-3a2.5 2.5 0 0 0 2.5 2.5z',
  trophy: 'M6 9H4.5a2.5 2.5 0 0 1 0-5H6 M18 9h1.5a2.5 2.5 0 0 0 0-5H18 M4 22h16 M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22 M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22 M18 2H6v7a6 6 0 0 0 12 0V2z',
  zap: 'M13 2 3 14h9l-1 8 10-12h-9l1-8z',
  sparkle: 'M12 3l1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2z M19 3v4 M21 5h-4',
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
  const mobileNav = [...document.querySelectorAll('.dock .nav a')].map(a => item(a.querySelector('.lbl').textContent, () => { location.hash = a.getAttribute('href').slice(1); }, 'mob-only' + (a.getAttribute('aria-current') ? ' on' : '')));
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
  const n = nouns();
  const link = (key, href, label, count) => h('a', { href: '#' + href, 'aria-current': active === key ? 'page' : null, title: label }, icon(key), h('span', { class: 'lbl' }, label),
    count != null ? h('em', { class: 'nav-n', hidden: !count, 'aria-label': `${count} waiting` }, count > 99 ? '99+' : count) : null);
  const sep = label => info && h('span', { class: 'nav-sep', 'aria-hidden': 'true' }, h('span', { class: 'lbl' }, label));
  const nav = h('nav', { class: 'nav', 'aria-label': 'Sections' },
    info && link('today', `/w/${wid}/today`, 'Today'),
    info && link('inbox', `/w/${wid}/inbox`, 'Inbox', info.inbox || 0),
    info ? link('board', `/w/${wid}`, n.Many) : link('home', '/', 'Home'),
    info && link('calendar', `/w/${wid}/calendar`, 'Calendar'),
    sep('Grow'),
    info && link('goals', `/w/${wid}/goals`, 'Goals'),
    info && link('risk', `/w/${wid}/risk`, 'Risk'),
    info && link('insights', `/w/${wid}/insights`, 'Forecast'),
    sep('Manage'),
    info && link('team', `/w/${wid}/team`, 'Team'),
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
  document.title = [content?.querySelector?.('h1')?.textContent, G.appName].filter(Boolean).join(' · ');
  const banners = [];
  if (!me.user.mfa && info && ['owner', 'admin'].includes(info.role)) banners.push(h('div', { class: 'banner' }, h('span', { class: 'pill warn' }, 'Security'), 'You manage people and financial records. Turn on two-step sign-in.', h('a', { href: '#/account' }, 'Set it up')));
  const swap = () => root.replaceChildren(h('div', { class: 'shell' + (pinned ? ' pinned' : '') }, dock, h('main', { class: 'main', id: 'main' }, banners, content)));
  if (document.startViewTransition && !calm.matches && root.querySelector('.shell')) document.startViewTransition(swap).ready.catch(() => {});
  else swap();
}
function pageNoWorkspace() {
  return h('div', { class: 'panel empty' }, h('h2', null, 'You are not in any workspace'), h('p', null, 'Ask your firm to invite you, or create your own by signing up with a different email.'));
}
function authFrame(...kids) {
  // Split screen: brand panel on the left (hidden on phones), the form on the right.
  root.replaceChildren(h('div', { class: 'auth' },
    h('aside', { class: 'auth-side' }, h('div', { class: 'auth-side-in' }, brand(), h('p', null, 'Get paid faster. Statements of account, automatic reminders and follow-ups for every unpaid invoice.'))),
    h('div', { class: 'auth-main' }, h('a', { class: 'auth-home', href: '#/' }, '← Home'),
      h('div', { class: 'auth-card' }, brand(), h('div', { class: 'panel form' }, kids),
        h('p', { class: 'promise' }, 'Encrypted in transit, isolated per company, every action logged. ', h('a', { href: '#/security' }, 'Security'))))));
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
// Last step of sign-up: new accounts must turn on two-step sign-in before they can use the app.
async function pageSecure() {
  const s = await api('POST', '/api/me/mfa/setup', {});
  const code = input('code', { inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 6, required: true });
  const err = errBox(), btn = h('button', { class: 'btn primary block', type: 'submit' }, 'Turn on and continue');
  authFrame(h('form', { class: 'form', onsubmit: busy(btn, async () => {
    try {
      const r = await api('POST', '/api/me/mfa/enable', { code: code.value });
      G.me.user.mfa = true; G.me.user.mfaEnrol = false;
      authFrame(h('h1', null, 'You are protected'), h('p', { class: 'muted small' }, 'Each recovery code signs you in once if you lose your phone. They are shown only now. Store them in a password manager.'),
        h('div', { class: 'codes' }, r.recoveryCodes.map(c => h('span', null, c))),
        h('button', { class: 'btn', type: 'button', onclick: () => download('recovery-codes.txt', r.recoveryCodes.join('\n')) }, 'Download'),
        h('button', { class: 'btn primary block', type: 'button', onclick: () => { G.me = null; afterLogin(); } }, 'I saved them, open my desk'));
    } catch (e) { showErr(err, e); }
  }) }, h('h1', null, 'Secure your account'), h('p', { class: 'muted small' }, 'One last step. Scan this with an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, Authy), then type the 6-digit code it shows.'), err,
    h('img', { class: 'qr', alt: 'QR code for your authenticator app', src: 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(s.qrSvg))) }),
    h('div', { class: 'small' }, 'Key: ', h('code', { class: 'num' }, s.secret.replace(/(.{4})/g, '$1 ').trim())),
    field('6-digit code', code), btn, h('div', { class: 'auth-foot' }, h('a', { href: '#/login', onclick: async e => { e.preventDefault(); await api('POST', '/api/auth/logout', {}); G.me = null; go('/login'); } }, 'Sign out'))));
  code.focus();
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
function trialText() { const d = G.me?.trialDays || 0; return !d ? '' : d >= 60 ? `${Math.round(d / 30)} months` : `${d} days`; }
function pageSignup() {
  if (G.me?.user) return afterLogin();
  const inviteToken = sessionStorage.getItem('signupInvite');
  const name = input('name', { autocomplete: 'name', required: true, maxlength: 80 });
  const email = input('email', { type: 'email', autocomplete: 'email', required: true });
  const pw = input('password', { type: 'password', autocomplete: 'new-password', required: true, minlength: 10 });
  const wsName = input('wsname', { maxlength: 80, placeholder: 'e.g. Malik Traders Pvt Ltd' });
  const wsLabel = h('label', { for: 'wsname' }, 'Company name');
  const err = errBox(), btn = h('button', { class: 'btn primary block', type: 'submit' }, 'Create account');
  const form = h('form', { class: 'form', onsubmit: busy(btn, async () => {
    err.hidden = true;
    try {
      const r = await api('POST', '/api/auth/signup', { name: name.value, email: email.value, password: pw.value, workspaceName: wsName.value || undefined, inviteToken: inviteToken || undefined });
      sessionStorage.removeItem('signupInvite');
      if (r.signedIn) sessionStorage.removeItem('invite'); // the invitation was accepted as part of sign-up
      if (r.signedIn) { G.wsCache.clear(); return go('/w/' + r.workspaceId); }
      authFrame(h('h1', null, 'Check your email'), h('p', null, `We sent a confirmation link to ${email.value}. Open it to finish creating your account.`), h('p', { class: 'muted small' }, 'Nothing arrived? Check spam, or sign in and we can send it again.'), h('a', { class: 'btn', href: '#/login' }, 'Go to sign in'));
    } catch (e) { showErr(err, e); }
  }) }, h('h1', null, inviteToken ? 'Join your team' : 'Create your account'), err,
    inviteToken ? h('p', { class: 'muted small' }, 'Use the email address the invitation was sent to.') : trialText() ? h('p', { class: 'muted small', style: 'margin:0' }, `Pro is free for your first ${trialText()}. No card needed.`) : null,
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
  try { await api('POST', '/api/auth/verify', { token }); authFrame(h('h1', null, 'Email confirmed'), h('p', null, 'Sign in to finish: the last step is turning on two-step sign-in.'), h('a', { class: 'btn primary', href: '#/login' }, 'Sign in')); }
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

/* ================================================================ receivables dashboard */
const rs = p => inr(Math.round(p) / 100); // paise → ₹
const dayLabel = d => d ? new Date(d + 'T00:00:00Z').toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '–';
const lateText = n => n > 0 ? `${n} day${n === 1 ? '' : 's'} late` : n === 0 ? 'Due today' : `Due in ${-n} day${n === -1 ? '' : 's'}`;
const AGE = [['current', 'Not due yet'], ['d30', '1–30 days'], ['d60', '31–60 days'], ['d90', '61–90 days'], ['older', 'Over 90 days']];
function nextStep(b, today) {
  if (!b.outstanding) return h('span', { class: 'tiny faint' }, 'Paid up');
  if (b.promiseOn) return b.promiseOn >= today ? h('span', { class: 'pill good' }, 'Promised ' + dayLabel(b.promiseOn)) : h('span', { class: 'pill bad' }, 'Promise missed ' + dayLabel(b.promiseOn));
  if (!b.contactEmail) return h('span', { class: 'pill warn' }, 'No email');
  if (b.remindersPaused) return h('span', { class: 'tiny faint' }, 'Reminders paused');
  return h('span', { class: 'tiny faint' }, b.lastRemindedOn ? 'Reminded ' + dayLabel(b.lastRemindedOn) : 'Not reminded yet');
}
// Money map layout: x = days late, radius = sqrt(owed); bubbles only slide up/down to stop overlapping.
function bubbles(books, W, H) {
  const out = books.filter(b => b.outstanding > 0).sort((a, b) => b.outstanding - a.outstanding).slice(0, 40).map((b, i, l) => {
    const r = 16 + 40 * Math.sqrt(b.outstanding / l[0].outstanding);
    return { b, r, x: r + Math.min(b.daysLate || 0, 120) / 120 * (W - 2 * r), y: H / 2 + (i % 2 ? 1 : -1) * (i * 7 % (H / 3)) };
  });
  for (let k = 0; k < 60; k++) for (const a of out) for (const c of out) if (a !== c) {
    const dx = a.x - c.x, dy = a.y - c.y, m = a.r + c.r + 4, need = Math.sqrt(Math.max(0, m * m - dx * dx)) - Math.abs(dy);
    if (need > 0) a.y = Math.min(H - a.r, Math.max(a.r, a.y + (dy >= 0 ? 1 : -1) * need / 2));
  }
  return out;
}
const ageIdx = d => !d || d <= 0 ? 0 : d <= 30 ? 1 : d <= 60 ? 2 : d <= 90 ? 3 : 4;

// The money map panel. pick(b), when given, replaces the link (used by the public demo).
function moneyMap(books, href, pick) {
  const W = 1000, H = 300, ps = bubbles(books, W, H);
  return ps.length ? h('section', { class: 'panel stack', 'aria-label': 'Money map' },
    h('div', { class: 'spread' }, h('h2', null, 'Money map'), h('span', { class: 'small muted' }, 'Bigger bubble, more owed. Further right, later.')),
    h('div', { class: 'mm-w' }, h('div', { class: 'mm-in' },
      h('div', { class: 'mm' }, ps.map(({ b, x, y, r }, i) => h('a', { class: 'mm-b age-' + ageIdx(b.daysLate), href: href(b), onclick: pick ? e => { e.preventDefault(); pick(b); } : null, title: `${b.name} · ${rs(b.outstanding)}${b.daysLate ? ` · ${b.daysLate} days late` : ''}`, style: `left:${x / W * 100}%; top:${y / H * 100}%; width:${r * 2 / W * 100}%; --d:${i * 30}ms` }, r >= 26 ? b.name.split(/\s+/)[0] : null))),
      h('div', { class: 'mm-ax' }, ['Not due', '30 days', '60 days', '90 days', '120+'].map(t => h('span', null, t)))))) : '';
}

async function pageBoard(info) {
  const wid = info.workspace.id, n = nouns();
  let data = await api('GET', `/api/w/${wid}/books`);
  G.books = { wid, list: data.books };
  let filter = 'all', search = '';
  const FILTERS = { all: () => true, late: b => b.overdue > 0, promised: b => b.promiseOn && b.outstanding, noemail: b => b.outstanding && !b.contactEmail, hold: b => b.stop };
  const tbody = h('tbody');
  const render = () => {
    const rows = data.books.filter(b => FILTERS[filter](b) && (!search || (b.name + ' ' + b.contactEmail + ' ' + b.assignees.map(a => a.name).join(' ')).toLowerCase().includes(search)))
      .sort((a, b) => b.overdue - a.overdue || b.outstanding - a.outstanding || a.name.localeCompare(b.name));
    flip(tbody, () => tbody.replaceChildren(...(rows.length ? rows.map(b => h('tr', { 'data-k': b.id },
      h('td', { class: 'name' }, h('a', { href: `#/w/${wid}/books/${b.id}` }, b.name), b.contactEmail ? h('div', { class: 'tiny faint' }, b.contactEmail) : null),
      h('td', { class: 'num r' }, b.outstanding ? rs(b.outstanding) : '–', b.open ? h('div', { class: 'tiny faint' }, `${b.open} invoice${b.open === 1 ? '' : 's'}`) : null),
      h('td', { class: 'num r' }, b.overdue ? h('span', { class: 'late' }, rs(b.overdue)) : '–', b.daysLate ? h('div', { class: 'tiny faint' }, `oldest ${b.daysLate} days`) : b.nextDue ? h('div', { class: 'tiny faint' }, 'next due ' + dayLabel(b.nextDue)) : null),
      h('td', null, h('div', { class: 'chips' }, nextStep(b, data.today), b.stop ? h('span', { class: 'pill bad', title: b.stop === 'limit' ? 'Over the credit limit' : '60 or more days late' }, 'Hold supply') : null, b.gstBy ? h('span', { class: 'pill warn', title: 'Their GST input credit must be reversed if unpaid 180 days after the invoice date' }, 'GST ' + dayLabel(b.gstBy)) : null)),
      h('td', null, h('div', { class: 'chips' }, b.assignees.length ? b.assignees.map(a => h('span', { class: 'chip' }, a.name)) : h('span', { class: 'tiny faint' }, 'Unassigned'))),
    )) : [h('tr', { 'data-k': 'empty' }, h('td', { colspan: 5 }, h('div', { class: 'empty' }, data.books.length ? 'Nothing matches.' : emptyBoard(info))))])));
  };
  const tile = (key, label, value, sub) => h('button', { 'aria-pressed': String(filter === key), disabled: !FILTERS[key], onclick: () => { filter = filter === key ? 'all' : key; drawTiles(); render(); } },
    h('span', { class: 'small muted' }, label), value, sub ? h('span', { class: 'tiny faint' }, sub) : null);
  const statBar = h('div', { class: 'statbar', role: 'group', 'aria-label': 'Filter customers' });
  const drawTiles = () => {
    const t = data.totals, promised = data.books.filter(FILTERS.promised).length;
    statBar.replaceChildren(
      tile('all', 'Outstanding', roll(wid + 'out', t.outstanding, rs), `${t.customers} ${t.customers === 1 ? n.one : n.many}`),
      tile('late', 'Overdue', roll(wid + 'due', t.overdue, rs), `${t.late} ${t.late === 1 ? n.one : n.many} late`),
      tile('promised', 'Promised', roll(wid + 'pr', promised, v => String(Math.round(v))), 'payment promises'),
      tile('collected', 'Collected this month', roll(wid + 'col', t.collected, rs), 'recorded payments'));
  };
  const ageBox = h('div');
  const drawAgeing = () => {
    const ageTotal = AGE.reduce((s, [k]) => s + data.ageing[k], 0);
    ageBox.replaceChildren(ageTotal ? h('section', { class: 'panel stack', 'aria-label': 'Ageing' },
      h('div', { class: 'spread' }, h('h2', null, 'Ageing'), h('span', { class: 'small muted' }, 'How long unpaid money has been due')),
      h('div', { class: 'age-bar', role: 'img', 'aria-label': AGE.map(([k, l]) => `${l}: ${rs(data.ageing[k])}`).join(', ') }, AGE.map(([k], i) => h('span', { class: 'age-' + i, style: `flex-grow:${data.ageing[k]}` }))),
      h('div', { class: 'age-legend' }, AGE.map(([k, l], i) => h('div', null, h('span', { class: 'small muted' }, h('i', { class: 'age-' + i }), l), h('b', { class: 'num' }, rs(data.ageing[k])))))) : '');
  };
  const mapBox = h('div');
  const drawMap = () => mapBox.replaceChildren(moneyMap(data.books, b => `#/w/${wid}/books/${b.id}`));
  const todayNote = h('div');
  const drawToday = () => (todayNote.hidden = !data.queue.length, todayNote).replaceChildren(data.queue.length ? h('a', { class: 'banner go', href: `#/w/${wid}/today` }, h('span', { class: 'pill' }, 'Today'), `${data.queue.length} ${data.queue.length === 1 ? n.one : n.many} to follow up, most urgent first.`, h('b', null, 'Start →')) : '');
  G.refresh = async () => { data = await api('GET', `/api/w/${wid}/books`); G.books = { wid, list: data.books }; drawTiles(); drawAgeing(); drawMap(); drawToday(); render(); };
  drawTiles(); drawAgeing(); drawMap(); drawToday(); render();
  const usageNote = `${info.usage.books} of ${info.plan.books} ${n.many} on ${info.plan.name}`;
  const hold = data.books.filter(FILTERS.hold).length;
  return h('div', { class: 'stack' },
    h('div', { class: 'page-head' },
      h('div', null, h('div', { class: 'eyebrow' }, info.workspace.name), h('h1', null, 'Receivables'), h('div', { class: 'small muted' }, usageNote)),
      h('div', { class: 'row' },
        info.permissions['books.update'] && data.books.length ? h('button', { class: 'btn', onclick: () => bankDialog(info) }, 'Match bank statement') : null,
        info.permissions['invoices.import'] ? h('button', { class: 'btn', onclick: () => importDialog(info) }, 'Import invoices') : null,
        info.permissions['books.create'] ? h('button', { class: 'btn primary', onclick: () => addBookDialog(info) }, `Add ${n.one}`) : null)),
    data.books.length && !info.workspace.remindersOn && info.permissions['workspace.update'] ? h('div', { class: 'banner' }, h('span', { class: 'pill' }, 'Tip'), 'Automatic reminders are off. Turn them on and customers get their statement before and after each due date.', h('a', { href: `#/w/${wid}/settings` }, 'Turn on')) : null,
    todayNote,
    h('div', null, statBar, ageBox),
    mapBox,
    h('div', { class: 'row' }, h('input', { class: 'input', type: 'search', placeholder: `Search ${n.many} or staff`, 'aria-label': 'Search', style: 'max-width:340px', oninput: e => { search = e.target.value.trim().toLowerCase(); render(); } }),
      h('button', { class: 'btn sm ghost', onclick: () => { filter = filter === 'noemail' ? 'all' : 'noemail'; render(); } }, 'Missing email'),
      hold ? h('button', { class: 'btn sm ghost', onclick: () => { filter = filter === 'hold' ? 'all' : 'hold'; render(); } }, `Hold supply (${hold})`) : null),
    h('div', { class: 'tbl-wrap' }, h('table', { class: 'board' }, h('thead', null, h('tr', null, h('th', null, n.One), h('th', { class: 'r' }, 'Outstanding'), h('th', { class: 'r' }, 'Overdue'), h('th', null, 'Next step'), h('th', null, 'Assigned'))), tbody)));
}

/* ================================================================ today: the ranked call list */
async function pageToday(info) {
  const wid = info.workspace.id, canEdit = info.permissions['books.update'];
  let data = await api('GET', `/api/w/${wid}/books`);
  G.books = { wid, list: data.books };
  const byId = () => new Map(data.books.map(b => [b.id, b]));
  const skipKey = `skip:${wid}:${data.today}`;
  let skipped; try { skipped = new Set(JSON.parse(localStorage.getItem(skipKey) || '[]')); } catch { skipped = new Set(); }
  const saveSkips = () => { try { localStorage.setItem(skipKey, JSON.stringify([...skipped])); } catch {} };
  let queue = data.queue.filter(id => !skipped.has(id)), done = 0;
  const total = () => queue.length + done;
  const stage = h('div', { class: 'q-stage', 'aria-live': 'polite' }), next = h('ol', { class: 'q-next' }), head = h('div', { class: 'small muted' });
  const side = h('div', { class: 'stack' }, h('h2', { class: 'eyebrow' }, 'Next up'), next);
  const TIER = { 5: 'bad', 4: 'bad', 3: 'bad', 2: 'warn', 1: '' };
  const away = (card, dir) => {
    if (!card) return;
    card.classList.add('gone'); card.inert = true;
    if (calm.matches) return card.remove();
    card.animate([{ transform: card.style.transform || 'none', opacity: 1 }, { transform: `translateX(${dir * 115}%) rotate(${dir * 7}deg)`, opacity: 0 }], { duration: 280, easing: 'cubic-bezier(.2,.7,.2,1)' }).finished.then(() => card.remove(), () => card.remove());
  };
  const card = b => {
    const c = h('article', { class: 'q-card', 'data-k': b.id },
      h('div', { class: 'spread' }, h('span', { class: 'pill ' + TIER[b.tier] }, b.reason), h('span', { class: 'tiny faint' }, `${done + 1} of ${total()}`)),
      h('h2', null, h('a', { href: `#/w/${wid}/books/${b.id}` }, b.name)),
      h('div', { class: 'q-fig' },
        h('div', null, h('span', { class: 'small muted' }, 'Overdue'), h('b', { class: 'num late' }, rs(b.overdue))),
        h('div', null, h('span', { class: 'small muted' }, 'Outstanding'), h('b', { class: 'num' }, rs(b.outstanding))),
        h('div', null, h('span', { class: 'small muted' }, 'Oldest'), h('b', { class: 'num' }, b.daysLate ? `${b.daysLate} days` : '–'))),
      h('div', { class: 'small muted' }, b.contactPhone ? h('a', { href: 'tel:' + b.contactPhone.replace(/[^+\d]/g, '') }, b.contactPhone) : 'No phone number', ' · ', b.contactEmail || 'no email', ' · ', b.lastRemindedOn ? 'reminded ' + dayLabel(b.lastRemindedOn) : 'not reminded yet'),
      canEdit ? h('div', { class: 'q-acts' },
        h('button', { class: 'btn primary', onclick: () => act('call') }, h('kbd', null, '1'), 'Called'),
        h('button', { class: 'btn', onclick: () => act('promise') }, h('kbd', null, '2'), 'Promise'),
        h('button', { class: 'btn ghost', onclick: () => act('skip') }, h('kbd', null, '3'), 'Skip')) : null,
      canEdit ? h('div', { class: 'row' },
        waNumber(b.contactPhone) ? h('button', { class: 'btn sm ghost', onclick: () => act('whatsapp') }, 'WhatsApp') : null,
        b.contactEmail ? h('button', { class: 'btn sm ghost', onclick: () => act('remind') }, 'Email statement') : null,
        h('a', { class: 'btn sm ghost', href: `#/w/${wid}/books/${b.id}` }, 'Open')) : null,
      canEdit ? h('p', { class: 'tiny faint no-touch', style: 'margin:0' }, 'Keys 1, 2, 3 · or swipe right for called, left to skip') : null);
    // swipe: right = called, left = skip
    let x0 = null, dx = 0;
    c.addEventListener('pointerdown', e => { if (!canEdit || e.target.closest('button,a,input') || e.button) return; x0 = e.clientX; dx = 0; c.setPointerCapture(e.pointerId); });
    c.addEventListener('pointermove', e => { if (x0 == null) return; dx = e.clientX - x0; c.style.transform = `translateX(${dx}px) rotate(${dx / 30}deg)`; c.dataset.swipe = dx > 60 ? 'call' : dx < -60 ? 'skip' : ''; });
    const end = () => { if (x0 == null) return; x0 = null; if (Math.abs(dx) > 100) act(dx > 0 ? 'call' : 'skip'); else { c.style.transform = ''; c.dataset.swipe = ''; } };
    c.addEventListener('pointerup', end); c.addEventListener('pointercancel', end);
    return c;
  };
  const draw = () => {
    const m = byId(), b = m.get(queue[0]);
    head.textContent = queue.length ? `${queue.length} to go${done ? `, ${done} done` : ''}. Most urgent first: broken promises, promises due today, customers to stop supplying, GST deadlines, then the most overdue.` : '';
    stage.append(b ? card(b) : h('div', { class: 'q-card q-done', 'data-k': 'done' }, h('h2', null, done ? 'All done for today' : 'Nobody to chase today'), h('p', { class: 'muted', style: 'margin:0' }, done ? `You followed up ${done} customer${done === 1 ? '' : 's'}. Your streak is safe for today. New promises and late invoices show up here tomorrow.` : 'No promises due and nothing overdue that someone has not already handled today.'), h('div', { class: 'row' }, done ? h('a', { class: 'btn primary', href: `#/w/${wid}/goals` }, 'See your streak') : null, h('a', { class: 'btn', href: `#/w/${wid}` }, 'See all customers'))));
    next.replaceChildren(...queue.slice(1, 9).map(id => { const x = m.get(id); return h('li', null, h('a', { href: `#/w/${wid}/books/${id}` }, x.name), h('span', { class: 'small muted' }, x.reason), h('b', { class: 'num small' }, rs(x.overdue || x.outstanding))); }));
    side.hidden = queue.length < 2;
  };
  // Optimistic: the card leaves at once; if saving fails it comes back with the error.
  async function act(verb, x) {
    const b = byId().get(queue[0]); if (!b) return;
    if (verb === 'promise' && !x) return promiseDialog(b, (on, text) => act('promise', { on, text }));
    const dir = verb === 'skip' ? -1 : 1, gone = stage.querySelector('.q-card:not(.gone)');
    queue.shift(); away(gone, dir);
    if (verb === 'skip') { skipped.add(b.id); saveSkips(); draw(); return toast(`Skipped ${b.name} for today.`, false, { label: 'Undo', run: () => { skipped.delete(b.id); saveSkips(); queue.unshift(b.id); away(stage.querySelector('.q-card:not(.gone)'), 1); draw(); } }); }
    done++; draw();
    if (!queue.length) celebrate();
    try { await doAction(wid, verb, b, x); }
    catch (e) { done--; queue.unshift(b.id); away(stage.querySelector('.q-card:not(.gone)'), -1); draw(); toast(e.message, true); }
  }
  const keys = e => {
    if (!stage.isConnected) return removeEventListener('keydown', keys);
    if (e.metaKey || e.ctrlKey || e.altKey || document.querySelector('.dialog') || e.target.closest?.('input,textarea,select')) return;
    const v = { 1: 'call', 2: 'promise', 3: 'skip' }[e.key];
    if (v && canEdit && queue.length) { e.preventDefault(); act(v); }
  };
  addEventListener('keydown', keys);
  draw();
  return h('div', { class: 'stack' },
    h('div', { class: 'page-head' }, h('div', null, h('div', { class: 'eyebrow' }, info.workspace.name), h('h1', null, 'Today'), head)),
    h('div', { class: 'q-wrap' }, stage, side));
}
function promiseDialog(b, save) {
  const on = input('pr-date', { type: 'date', min: todayIST(), value: addDays(todayIST(), 7) }), note = input('pr-note', { maxlength: 300, placeholder: 'Cheque on Friday, said the accountant' }), err = errBox();
  dialog(`${b.name} promised to pay`, h('div', { class: 'form' }, err, field('By', on), field('Note (optional)', note)), close => {
    const ok = h('button', { class: 'btn primary' }, 'Save promise');
    ok.addEventListener('click', () => { if (!on.value || on.value < todayIST()) return showErr(err, new Error('Pick today or a later date.')); close(); save(on.value, note.value); });
    return [h('button', { class: 'btn ghost', onclick: close }, 'Cancel'), ok];
  });
}

/* ================================================================ bank statement auto-match */
// The bank file is read here in the browser. Only what a payment needs is sent: customer, amount, date and the bank
// reference; narrations and every other line stay on this computer.
const BANK = {
  on: ['date', 'txn date', 'transaction date', 'value date', 'tran date', 'posting date', 'value dt', 'txn dt', 'trans date'],
  text: ['narration', 'description', 'particulars', 'remarks', 'transaction details', 'details', 'transaction remarks', 'transaction description'],
  credit: ['credit', 'deposit', 'deposits', 'credit amount', 'deposit amt.', 'deposit amt', 'deposit amount', 'cr', 'credit amt', 'credit amt.', 'cr amount', 'amount (cr)', 'credit (inr)', 'credit(inr)', 'credit(₹)', 'credit (₹)', 'deposit(cr)', 'deposits (cr)'],
  ref: ['chq./ref.no.', 'chq/ref no', 'chq./ref. no.', 'chq / ref no.', 'ref no', 'ref no.', 'reference', 'reference no', 'reference no.', 'ref no./cheque no.', 'cheque no', 'cheque no.', 'chq no', 'chq. no.', 'utr', 'utr no', 'utr no.', 'transaction id', 'txn id', 'tran id'],
};
function parseBank(grid) {
  let hi = -1, c = {};
  for (let i = 0; i < Math.min(grid.length, 60) && hi < 0; i++) {
    const m = {};
    (grid[i] || []).forEach((cell, j) => { const k = normHead(cell); for (const [f, names] of Object.entries(BANK)) if (m[f] === undefined && names.includes(k)) m[f] = j; });
    if (m.on !== undefined && m.credit !== undefined) { hi = i; c = m; }
  }
  if (hi < 0) return { error: 'Could not find the header row. The statement needs a date column and a credit or deposit column.' };
  const out = [];
  for (let i = hi + 1; i < grid.length; i++) {
    const r = grid[i] || [], on = toDay(r[c.on]), amount = toPaise(r[c.credit]);
    if (!on || !(amount > 0)) continue;
    const text = String(c.text === undefined ? '' : r[c.text] ?? '').toLowerCase();
    const ref = String(c.ref === undefined ? '' : r[c.ref] ?? '').trim().replace(/^0+$/, '') || (text.match(/\b(\d{12}|[a-z]{4}[0-9a-z]?\d{6,16})\b/i) || [])[1] || '';
    out.push({ on, amount, text, compact: text.replace(/[^a-z0-9]/g, ''), ref: ref.toUpperCase().slice(0, 40) });
  }
  return { credits: out };
}
const NAME_STOP = new Set(['the', 'and', 'pvt', 'private', 'ltd', 'limited', 'llp', 'company', 'traders', 'trading', 'enterprises', 'enterprise', 'industries', 'india', 'sons', 'agency', 'agencies', 'corporation', 'corp', 'inc', 'store', 'stores']);
// Score = name in the narration (3, or 1 for part of it) + invoice number in it (3) + amount equals an open invoice or
// the customer's total (2). A match needs 3: the name alone, the invoice number alone, or a partial name plus the amount.
function bankMatch(c, books, invs) {
  let best = null;
  for (const b of books) {
    if (!b.outstanding || c.amount > b.outstanding) continue;
    const toks = b.name.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(t => t.length >= 3 && !NAME_STOP.has(t));
    let s = 0, inv = null; const why = [];
    if (toks.length && toks.every(t => c.text.includes(t))) { s += 3; why.push('name'); } else if (toks.some(t => t.length >= 4 && c.text.includes(t))) { s += 1; why.push('part of name'); }
    const mine = invs.filter(i => i.bookId === b.id);
    const num = mine.find(i => { const k = i.number.toLowerCase().replace(/[^a-z0-9]/g, ''); return k.length >= 3 && /\d/.test(k) && c.compact.includes(k); });
    if (num) { s += 3; why.push('invoice ' + num.number); inv = num; }
    const amt = mine.find(i => i.balance === c.amount);
    if (amt) { s += 2; why.push('amount'); inv ||= amt; } else if (b.outstanding === c.amount) { s += 2; why.push('total due'); }
    if (s > (best?.s ?? 0)) best = { b, s, why, inv: inv && c.amount <= inv.balance ? inv : null };
  }
  return best && best.s >= 3 ? best : null;
}
function bankDialog(info) {
  const wid = info.workspace.id, err = errBox(), preview = h('div', { class: 'stack' });
  const file = h('input', { id: 'bank-file', type: 'file', class: 'input', accept: '.xlsx,.xls,.csv' });
  const go_ = h('button', { class: 'btn primary', disabled: true }, 'Record payments');
  let rows = [];
  file.addEventListener('change', async () => {
    err.hidden = true; preview.replaceChildren(); go_.disabled = true; rows = [];
    const f = file.files[0]; if (!f) return;
    try {
      await loadXlsx();
      const wb = XLSX.read(await f.arrayBuffer(), READ);
      const p = parseBank(XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: '' }));
      if (p.error) return showErr(err, new Error(p.error));
      if (!p.credits.length) return showErr(err, new Error('No money received in that file.'));
      const [{ books }, { invoices, refs }] = await Promise.all([api('GET', `/api/w/${wid}/books`), api('GET', `/api/w/${wid}/open-invoices`)]);
      const owing = books.filter(b => b.outstanding).sort((a, b) => a.name.localeCompare(b.name)), seen = new Set(refs);
      rows = p.credits.map(c => {
        const m = bankMatch(c, owing, invoices), dup = c.ref && seen.has('Bank ' + c.ref);
        const pick = h('select', { class: 'input sm', 'aria-label': 'Customer for this credit' }, h('option', { value: '' }, 'Not a customer payment'), owing.map(b => h('option', { value: b.id, selected: m?.b.id === b.id }, `${b.name} · ${rs(b.outstanding)}`)));
        const box = h('input', { type: 'checkbox', checked: !!m && !dup, 'aria-label': 'Record this payment' });
        pick.addEventListener('change', () => { box.checked = !!pick.value; count(); });
        box.addEventListener('change', count);
        return { c, m, pick, box, dup, tr: h('tr', null, h('td', null, box), h('td', { class: 'small' }, dayLabel(c.on)), h('td', { class: 'num r' }, rs(c.amount)), h('td', { class: 'small num' }, c.ref || '–'), h('td', null, pick),
          h('td', { class: 'tiny faint' }, dup ? 'Already recorded' : m ? 'Matched on ' + m.why.join(', ') : 'No match')) };
      });
      const matched = rows.filter(r => r.m && !r.dup).length;
      preview.append(h('div', { class: 'okmsg' }, `${p.credits.length} credits in the file; ${matched} matched to customers.`),
        h('div', { class: 'tbl-wrap' }, h('table', null, h('thead', null, h('tr', null, ['', 'Date', 'Amount', 'Reference', 'Customer', ''].map(x => h('th', null, x)))), h('tbody', null, rows.map(r => r.tr)))));
      count();
    } catch (e) { showErr(err, e); }
  });
  const count = () => { const n = rows.filter(r => r.box.checked && r.pick.value).length; go_.disabled = !n; go_.textContent = n ? `Record ${n} payment${n === 1 ? '' : 's'}` : 'Record payments'; };
  dialog('Match bank statement', h('div', { class: 'form wide' },
    h('p', { class: 'small muted', style: 'margin:0' }, 'Download your bank statement as Excel or CSV and choose it here. Money received is matched to customers by name, invoice number and amount. Check the matches, then record them in one go. The file is read in your browser: only the amount, date, bank reference and customer are saved.'),
    err, field('Bank statement (Excel or CSV)', file), preview), close => {
    go_.addEventListener('click', busy(go_, async () => {
      const todo = rows.filter(r => r.box.checked && r.pick.value), made = [];
      let failed = 0;
      for (const r of todo) {
        const bid = r.pick.value, inv = r.m?.b.id === bid ? r.m.inv : null;
        try {
          const x = await api('POST', `/api/w/${wid}/books/${bid}/payments`, { amount: r.c.amount, paidOn: r.c.on > todayIST() ? todayIST() : r.c.on, note: r.c.ref ? 'Bank ' + r.c.ref : 'Bank statement', invoiceId: inv?.id });
          made.push(...x.payments.map(id => [bid, id])); r.box.checked = false; r.tr.lastChild.textContent = 'Recorded';
        } catch (e) { failed++; r.tr.lastChild.textContent = e.message; }
      }
      count();
      const undo = { label: 'Undo', run: async () => { try { for (const [bid, id] of made) await api('DELETE', `/api/w/${wid}/books/${bid}/payments/${id}`); toast('Those payments were removed.'); refresh(); } catch (e) { toast(e.message, true); } } };
      if (!failed) close();
      toast(`Recorded ${todo.length - failed} payment${todo.length - failed === 1 ? '' : 's'}${failed ? `; ${failed} could not be recorded (see the list)` : ''}.`, !!failed, made.length ? undo : null);
      refresh();
    }));
    return [h('button', { class: 'btn ghost', onclick: close }, 'Close'), go_];
  });
}
function emptyBoard(info) {
  if (info.permissions['invoices.import']) return [h('strong', null, 'Bring in your unpaid invoices'),
    h('span', null, 'Export Bills Receivable from Tally, or any Excel sheet with customer, invoice number, date and amount. Each customer gets a statement link and reminders.'),
    h('div', { class: 'row', style: 'justify-content:center' }, h('button', { class: 'btn primary', onclick: () => importDialog(info) }, 'Import invoices'), h('button', { class: 'btn', onclick: () => addBookDialog(info) }, 'Add a customer'))];
  return [h('strong', null, 'No customers assigned to you yet'), h('span', null, 'Ask an admin to assign you.')];
}
function bookForm(b = {}) {
  const f = { name: input('b-name', { value: b.name || '', required: true, maxlength: 120 }), email: input('b-email', { type: 'email', value: b.contactEmail || '' }), phone: input('b-phone', { value: b.contactPhone || '', inputmode: 'tel' }), limit: rupeeInput('b-limit', { value: b.creditLimit ? String(b.creditLimit / 100) : '', placeholder: 'No limit' }), notes: h('textarea', { id: 'b-notes', class: 'input', maxlength: 4000 }, b.notes || '') };
  return { f, node: h('div', { class: 'form' }, field('Name', f.name), h('div', { class: 'grid2' }, field('Accounts email', f.email, 'Statements and reminders go here.'), field('Phone', f.phone, 'With country code for WhatsApp, like +91 98…')), field('Credit limit (₹)', f.limit, 'Above this, or 60 days late, they are flagged “Hold supply”.'), field('Notes', f.notes, 'Private to your team.')),
    values: () => ({ name: f.name.value, contactEmail: f.email.value, contactPhone: f.phone.value, notes: f.notes.value, creditLimit: f.limit.value.trim() ? parseRupees(f.limit.value) : null }) };
}
function addBookDialog(info) {
  const n = nouns(), form = bookForm(), err = errBox();
  dialog(`Add ${n.one}`, h('div', { class: 'form' }, err, form.node), close => {
    const save = h('button', { class: 'btn primary' }, 'Add');
    save.addEventListener('click', busy(save, async () => {
      try { const r = await api('POST', `/api/w/${info.workspace.id}/books`, form.values()); close(); G.wsCache.delete(info.workspace.id); toast(`${form.f.name.value} added.`); go(`/w/${info.workspace.id}/books/${r.id}`); }
      catch (e) { showErr(err, e); if (e.code === 'plan_limit') err.append(' ', h('a', { href: `#/w/${info.workspace.id}/billing`, onclick: close }, 'See plans')); }
    }));
    return [h('button', { class: 'btn ghost', onclick: close }, 'Cancel'), save];
  });
}

/* ================================================================ import from Tally / Excel */
// The file is read here in the browser; only the parsed rows are sent.
const HEAD = {
  customer: ["party's name", 'party name', 'party', 'customer', 'customer name', 'client', 'client name', 'buyer', 'name', 'ledger', 'ledger name', 'debtor', 'account name'],
  number: ['ref. no.', 'ref. no', 'ref no', 'ref no.', 'reference', 'invoice', 'invoice no', 'invoice no.', 'invoice number', 'inv no', 'inv. no.', 'bill no', 'bill no.', 'bill number', 'vch no.', 'vch no', 'voucher no', 'voucher no.', 'doc no', 'document no', 'number'],
  issuedOn: ['date', 'invoice date', 'bill date', 'inv date', 'voucher date', 'vch date', 'doc date'],
  dueOn: ['due on', 'due date', 'due', 'due by', 'payment due'],
  amount: ['amount', 'invoice amount', 'bill amount', 'opening amount', 'total', 'invoice value', 'invoice total', 'value', 'gross amount', 'net amount'],
  outstanding: ['pending amount', 'pending', 'outstanding', 'outstanding amount', 'balance', 'balance due', 'amount due', 'due amount', 'pending amt', 'closing balance'],
  email: ['email', 'e-mail', 'email id', 'email address', 'customer email'],
  phone: ['phone', 'mobile', 'phone no', 'phone number', 'mobile no', 'contact no', 'contact number'],
};
const normHead = s => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').replace(/[:*]$/, '').trim();
const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const ymd = (y, m, d) => { const t = new Date(Date.UTC(y, m - 1, d)); return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d && y > 1990 && y < 2100 ? t.toISOString().slice(0, 10) : null; };
const yr = s => { const y = +s; return s.length <= 2 ? 2000 + y : y; };
// raw: CSV text stays as typed, so toDay reads 05-11-2026 as 5 November (SheetJS would guess the US 11 May).
const READ = { cellDates: true, raw: true };
function toDay(v) {
  if (v instanceof Date && !isNaN(v)) { const t = new Date(v.getTime() + 60e3); return ymd(t.getFullYear(), t.getMonth() + 1, t.getDate()); }
  if (typeof v === 'number' && v > 20000 && v < 80000) return new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 864e5).toISOString().slice(0, 10);
  const s = String(v ?? '').trim(); let m;
  if ((m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/))) return ymd(+m[1], +m[2], +m[3]);
  if ((m = s.match(/^(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{2}|\d{4})$/))) return ymd(yr(m[3]), +m[2], +m[1]);
  if ((m = s.match(/^(\d{1,2})[-/ ]([A-Za-z]{3})[A-Za-z]*[-/ ,]+(\d{2}|\d{4})$/))) return MON[m[2].toLowerCase()] ? ymd(yr(m[3]), MON[m[2].toLowerCase()], +m[1]) : null;
  return null;
}
// ₹ amounts in paise. Credit balances (Cr, minus, brackets) come back negative.
function toPaise(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v * 100) : null;
  const s = String(v ?? '').trim(); if (!s) return null;
  const neg = /cr\.?$/i.test(s) || /^-|^\(.*\)$/.test(s);
  const num = parseFloat(s.replace(/[₹,\s()]|rs\.?|inr|dr\.?$|cr\.?$/gi, '').replace(/^-/, ''));
  return Number.isFinite(num) ? Math.round(num * 100) * (neg ? -1 : 1) : null;
}
const addDays = (d, n) => new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10);
function parseSheet(grid) {
  let hi = -1, cols = {};
  for (let i = 0; i < Math.min(grid.length, 40) && hi < 0; i++) {
    const c = {};
    (grid[i] || []).forEach((cell, j) => { const k = normHead(cell); for (const [f, names] of Object.entries(HEAD)) if (c[f] === undefined && names.includes(k)) c[f] = j; });
    if (c.customer !== undefined && (c.amount !== undefined || c.outstanding !== undefined) && Object.keys(c).length >= 3) { hi = i; cols = c; }
  }
  if (hi < 0) return { error: 'Could not find the header row. The sheet needs columns for the customer, invoice number, date and amount.' };
  const rows = [], skipped = [], get = (r, f) => cols[f] === undefined ? undefined : r[cols[f]];
  let lastCustomer = '';
  for (let i = hi + 1; i < grid.length; i++) {
    const r = grid[i] || [];
    if (!r.some(c => String(c ?? '').trim())) continue;
    const customer = String(get(r, 'customer') ?? '').trim() || lastCustomer; // Tally groups bills under the party name
    if (/^(grand |sub ?)?total\b/i.test(customer) || /^(grand |sub ?)?total\b/i.test(String(r[0] ?? '').trim())) continue;
    lastCustomer = customer;
    const number = String(get(r, 'number') ?? '').trim();
    const issuedOn = toDay(get(r, 'issuedOn')) || toDay(get(r, 'dueOn'));
    const dueOn = toDay(get(r, 'dueOn')) || (issuedOn && addDays(issuedOn, 30));
    const amt = toPaise(get(r, 'amount')), out = toPaise(get(r, 'outstanding'));
    const why = !customer ? 'no customer' : !number ? 'no invoice number' : !issuedOn ? 'no date' : (amt ?? out) == null ? 'no amount' : (out ?? amt) < 0 ? 'credit balance' : null;
    if (why) { skipped.push({ line: i + 1, why }); continue; }
    const row = { customer: customer.slice(0, 120), number: number.slice(0, 60), issuedOn, dueOn, amount: Math.max(amt ?? 0, out ?? 0) };
    if (out != null) row.outstanding = out;
    if (!row.amount) { skipped.push({ line: i + 1, why: 'zero amount' }); continue; }
    const em = String(get(r, 'email') ?? '').trim(); if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) row.email = em.slice(0, 254);
    const ph = String(get(r, 'phone') ?? '').trim(); if (ph) row.phone = ph.slice(0, 30);
    rows.push(row);
  }
  return { rows, skipped, noDue: cols.dueOn === undefined, cols };
}
let xlsxLoad;
const loadXlsx = () => xlsxLoad ||= new Promise((ok, bad) => { if (window.XLSX) return ok(); document.head.append(h('script', { src: '/vendor/xlsx.full.min.js', onload: ok, onerror: () => { xlsxLoad = null; bad(new Error('Could not load the spreadsheet reader.')); } })); });
const SAMPLE = 'Customer,Email,Invoice No,Invoice Date,Due Date,Amount,Outstanding\nSharma Traders,accounts@sharmatraders.example,INV-1041,01-09-2026,01-10-2026,"1,18,000",118000\nSharma Traders,accounts@sharmatraders.example,INV-1077,20-09-2026,20-10-2026,54000,24000\nNova Retail LLP,,INV-1102,05-10-2026,04-11-2026,86500,86500\n';
function importDialog(info) {
  const wid = info.workspace.id, err = errBox(), preview = h('div', { class: 'stack' });
  let parsed = null;
  const file = h('input', { id: 'imp-file', type: 'file', class: 'input', accept: '.xlsx,.xls,.csv' });
  const close_ = h('input', { type: 'checkbox', id: 'imp-close' });
  const go_ = h('button', { class: 'btn primary', disabled: true }, 'Import');
  file.addEventListener('change', async () => {
    err.hidden = true; preview.replaceChildren(); go_.disabled = true; parsed = null;
    const f = file.files[0]; if (!f) return;
    try {
      await loadXlsx();
      const wb = XLSX.read(await f.arrayBuffer(), READ);
      const grid = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: '' });
      const p = parseSheet(grid);
      if (p.error) return showErr(err, new Error(p.error));
      if (!p.rows.length) return showErr(err, new Error(`No invoices found.${p.skipped.length ? ` ${p.skipped.length} rows were skipped (${p.skipped[0].why}).` : ''}`));
      if (p.rows.length > 5000) return showErr(err, new Error('That file has more than 5,000 invoices. Split it into smaller files.'));
      parsed = p;
      const customers = new Set(p.rows.map(r => r.customer.toLowerCase())), have = new Set((G.books?.wid === wid ? G.books.list : []).map(b => b.name.toLowerCase()));
      const fresh = [...customers].filter(c => !have.has(c)).length;
      const due = p.rows.reduce((s, r) => s + (r.outstanding ?? r.amount), 0);
      preview.append(
        h('div', { class: 'okmsg' }, `${p.rows.length} invoices for ${customers.size} customers (${fresh} new), ${rs(due)} outstanding.`),
        p.noDue ? h('p', { class: 'small muted', style: 'margin:0' }, 'There is no due-date column, so each invoice is due 30 days after its date.') : null,
        p.skipped.length ? h('p', { class: 'small muted', style: 'margin:0' }, `Skipped ${p.skipped.length} rows: ` + p.skipped.slice(0, 4).map(s => `line ${s.line} (${s.why})`).join(', ') + (p.skipped.length > 4 ? '…' : '')) : null,
        h('div', { class: 'tbl-wrap' }, h('table', null, h('thead', null, h('tr', null, ['Customer', 'Invoice', 'Date', 'Due', 'Outstanding'].map(x => h('th', null, x)))),
          h('tbody', null, p.rows.slice(0, 6).map(r => h('tr', null, h('td', null, r.customer), h('td', null, r.number), h('td', { class: 'small' }, dayLabel(r.issuedOn)), h('td', { class: 'small' }, dayLabel(r.dueOn)), h('td', { class: 'num r' }, rs(r.outstanding ?? r.amount))))))));
      go_.disabled = false;
    } catch (e) { showErr(err, e); }
  });
  dialog('Import invoices', h('div', { class: 'form' },
    h('p', { class: 'small muted', style: 'margin:0' }, 'In Tally: Display More Reports → Statements of Accounts → Outstandings → Receivables, then Export as Excel. Or use any sheet with customer, invoice number, date and amount columns (due date, outstanding and email are optional). Importing again updates what changed.'),
    err, field('Excel or CSV file', file), preview,
    h('label', { class: 'row small', for: 'imp-close' }, close_, 'This file is my full list of unpaid invoices: mark anything not in it as paid'),
    h('a', { href: '#', class: 'small', onclick: e => { e.preventDefault(); download('statement-desk-sample.csv', SAMPLE, 'text/csv'); } }, 'Download a sample file')), close => {
    go_.addEventListener('click', busy(go_, async () => {
      err.hidden = true;
      try {
        const r = await api('POST', `/api/w/${wid}/import`, { rows: parsed.rows, closeMissing: close_.checked });
        close(); G.wsCache.delete(wid);
        toast(`Imported: ${r.added} new invoices, ${r.updated} updated${r.customers ? `, ${r.customers} new customers` : ''}${r.closed ? `, ${r.closed} marked paid` : ''}.`); route();
      } catch (e) { showErr(err, e); if (e.code === 'plan_limit') err.append(' ', h('a', { href: `#/w/${wid}/billing`, onclick: close }, 'See plans')); }
    }));
    return [h('button', { class: 'btn ghost', onclick: close }, 'Cancel'), go_];
  });
}

/* ================================================================ customer */
const rupeeInput = (id, attrs = {}) => input(id, { inputmode: 'decimal', placeholder: '0.00', autocomplete: 'off', ...attrs });
const parseRupees = s => { const p = toPaise(s); if (!p || p <= 0) throw new Error('Enter an amount above zero.'); return p; };
const todayIST = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
async function pageBook(info, bid) {
  const wid = info.workspace.id, n = nouns(), base = `/api/w/${wid}/books/${bid}`;
  const d = await api('GET', base), { book, canEdit } = d;
  const open = d.invoices.filter(i => i.balance > 0), total = open.reduce((s, i) => s + i.balance, 0), overdue = open.filter(i => i.daysLate > 0).reduce((s, i) => s + i.balance, 0);
  const act = (label, fn, cls = 'btn') => { const b = h('button', { class: cls }, label); b.addEventListener('click', busy(b, async () => { try { await fn(); } catch (e) { toast(e.message, true); } })); return b; };
  const udyam = !!info.workspace.udyam, interest = d.invoices.reduce((s, i) => s + (i.interest || 0), 0);

  // invoices
  const invRows = d.invoices.map(i => h('tr', { class: i.balance ? '' : 'paid' },
    h('td', { class: 'num' }, i.number), h('td', { class: 'small' }, dayLabel(i.issuedOn)), h('td', { class: 'small' }, dayLabel(i.dueOn)),
    h('td', { class: 'num r' }, rs(i.amount)), h('td', { class: 'num r' }, i.balance ? rs(i.balance) : '–'),
    udyam ? h('td', { class: 'num r small' }, i.interest ? rs(i.interest) : '–') : null,
    h('td', null, h('div', { class: 'chips' }, !i.balance ? h('span', { class: 'pill good' }, 'Paid') : i.daysLate > 0 ? h('span', { class: 'pill bad' }, lateText(i.daysLate)) : h('span', { class: 'tiny faint' }, lateText(i.daysLate)),
      i.gstBy ? h('span', { class: 'pill warn', title: 'If unpaid 180 days after the invoice date, the customer must reverse the GST input credit (Rule 37)' }, 'GST credit at risk ' + dayLabel(i.gstBy)) : null)),
    h('td', { class: 'r' }, canEdit ? h('button', { class: 'btn sm ghost', 'aria-label': 'Delete invoice ' + i.number, title: 'Delete invoice', onclick: () => dialog(`Delete invoice ${i.number}?`, h('p', null, 'Its payments are removed too. If it came from an import, importing again brings it back.'), close => {
      const b = act('Delete', async () => { await api('DELETE', `${base}/invoices/${i.id}`); close(); toast('Invoice deleted.'); route(); }, 'btn danger');
      return [h('button', { class: 'btn ghost', onclick: close }, 'Cancel'), b];
    }) }, '×') : null)));
  const invoices = h('section', { class: 'panel stack' },
    h('div', { class: 'spread' }, h('h2', null, 'Invoices'), canEdit ? h('button', { class: 'btn sm', onclick: () => addInvoiceDialog(base) }, 'Add invoice') : null),
    d.invoices.length ? h('div', { class: 'tbl-wrap' }, h('table', null, h('thead', null, h('tr', null, h('th', null, 'Invoice'), h('th', null, 'Date'), h('th', null, 'Due'), h('th', { class: 'r' }, 'Amount'), h('th', { class: 'r' }, 'Balance'), udyam ? h('th', { class: 'r', title: 'MSMED Act section 16: three times the RBI bank rate, compounded monthly, from day 46' }, 'Interest') : null, h('th', null, 'Status'), h('th', null, ''))), h('tbody', null, invRows)))
      : h('p', { class: 'muted small', style: 'margin:0' }, 'No invoices yet. Add one, or import them from Tally or Excel.'));

  // follow-ups
  let kind = 'note';
  const text = h('textarea', { id: 'fu-text', class: 'input', rows: 2, maxlength: 2000, placeholder: 'Spoke to their accountant; cheque goes out Friday.' });
  const when = input('fu-date', { type: 'date', min: d.today, value: addDays(d.today, 7) });
  const whenField = field('Promised to pay by', when); whenField.hidden = true;
  const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Kind of follow-up' }, [['note', 'Note'], ['call', 'Call'], ['promise', 'Promise to pay']].map(([v, l]) => h('button', { type: 'button', 'aria-pressed': String(v === kind), 'data-v': v }, l)));
  seg.addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; kind = b.dataset.v; [...seg.children].forEach(x => x.setAttribute('aria-pressed', String(x === b))); whenField.hidden = kind !== 'promise'; });
  const addFu = act('Add to log', async () => { await api('POST', `${base}/activities`, { kind, text: text.value, ...(kind === 'promise' ? { promiseOn: when.value } : {}) }); toast(kind === 'promise' ? 'Promise saved. Reminders wait until that date.' : 'Added.'); route(); }, 'btn primary sm');
  const KIND = { note: 'Note', call: 'Call', promise: 'Promise', reminder: 'Email', payment: 'Payment', whatsapp: 'WhatsApp', customer: 'Customer' };
  const followups = h('section', { class: 'panel stack' }, h('h2', null, 'Follow-ups'),
    book.promiseOn ? h('div', { class: 'row' }, h('span', { class: book.promiseOn >= d.today ? 'pill good' : 'pill bad' }, (book.promiseOn >= d.today ? 'Promised by ' : 'Promise missed: ') + dayLabel(book.promiseOn)), book.promiseNote ? h('span', { class: 'small muted' }, book.promiseNote) : null,
      canEdit ? act('Clear', async () => { await api('DELETE', `${base}/promise`); route(); }, 'btn sm ghost') : null) : null,
    canEdit ? h('div', { class: 'form' }, seg, field('What happened', text), whenField, h('div', null, addFu)) : null,
    d.activities.length ? h('ul', { class: 'log' }, d.activities.map(a => h('li', null, h('span', { class: 'pill' + (a.kind === 'payment' ? ' good' : a.kind === 'promise' ? ' warn' : a.kind === 'customer' ? ' bad' : '') }, KIND[a.kind] || a.kind),
      h('div', null, h('div', null, a.text), h('div', { class: 'tiny faint' }, `${a.by || 'Someone'} · ${fmtDate(a.at)}`))))) : h('p', { class: 'small muted', style: 'margin:0' }, 'Nothing logged yet.'));

  // payments
  const payments = d.payments.length ? h('section', { class: 'panel stack' }, h('h2', null, 'Payments'), h('div', { class: 'tbl-wrap' }, h('table', null,
    h('thead', null, h('tr', null, h('th', null, 'Date'), h('th', null, 'Invoice'), h('th', { class: 'r' }, 'Amount'), h('th', null, 'Note'), h('th', null, ''))),
    h('tbody', null, d.payments.map(p => h('tr', null, h('td', { class: 'small' }, dayLabel(p.paidOn)), h('td', { class: 'num' }, p.invoice), h('td', { class: 'num r' }, rs(p.amount)), h('td', { class: 'small muted' }, p.note, p.by ? h('span', { class: 'tiny faint' }, ` · ${p.by}`) : null),
      h('td', { class: 'r' }, canEdit ? act('Undo', async () => { await api('DELETE', `${base}/payments/${p.id}`); toast('Payment removed.'); route(); }, 'btn sm ghost') : null))))))) : null;

  // statement link
  const linkBox = input('st-link', { value: d.statementUrl, readonly: true });
  const statement = h('section', { class: 'panel stack' }, h('h2', null, 'Statement link'),
    h('p', { class: 'small muted', style: 'margin:0' }, 'The customer opens this without signing in: their unpaid invoices, the total, and a UPI button if you added your UPI ID in Settings. Every reminder email includes it.'),
    h('div', { class: 'row' }, linkBox,
      h('button', { class: 'btn sm', onclick: () => navigator.clipboard.writeText(linkBox.value).then(() => toast('Link copied.'), () => toast('Could not copy.', true)) }, 'Copy'),
      h('a', { class: 'btn sm ghost', href: d.statementUrl, target: '_blank', rel: 'noopener' }, 'Open'),
      canEdit ? act('New link', async () => { const r = await api('POST', `${base}/link`, {}); linkBox.value = r.statementUrl; toast('New link made. The old one no longer works.'); }, 'btn sm ghost') : null));

  // details, reminders, assignment
  const form = bookForm(book), err = errBox();
  Object.values(form.f).forEach(el => { el.disabled = !canEdit; });
  const paused = h('input', { type: 'checkbox', id: 'b-paused', checked: book.remindersPaused, disabled: !canEdit });
  const saveBtn = h('button', { class: 'btn primary', hidden: !canEdit }, 'Save details');
  saveBtn.addEventListener('click', busy(saveBtn, async () => { err.hidden = true; try { await api('PATCH', base, { ...form.values(), remindersPaused: paused.checked }); toast('Saved.'); route(); } catch (e) { showErr(err, e); } }));
  let assignPanel = null;
  const members = info.permissions['books.assign'] ? (await api('GET', `/api/w/${wid}/members`)).members : [];
  if (members.length > 1) {
    const chosen = new Set(book.assignees.map(a => a.id));
    const boxes = members.map(m => h('label', { class: 'row small' }, h('input', { type: 'checkbox', checked: chosen.has(m.id), onchange: e => { e.target.checked ? chosen.add(m.id) : chosen.delete(m.id); } }), `${m.name} · ${ROLE_LABEL[m.role]}`));
    const ab = act('Save assignment', async () => { await api('PUT', `${base}/assignees`, { userIds: [...chosen] }); toast('Assignment saved.'); }, 'btn sm');
    assignPanel = h('section', { class: 'panel stack' }, h('div', null, h('h2', null, 'Who follows up'), h('p', { class: 'small muted' }, `Staff and viewers only see ${n.many} assigned to them. Owners and admins see everything.`)), h('div', { class: 'stack', style: 'gap:6px' }, boxes), h('div', null, ab));
  }
  const archive = info.permissions['books.archive'] ? h('button', { class: 'btn danger sm', onclick: () => dialog(`Archive ${book.name}?`, h('p', null, `They disappear from the list, get no more reminders, and free a ${n.one} slot on your plan.`), close => {
    const b = act('Archive', async () => { await api('POST', `${base}/archive`, {}); close(); G.wsCache.delete(wid); toast('Archived.'); go('/w/' + wid); }, 'btn danger');
    return [h('button', { class: 'btn ghost', onclick: close }, 'Cancel'), b];
  }) }, 'Archive') : null;

  const remind = canEdit && total && book.contactEmail ? act('Email statement now', async () => { await api('POST', `${base}/remind`, {}); toast(`Statement sent to ${book.contactEmail}.`); route(); }) : null;
  const wa = canEdit && total && waNumber(book.contactPhone) ? act('WhatsApp', async () => { await whatsapp(wid, bid); route(); }) : null;
  const casePack = total && udyam ? h('a', { class: 'btn ghost', href: `#/w/${wid}/books/${bid}/case`, title: 'A dated record for the MSME Samadhaan portal' }, 'Case pack') : null;
  const pay = canEdit && total ? h('button', { class: 'btn primary', onclick: () => paymentDialog(base, open, total) }, 'Record payment') : null;
  const oldest = open.reduce((m, i) => Math.max(m, i.daysLate), 0);
  return h('div', { class: 'stack' },
    h('div', { class: 'page-head' }, h('div', null, h('a', { href: '#/w/' + wid, class: 'small' }, '← All ' + n.many), h('h1', null, book.name), book.contactEmail ? h('div', { class: 'small muted' }, book.contactEmail) : null), h('div', { class: 'row' }, casePack, wa, remind, pay)),
    canEdit && total && !book.contactEmail ? h('div', { class: 'note' }, 'Add their accounts email below so statements and reminders can be sent.') : null,
    book.stop ? h('div', { class: 'banner bad' }, h('span', { class: 'pill bad' }, 'Hold supply'), book.stop === 'limit' ? `They owe ${rs(total)}, over their ${rs(book.creditLimit)} credit limit. Collect before the next dispatch.` : `An invoice is ${book.daysLate} days late. Collect before the next dispatch.`) : null,
    h('div', { class: 'statbar static' },
      h('div', null, h('span', { class: 'small muted' }, 'Outstanding'), h('span', { class: 'v' }, rs(total)), h('span', { class: 'tiny faint' }, `${open.length} open invoice${open.length === 1 ? '' : 's'}`)),
      h('div', null, h('span', { class: 'small muted' }, 'Overdue'), h('span', { class: 'v' + (overdue ? ' late' : '') }, rs(overdue)), h('span', { class: 'tiny faint' }, oldest ? `oldest ${oldest} days` : 'nothing late')),
      h('div', null, h('span', { class: 'small muted' }, 'Last reminder'), h('span', { class: 'v sm' }, book.lastRemindedOn ? dayLabel(book.lastRemindedOn) : '–'), h('span', { class: 'tiny faint' }, book.remindersPaused ? 'paused for this customer' : info.workspace.remindersOn ? 'automatic reminders on' : 'automatic reminders off')),
      h('div', null, h('span', { class: 'small muted' }, 'Promise'), h('span', { class: 'v sm' }, book.promiseOn ? dayLabel(book.promiseOn) : '–'), h('span', { class: 'tiny faint' }, book.promiseOn ? (book.promiseOn >= d.today ? 'reminders wait until then' : 'missed') : 'none')),
      udyam && interest ? h('div', null, h('span', { class: 'small muted' }, 'MSME interest'), h('span', { class: 'v sm' }, rs(interest)), h('span', { class: 'tiny faint' }, 'owed by law on late invoices')) : null),
    invoices,
    h('div', { class: 'grid2' }, h('div', { class: 'stack' }, followups, payments), h('div', { class: 'stack' }, statement,
      h('section', { class: 'panel stack' }, h('h2', null, 'Details'), err, form.node, h('label', { class: 'row small', for: 'b-paused' }, paused, 'Pause automatic reminders for this customer'), h('div', { class: 'row' }, saveBtn, archive)),
      assignPanel)));
}
function addInvoiceDialog(base) {
  const num = input('in-num', { maxlength: 60, required: true }), on = input('in-date', { type: 'date', value: todayIST() }), due = input('in-due', { type: 'date', value: addDays(todayIST(), 30) }), amt = rupeeInput('in-amt'), err = errBox();
  dialog('Add invoice', h('div', { class: 'form' }, err, h('div', { class: 'grid2' }, field('Invoice number', num), field('Amount (₹)', amt)), h('div', { class: 'grid2' }, field('Invoice date', on), field('Due date', due))), close => {
    const b = h('button', { class: 'btn primary' }, 'Add');
    b.addEventListener('click', busy(b, async () => { try { await api('POST', `${base}/invoices`, { number: num.value, issuedOn: on.value, dueOn: due.value, amount: parseRupees(amt.value) }); close(); toast('Invoice added.'); route(); } catch (e) { showErr(err, e); } }));
    return [h('button', { class: 'btn ghost', onclick: close }, 'Cancel'), b];
  });
}
function paymentDialog(base, open, total) {
  const amt = rupeeInput('pay-amt', { value: (total / 100).toFixed(2) }), on = input('pay-date', { type: 'date', value: todayIST(), max: todayIST() }), note = input('pay-note', { maxlength: 200, placeholder: 'UTR, cheque number…' }), err = errBox();
  const inv = h('select', { id: 'pay-inv', class: 'input' }, h('option', { value: '' }, 'Oldest invoices first'), open.map(i => h('option', { value: i.id }, `${i.number} · ${rs(i.balance)} due`)));
  inv.addEventListener('change', () => { const i = open.find(x => x.id === inv.value); amt.value = ((i ? i.balance : total) / 100).toFixed(2); });
  dialog('Record payment', h('div', { class: 'form' }, err, h('div', { class: 'grid2' }, field('Amount (₹)', amt), field('Received on', on)), field('Apply to', inv), field('Reference', note)), close => {
    const b = h('button', { class: 'btn primary' }, 'Record');
    b.addEventListener('click', busy(b, async () => {
      try {
        const r = await api('POST', `${base}/payments`, { amount: parseRupees(amt.value), paidOn: on.value, note: note.value || undefined, invoiceId: inv.value || undefined }); close();
        toast('Payment recorded.', false, { label: 'Undo', run: async () => { try { for (const id of r.payments) await api('DELETE', `${base}/payments/${id}`); toast('Payment removed.'); route(); } catch (e) { toast(e.message, true); } } }); route();
      } catch (e) { showErr(err, e); }
    }));
    return [h('button', { class: 'btn ghost', onclick: close }, 'Cancel'), b];
  });
}

/* ================================================================ public statement (customer view) */
async function pageStatement(token) {
  let s;
  try { s = await api('GET', '/api/public/statement/' + encodeURIComponent(token || '')); }
  catch (e) { return authFrame(h('h1', null, 'Link not valid'), h('p', { class: 'muted' }, e.message)); }
  document.title = `Statement from ${s.company}`;
  root.replaceChildren(h('div', { class: 'stmt' }, h('div', { class: 'stmt-in' },
    h('div', { class: 'spread' }, h('span', { class: 'eyebrow' }, 'Statement of account'), h('button', { class: 'btn sm ghost no-print', onclick: () => print() }, 'Print or save PDF')),
    h('h1', null, s.company), h('p', { class: 'muted', style: 'margin:0' }, `For ${s.customer} · as on ${dayLabel(s.today)}`),
    s.lines.length ? h('div', { class: 'tbl-wrap' }, h('table', null, h('thead', null, h('tr', null, h('th', null, 'Invoice'), h('th', null, 'Date'), h('th', null, 'Due'), h('th', { class: 'r' }, 'Balance'), s.interest ? h('th', { class: 'r' }, 'Interest') : null, h('th', null, ''))),
      h('tbody', null, s.lines.map(l => h('tr', null, h('td', { class: 'num' }, l.number), h('td', { class: 'small' }, dayLabel(l.issuedOn)), h('td', { class: 'small' }, dayLabel(l.dueOn)), h('td', { class: 'num r' }, rs(l.balance)), s.interest ? h('td', { class: 'num r small' }, l.interest ? rs(l.interest) : '–') : null,
        h('td', null, h('div', { class: 'chips' }, l.daysLate > 0 ? h('span', { class: 'pill bad' }, lateText(l.daysLate)) : h('span', { class: 'tiny faint' }, lateText(l.daysLate)), l.gstBy ? h('span', { class: 'pill warn' }, 'Pay by ' + dayLabel(l.gstBy) + ' to keep your GST credit') : null))))),
      h('tfoot', null, h('tr', null, h('td', null, h('b', null, 'Total outstanding')), h('td', null), h('td', null), h('td', { class: 'num r' }, h('b', null, rs(s.total))), s.interest ? h('td', { class: 'num r small' }, rs(s.interest)) : null, h('td', null)))))
      : h('div', { class: 'okmsg' }, 'Nothing is outstanding. Thank you!'),
    s.upi ? h('div', { class: 'panel stmt-pay' }, s.qr ? h('img', { class: 'qr', alt: 'UPI QR code', width: 160, height: 160, src: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(s.qr) }) : null,
      h('div', { class: 'stack', style: 'gap:8px' }, h('strong', null, `Pay ${rs(s.total)} by UPI`), h('span', { class: 'small muted' }, 'Scan with any UPI app, or tap the button on your phone. Then reply to the email with the reference number.'),
        h('div', null, h('a', { class: 'btn primary', href: s.upi }, 'Pay with UPI app')))) : null,
    s.lines.length ? replyPanel(token, s) : null,
    s.lines.some(l => l.gstBy) ? h('p', { class: 'small muted' }, 'GST: if an invoice is not paid within 180 days of its date, the input tax credit taken on it must be reversed with interest (CGST Rule 37). It can be claimed again once paid.') : null,
    s.udyam ? h('p', { class: 'small muted' }, `${s.company} is a registered micro or small enterprise (Udyam ${s.udyam}). Under the MSMED Act, 2006, payment is due within 45 days of acceptance; after that, interest at three times the RBI bank rate (${s.msmeRate}% a year), compounded monthly, is payable by law (section 16). Buyers can deduct the expense for income tax only once it is paid (section 43B(h)).`) : null,
    h('p', { class: 'small muted' }, 'Questions about this statement? ', s.contact ? ['Write to ', h('a', { href: 'mailto:' + s.contact }, s.contact), '.'] : 'Reply to the email it came with.'),
    h('p', { class: 'tiny faint no-print' }, 'Sent with ', h('a', { href: '/' }, G.appName), ', receivables follow-up for Indian businesses.'))));
}

// The customer answers on the statement: a date they will pay, a payment already made, or a question about an invoice.
function replyPanel(token, s) {
  const err = errBox(), body = h('div', { class: 'form' });
  let kind = 'promise';
  const tabs = h('div', { class: 'seg', role: 'group', 'aria-label': 'Reply' }, [['promise', 'I will pay on'], ['paid', 'I have paid'], ['dispute', 'Question an invoice']].map(([v, l]) => h('button', { type: 'button', 'aria-pressed': String(v === kind), 'data-v': v }, l)));
  const f = {
    on: input('rp-on', { type: 'date', min: s.today, max: addDays(s.today, 90), value: addDays(s.today, 7) }), note: input('rp-note', { maxlength: 300, placeholder: 'Optional' }),
    amt: rupeeInput('rp-amt', { value: (s.total / 100).toFixed(2) }), paidOn: input('rp-paid', { type: 'date', max: s.today, value: s.today }), utr: input('rp-utr', { maxlength: 30, placeholder: 'UTR or reference number', autocomplete: 'off' }),
    inv: h('select', { id: 'rp-inv', class: 'input' }, s.lines.map(l => h('option', { value: l.number }, `${l.number} · ${rs(l.balance)}`))), why: h('textarea', { id: 'rp-why', class: 'input', rows: 2, maxlength: 500, placeholder: 'Goods returned, rate differs from the order, already paid…' }),
  };
  const draw = () => body.replaceChildren(...(kind === 'promise' ? [field('Date', f.on), field('Note', f.note)] : kind === 'paid' ? [h('div', { class: 'grid2' }, field('Amount (₹)', f.amt), field('Paid on', f.paidOn)), field('Bank reference', f.utr, 'The UTR from your bank or UPI app.')] : [field('Invoice', f.inv), field('What is wrong?', f.why)]));
  tabs.addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; kind = b.dataset.v; [...tabs.children].forEach(x => x.setAttribute('aria-pressed', String(x === b))); err.hidden = true; draw(); });
  const send = h('button', { class: 'btn primary' }, 'Send');
  const panel = h('section', { class: 'panel stack no-print' }, h('h2', null, `Reply to ${s.company}`), tabs, err, body, h('div', null, send));
  send.addEventListener('click', busy(send, async () => {
    err.hidden = true;
    try {
      const x = kind === 'promise' ? { kind, on: f.on.value, note: f.note.value } : kind === 'paid' ? { kind, amount: parseRupees(f.amt.value), on: f.paidOn.value, utr: f.utr.value.replace(/\s/g, '') } : { kind, invoice: f.inv.value, note: f.why.value };
      await api('POST', `/api/public/statement/${encodeURIComponent(token)}/reply`, x);
      panel.replaceChildren(h('div', { class: 'okmsg' }, kind === 'promise' ? `Thank you. ${s.company} will expect payment by ${dayLabel(f.on.value)}.` : kind === 'paid' ? `Thank you. ${s.company} will check the payment and update this statement.` : `Sent. ${s.company} will look into invoice ${f.inv.value}.`));
    } catch (e) { showErr(err, e); }
  }));
  draw();
  return panel;
}

/* ================================================================ forecast and payment habits */
async function pageInsights(info) {
  const wid = info.workspace.id, d = await api('GET', `/api/w/${wid}/insights`);
  const cols = [...d.weeks.map((v, i) => [['This week', 'Next week', 'In 2 weeks', 'In 3 weeks'][i], v, addDays(d.today, i * 7)]), ['Later', d.later]];
  const max = Math.max(1, ...cols.map(c => c[1])), sum = d.weeks.reduce((a, b) => a + b, 0);
  return h('div', { class: 'stack' },
    h('div', { class: 'page-head' }, h('div', null, h('div', { class: 'eyebrow' }, info.workspace.name), h('h1', null, 'Forecast'), h('div', { class: 'small muted' }, d.scope === 'all' ? 'All customers' : 'Customers assigned to you'))),
    h('section', { class: 'panel stack' },
      h('div', { class: 'spread' }, h('h2', null, 'Expected in the next 4 weeks'), h('b', { class: 'num' }, roll(wid + 'fc', sum, rs))),
      h('div', { class: 'fc', role: 'img', 'aria-label': cols.map(c => `${c[0]}: ${rs(c[1])}`).join(', ') }, cols.map(([l, v, from]) => h('div', { class: 'fc-col' + (from ? '' : ' later') },
        h('b', { class: 'num small' }, v ? rs(v) : '–'), h('span', { class: 'fc-bar', style: `height:${Math.max(2, Math.round(v / max * 100))}%` }), h('span', { class: 'tiny muted' }, l), from ? h('span', { class: 'tiny faint' }, 'from ' + dayLabel(from).slice(0, 6)) : null))),
      h('p', { class: 'tiny faint', style: 'margin:0' }, 'An estimate: each unpaid invoice is placed on its promise date, or on its due date pushed back by how late that customer usually pays.')),
    h('section', { class: 'panel stack' }, h('h2', null, 'Payment habits'), h('p', { class: 'small muted', style: 'margin:0' }, 'Last 12 months. Days late is weighted by amount; a promise is kept when a payment arrives by the promised date.'),
      d.habits.length ? h('div', { class: 'tbl-wrap' }, h('table', null, h('thead', null, h('tr', null, h('th', null, 'Customer'), h('th', { class: 'r' }, 'Outstanding'), h('th', { class: 'r' }, 'Usually pays'), h('th', { class: 'r' }, 'Payments'), h('th', { class: 'r' }, 'Promises kept'))),
        h('tbody', null, d.habits.map(x => h('tr', null, h('td', null, h('a', { href: `#/w/${wid}/books/${x.id}` }, x.name)), h('td', { class: 'num r' }, x.outstanding ? rs(x.outstanding) : '–'),
          h('td', { class: 'num r' }, x.avgLate == null ? '–' : x.avgLate ? h('span', { class: x.avgLate > 30 ? 'late' : '' }, `${x.avgLate} days late`) : 'on time'), h('td', { class: 'num r' }, x.payments || '–'),
          h('td', { class: 'num r' }, x.promises ? h('span', { class: x.kept / x.promises < 0.5 ? 'late' : '' }, `${x.kept} of ${x.promises}`) : '–'))))))
        : h('p', { class: 'small muted', style: 'margin:0' }, 'Nothing yet. Habits build up as payments are recorded.')));
}

/* ================================================================ celebrate: a short confetti burst (off under reduced motion) */
function celebrate() {
  if (calm.matches) return;
  const box = h('div', { class: 'confetti', 'aria-hidden': 'true' }), cols = ['#8b7bff', '#5b3df5', '#f5b14a', '#3291ff', '#ff6b60', '#eef1f0'];
  document.body.append(box);
  for (let i = 0; i < 70; i++) {
    const s = h('i', { style: `left:${50 + (Math.random() - .5) * 30}%; background:${cols[i % cols.length]}` }), a = Math.random() * Math.PI - Math.PI, v = 260 + Math.random() * 380;
    box.append(s);
    s.animate([{ transform: 'translate(0,0) rotate(0)', opacity: 1 }, { transform: `translate(${Math.cos(a) * v}px, ${Math.sin(a) * v + 520}px) rotate(${Math.random() * 900}deg)`, opacity: 0 }],
      { duration: 1400 + Math.random() * 900, easing: 'cubic-bezier(.15,.6,.4,1)', fill: 'forwards' });
  }
  setTimeout(() => box.remove(), 2600);
}
const NS = 'http://www.w3.org/2000/svg';
const svgEl = (tag, attrs) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
// Progress ring: share 0..1, drawn in from empty.
function ring(share, label, sub) {
  const r = 52, c = 2 * Math.PI * r, s = svgEl('svg', { viewBox: '0 0 120 120', class: 'ring', role: 'img', 'aria-label': label });
  const arc = svgEl('circle', { cx: 60, cy: 60, r, class: 'ring-fg', 'stroke-dasharray': c, 'stroke-dashoffset': c });
  s.append(svgEl('circle', { cx: 60, cy: 60, r, class: 'ring-bg' }), arc);
  requestAnimationFrame(() => requestAnimationFrame(() => arc.setAttribute('stroke-dashoffset', c * (1 - Math.min(1, share)))));
  return h('div', { class: 'ring-wrap' }, s, h('div', { class: 'ring-in' }, h('b', { class: 'num' }, Math.round(share * 100) + '%'), h('span', { class: 'tiny muted' }, sub)));
}

/* ================================================================ goals: monthly target, streak, badges, team board */
const BADGES = [
  ['first', 'zap', 'First rupee', 'Record a payment this month', (p) => p.collected > 0],
  ['roll', 'flame', 'On a roll', 'Follow up 3 days in a row', (p) => p.streak >= 3],
  ['week', 'flame', 'Week warrior', 'A 7-day streak (Sundays off)', (p) => p.best >= 7],
  ['goal', 'trophy', 'Goal getter', 'Hit the monthly goal', (p) => p.goal && p.collected >= p.goal],
  ['bank', 'billing', 'Bank wizard', 'Match a bank statement', (p) => p.stats.bankMatched],
  ['zero', 'inbox', 'Inbox zero', 'No customer replies waiting', (p) => p.stats.customers > 0 && !p.stats.inbox],
  ['clean', 'risk', 'Clean book', 'Nobody over 90 days late', (p) => p.stats.customers > 0 && !p.stats.older90],
  ['queue', 'today', 'Queue cleared', 'Nobody left to call today', (p) => p.stats.outstanding > 0 && !p.stats.queue],
];
function goalDialog(info, now) {
  const amt = input('goal-amt', { inputmode: 'decimal', placeholder: '5,00,000', value: now ? String(now / 100) : '' }), err = errBox();
  dialog('Monthly collection goal', h('div', { class: 'form' }, err, field('Collect this much each month (₹)', amt, 'Everyone in the workspace sees progress toward it. Leave empty to remove it.')), close => {
    const ok = h('button', { class: 'btn primary' }, 'Save goal');
    ok.addEventListener('click', busy(ok, async () => {
      const m = amt.value.trim().replace(/[₹,\s]/g, '').match(/^(\d+(?:\.\d+)?)(k|l|lac|lakh|lakhs|cr|crore)?$/i);
      const v = m ? Math.round(parseFloat(m[1]) * (UNIT[(m[2] || '').toLowerCase()] || 1) * 100) : null;
      if (amt.value.trim() && !(v > 0)) return showErr(err, new Error('Enter an amount like 5,00,000 or 5L.'));
      try { await api('PATCH', `/api/w/${info.workspace.id}`, { collectionGoal: v }); close(); toast(v ? `Goal set: ${rs(v)} a month.` : 'Goal removed.'); route(); } catch (e) { showErr(err, e); }
    }));
    return [h('button', { class: 'btn ghost', onclick: close }, 'Cancel'), ok];
  });
}
async function pageGoals(info) {
  const wid = info.workspace.id, p = await api('GET', `/api/w/${wid}/pulse`), canSet = info.permissions['workspace.update'];
  const [y, m, dd] = p.today.split('-').map(Number), daysIn = new Date(Date.UTC(y, m, 0)).getUTCDate(), left = daysIn - dd + 1;
  const toGo = p.goal ? Math.max(0, p.goal - p.collected) : 0, share = p.goal ? p.collected / p.goal : 0;
  const delta = p.lastMonth ? Math.round((p.collected / p.lastMonth - 1) * 100) : null;
  const max = Math.max(1, ...Object.values(p.daily)), pace = p.goal ? p.goal / daysIn : 0;
  const bars = h('div', { class: 'gl-bars', role: 'img', 'aria-label': 'Collections per day this month' }, Array.from({ length: daysIn }, (_, i) => {
    const d = `${p.today.slice(0, 8)}${String(i + 1).padStart(2, '0')}`, v = p.daily[d] || 0;
    return h('span', { class: (d === p.today ? 'on ' : '') + (d > p.today ? 'fut' : ''), style: `--h:${Math.max(v ? 6 : 2, Math.round(v / Math.max(max, pace) * 100))}%; --i:${i}`, title: `${dayLabel(d)}: ${v ? rs(v) : 'nothing'}` });
  }), pace ? h('i', { class: 'gl-pace', style: `bottom:${Math.round(pace / Math.max(max, pace) * 100)}%`, title: `${rs(pace)} a day reaches the goal` }) : null);
  const earned = BADGES.filter(b => b[4](p)).length;
  const dots = Array.from({ length: 28 }, (_, i) => { const d = addDays(p.today, i - 27); return h('i', { class: p.activeDays.includes(d) ? 'on' : new Date(d).getUTCDay() === 0 ? 'off' : '', title: dayLabel(d) }); });
  const medal = ['🥇', '🥈', '🥉'];
  const view = h('div', { class: 'stack' },
    h('div', { class: 'page-head' }, h('div', null, h('div', { class: 'eyebrow' }, info.workspace.name), h('h1', null, 'Goals'), h('div', { class: 'small muted' }, `${new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })} · ${left} day${left === 1 ? '' : 's'} left`)),
      canSet ? h('button', { class: 'btn', onclick: () => goalDialog(info, p.goal) }, p.goal ? 'Change goal' : 'Set a goal') : null),
    h('div', { class: 'gl-top' },
      h('section', { class: 'panel gl-hero' },
        p.goal ? ring(share, `${Math.round(share * 100)}% of the monthly goal`, 'of goal') : h('div', { class: 'ring-wrap empty-ring' }, h('b', null, '₹'), h('span', { class: 'tiny muted' }, 'no goal yet')),
        h('div', { class: 'stack gl-figs' },
          h('div', null, h('span', { class: 'small muted' }, 'Collected this month'), h('div', { class: 'gl-big' }, roll(wid + 'gcol', p.collected, rs))),
          h('div', { class: 'gl-row' },
            p.goal ? h('div', null, h('span', { class: 'tiny muted' }, toGo ? 'Still to collect' : 'Goal'), h('b', { class: 'num' }, toGo ? rs(toGo) : 'Reached')) : null,
            p.goal && toGo ? h('div', null, h('span', { class: 'tiny muted' }, 'Needed a day'), h('b', { class: 'num' }, rs(toGo / left))) : null,
            h('div', null, h('span', { class: 'tiny muted' }, 'vs last month'), h('b', { class: 'num ' + (delta == null ? '' : delta >= 0 ? 'up' : 'late') }, delta == null ? '–' : (delta >= 0 ? '▲ ' : '▼ ') + Math.abs(delta) + '%'))),
          !p.goal ? h('p', { class: 'small muted', style: 'margin:0' }, canSet ? 'Set a monthly target and the whole team sees the ring fill up as payments land.' : 'Ask the owner to set a monthly target.') : null)),
      h('section', { class: 'panel gl-streak' },
        h('div', { class: 'spread' }, h('h2', null, 'Your streak'), h('span', { class: 'tiny faint' }, `best ${p.best}`)),
        h('div', { class: 'gl-flame' + (p.streak ? ' lit' : '') }, icon('flame'), h('b', { class: 'num' }, p.streak), h('span', { class: 'small muted' }, p.streak === 1 ? 'day' : 'days')),
        h('div', { class: 'gl-dots', role: 'img', 'aria-label': `Active on ${p.activeDays.length} of the last 28 days` }, dots),
        h('p', { class: 'tiny faint', style: 'margin:0' }, p.activeDays.includes(p.today) ? 'Done for today. Come back tomorrow to keep it going.' : 'Log one call, promise or payment today to keep it alive. Sundays never break it.'))),
    h('section', { class: 'panel stack' }, h('div', { class: 'spread' }, h('h2', null, 'Day by day'), pace ? h('span', { class: 'tiny muted' }, h('i', { class: 'gl-key' }), ` ${rs(pace)} a day reaches the goal`) : null), bars),
    h('div', { class: 'grid2 gl-low' },
      h('section', { class: 'panel stack' }, h('div', { class: 'spread' }, h('h2', null, 'Badges'), h('span', { class: 'small muted' }, `${earned} of ${BADGES.length}`)),
        h('div', { class: 'badges' }, BADGES.map(([k, ic, name, how, test], i) => { const on = !!test(p); return h('div', { class: 'badge' + (on ? ' on' : ''), style: `--i:${i}`, title: how }, h('span', { class: 'badge-ic' }, icon(ic)), h('b', null, name), h('span', { class: 'tiny muted' }, on ? 'Earned' : how)); }))),
      h('section', { class: 'panel stack' }, h('div', { class: 'spread' }, h('h2', null, 'Team this month'), h('span', { class: 'tiny faint' }, '1 point a follow-up, 3 a payment')),
        h('ol', { class: 'lb' }, p.team.map((t, i) => h('li', { class: t.me ? 'me' : '' }, h('span', { class: 'lb-r' }, medal[i] && t.points ? medal[i] : i + 1), h('span', { class: 'av sm' }, initials(t.name)),
          h('div', { class: 'lb-n' }, h('b', null, t.name + (t.me ? ' (you)' : '')), h('span', { class: 'tiny muted' }, `${t.followups} follow-up${t.followups === 1 ? '' : 's'} · ${t.payments} payment${t.payments === 1 ? '' : 's'}`)),
          h('b', { class: 'num' }, t.points)))))));
  if (p.goal && p.collected >= p.goal) { const k = `goal-cheer:${wid}:${p.today.slice(0, 7)}`; try { if (!localStorage.getItem(k)) { localStorage.setItem(k, '1'); setTimeout(celebrate, 400); } } catch {} }
  return view;
}

/* ================================================================ inbox: replies and broken promises that need a person */
const INBOX = { missed: ['Missed promise', 'bad'], paid: ['Says they paid', 'good'], dispute: ['Dispute', 'warn'], promise: ['Promised on the link', ''] };
async function pageInbox(info) {
  const wid = info.workspace.id, canEdit = info.permissions['books.update'];
  let d = await api('GET', `/api/w/${wid}/inbox`), filter = 'all';
  const list = h('div', { class: 'ib-list' }), tabs = h('div', { class: 'seg', role: 'group', 'aria-label': 'Show' });
  const gone = (it, el) => { el.classList.add('gone'); d.items = d.items.filter(x => x !== it); setTimeout(draw, calm.matches ? 0 : 280); };
  const handled = async (it, el) => { try { await api('POST', `/api/w/${wid}/inbox/${it.id}/done`, {}); gone(it, el); } catch (e) { toast(e.message, true); } };
  const book = it => ({ id: it.bookId, name: it.name });
  const acts = (it) => {
    if (!canEdit) return null;
    const el = () => list.querySelector(`[data-k="${it.id || 'm' + it.bookId}"]`);
    if (it.type === 'missed') return [
      h('button', { class: 'btn sm primary', onclick: () => promiseDialog(book(it), async (on, text) => { try { await doAction(wid, 'promise', book(it), { on, text }); gone(it, el()); } catch (e) { toast(e.message, true); } }) }, 'New date'),
      h('button', { class: 'btn sm', onclick: async () => { try { await doAction(wid, 'call', book(it), { text: 'Called about the missed promise' }); } catch (e) { toast(e.message, true); } } }, 'Log a call'),
      h('button', { class: 'btn sm ghost', onclick: async () => { try { await api('DELETE', `/api/w/${wid}/books/${it.bookId}/promise`); toast('Promise cleared.'); gone(it, el()); } catch (e) { toast(e.message, true); } } }, 'Clear promise')];
    return [it.type === 'paid' ? h('a', { class: 'btn sm primary', href: `#/w/${wid}/books/${it.bookId}` }, 'Check and record') : null,
      h('button', { class: 'btn sm' + (it.type === 'paid' ? '' : ' primary'), onclick: () => handled(it, el()) }, 'Mark handled')];
  };
  const draw = () => {
    const count = t => d.items.filter(i => t === 'all' || i.type === t).length;
    tabs.replaceChildren(...[['all', 'All'], ['missed', 'Missed'], ['paid', 'Paid'], ['dispute', 'Disputes'], ['promise', 'Promises']].map(([k, l]) => h('button', { 'aria-pressed': String(filter === k), onclick: () => { filter = k; draw(); } }, l, count(k) ? h('em', { class: 'seg-n' }, count(k)) : null)));
    const items = d.items.filter(i => filter === 'all' || i.type === filter);
    flip(list, () => list.replaceChildren(...(items.length ? items.map(it => h('article', { class: 'ib ib-' + it.type, 'data-k': it.id || 'm' + it.bookId },
      h('span', { class: 'ib-dot', 'aria-hidden': 'true' }),
      h('div', { class: 'ib-body' },
        h('div', { class: 'spread' }, h('div', { class: 'row' }, h('a', { class: 'ib-name', href: `#/w/${wid}/books/${it.bookId}` }, it.name), h('span', { class: 'pill ' + INBOX[it.type][1] }, INBOX[it.type][0])),
          h('span', { class: 'tiny faint' }, it.at ? fmtDate(it.at) : `${rs(it.amount)} unpaid`)),
        h('p', { class: 'small', style: 'margin:0' }, it.text),
        h('div', { class: 'row' }, acts(it))))) : [h('div', { class: 'ib-zero', 'data-k': 'zero' }, h('span', { class: 'ib-zero-ic' }, icon('inbox')), h('h2', null, d.items.length ? 'Nothing here' : 'Inbox zero'), h('p', { class: 'muted', style: 'margin:0' }, d.items.length ? 'Try another filter.' : 'No customer replies or missed promises waiting. Replies from statement links land here.'))])));
    const n = document.querySelector('.nav a[href$="/inbox"] .nav-n'); if (n) { n.textContent = d.items.length; n.hidden = !d.items.length; }
  };
  G.refresh = async () => { d = await api('GET', `/api/w/${wid}/inbox`); draw(); };
  draw();
  return h('div', { class: 'stack' },
    h('div', { class: 'page-head' }, h('div', null, h('div', { class: 'eyebrow' }, info.workspace.name), h('h1', null, 'Inbox'), h('div', { class: 'small muted' }, 'Customer replies from statement links, and promises that passed unpaid.')), tabs),
    list);
}

/* ================================================================ calendar: dues, promises and reminders by day */
const CAL = { due: 'Due', promise: 'Promised', remind: 'Reminder' };
async function pageCalendar(info) {
  const wid = info.workspace.id, q = new URLSearchParams(location.hash.split('?')[1] || ''), now = todayIST();
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(q.get('m') || '') ? q.get('m') : now.slice(0, 7);
  const d = await api('GET', `/api/w/${wid}/calendar?month=${month}`);
  const first = month + '-01', lead = (new Date(first).getUTCDay() + 6) % 7, daysIn = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5), 0)).getUTCDate();
  const shift = n => { const [y, m] = month.split('-').map(Number), t = new Date(Date.UTC(y, m - 1 + n, 1)); return t.toISOString().slice(0, 7); };
  const by = new Map(); for (const e of d.events) { if (!by.has(e.day)) by.set(e.day, []); by.get(e.day).push(e); }
  let sel = by.has(now) || now.startsWith(month) ? now : (d.events[0]?.day || first);
  const sum = t => d.events.filter(e => e.type === t).reduce((s, e) => s + e.amount, 0);
  const side = h('aside', { class: 'panel cal-day stack' }), grid = h('div', { class: 'cal-grid', role: 'grid', 'aria-label': 'Month' });
  const drawSide = () => {
    const ev = by.get(sel) || [];
    side.replaceChildren(h('div', { class: 'spread' }, h('h2', null, dayLabel(sel)), h('span', { class: 'tiny faint' }, sel === now ? 'today' : '')),
      ev.length ? h('ul', { class: 'cal-list' }, ev.map(e => h('li', { class: 'cal-' + e.type }, h('i'), h('div', null, h('a', { href: `#/w/${wid}/books/${e.bookId}` }, e.name), h('div', { class: 'tiny muted' }, CAL[e.type], e.type === 'remind' ? ' email goes out' : '')), h('b', { class: 'num small' }, rs(e.amount)))))
        : h('p', { class: 'small muted', style: 'margin:0' }, 'Nothing on this day.'));
    grid.querySelectorAll('.cal-c').forEach(c => c.setAttribute('aria-selected', String(c.dataset.d === sel)));
  };
  grid.append(...['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(x => h('div', { class: 'cal-h' }, x)), ...Array.from({ length: lead }, () => h('div', { class: 'cal-c pad' })),
    ...Array.from({ length: daysIn }, (_, i) => {
      const day = `${month}-${String(i + 1).padStart(2, '0')}`, ev = by.get(day) || [];
      return h('button', { class: 'cal-c' + (day === now ? ' now' : '') + (day < now ? ' past' : ''), 'data-d': day, type: 'button', style: `--i:${i}`, 'aria-label': `${dayLabel(day)}: ${ev.length} item${ev.length === 1 ? '' : 's'}`, onclick: () => { sel = day; drawSide(); } },
        h('span', { class: 'cal-n' }, i + 1),
        h('span', { class: 'cal-evs' }, ev.slice(0, 3).map(e => h('span', { class: 'cal-e cal-' + e.type }, h('i'), h('span', { class: 'cal-t' }, e.name)))),
        ev.length > 3 ? h('span', { class: 'tiny faint cal-more' }, `+${ev.length - 3} more`) : null,
        h('span', { class: 'cal-dots' }, [...new Set(ev.map(e => e.type))].map(t => h('i', { class: 'cal-' + t }))));
    }));
  drawSide();
  const label = new Date(first).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  return h('div', { class: 'stack' },
    h('div', { class: 'page-head' }, h('div', null, h('div', { class: 'eyebrow' }, info.workspace.name), h('h1', null, 'Calendar'), h('div', { class: 'small muted' }, label)),
      h('div', { class: 'row' }, h('a', { class: 'btn sm', href: `#/w/${wid}/calendar?m=${shift(-1)}`, 'aria-label': 'Previous month' }, '←'), h('a', { class: 'btn sm', href: `#/w/${wid}/calendar` }, 'This month'), h('a', { class: 'btn sm', href: `#/w/${wid}/calendar?m=${shift(1)}`, 'aria-label': 'Next month' }, '→'))),
    h('div', { class: 'statbar static cal-sum' },
      h('div', null, h('span', { class: 'small muted' }, h('i', { class: 'cal-key cal-due' }), 'Falling due'), h('span', { class: 'v' }, rs(sum('due')))),
      h('div', null, h('span', { class: 'small muted' }, h('i', { class: 'cal-key cal-promise' }), 'Promised'), h('span', { class: 'v' }, rs(sum('promise')))),
      h('div', null, h('span', { class: 'small muted' }, h('i', { class: 'cal-key cal-remind' }), 'Reminder emails'), h('span', { class: 'v' }, d.remindersOn ? String(d.events.filter(e => e.type === 'remind').length) : 'Off'),
        !d.remindersOn && info.permissions['workspace.update'] ? h('a', { class: 'tiny', href: `#/w/${wid}/settings` }, 'Turn on') : null)),
    h('div', { class: 'cal-wrap' }, h('div', { class: 'panel cal-panel' }, grid), side));
}

/* ================================================================ risk: a score per customer and what to do next */
const BAND = { high: ['High risk', 'bad'], watch: ['Watch', 'warn'], low: ['Low risk', 'good'] };
async function pageRisk(info) {
  const wid = info.workspace.id, d = await api('GET', `/api/w/${wid}/insights`);
  let band = 'all';
  const tbody = h('tbody'), tiles = h('div', { class: 'statbar rk-tiles', role: 'group', 'aria-label': 'Filter by risk' });
  const of = b => d.risks.filter(r => r.band === b);
  const draw = () => {
    tiles.replaceChildren(...Object.entries(BAND).map(([k, [l]]) => h('button', { 'aria-pressed': String(band === k), class: 'rk-' + k, onclick: () => { band = band === k ? 'all' : k; draw(); } },
      h('span', { class: 'small muted' }, l), roll(wid + 'rk' + k, of(k).reduce((s, r) => s + r.outstanding, 0), rs), h('span', { class: 'tiny faint' }, `${of(k).length} ${of(k).length === 1 ? 'customer' : 'customers'}`))));
    const rows = d.risks.filter(r => band === 'all' || r.band === band);
    flip(tbody, () => tbody.replaceChildren(...(rows.length ? rows.map(r => h('tr', { 'data-k': r.id },
      h('td', { class: 'name' }, h('a', { href: `#/w/${wid}/books/${r.id}` }, r.name)),
      h('td', null, h('div', { class: 'rk-meter rk-' + r.band, role: 'meter', 'aria-valuenow': r.score, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-label': 'Risk score' }, h('span', { style: `--w:${r.score}%` }), h('b', { class: 'num' }, r.score))),
      h('td', null, h('span', { class: 'pill ' + BAND[r.band][1] }, BAND[r.band][0])),
      h('td', { class: 'num r' }, r.overdue ? h('span', { class: 'late' }, rs(r.overdue)) : '–', r.daysLate ? h('div', { class: 'tiny faint' }, `${r.daysLate} days`) : null),
      h('td', { class: 'small muted rk-tip' }, r.nudges[0] || '–'))) : [h('tr', { 'data-k': 'empty' }, h('td', { colspan: 5 }, h('div', { class: 'empty' }, d.risks.length ? 'Nobody in this band.' : 'Nobody owes you anything right now.')))])));
  };
  draw();
  const nudges = d.risks.flatMap(r => r.nudges.map((t, i) => ({ r, t, i }))).filter(x => x.r.band !== 'low' || x.i === 0).slice(0, 6);
  return h('div', { class: 'stack' },
    h('div', { class: 'page-head' }, h('div', null, h('div', { class: 'eyebrow' }, info.workspace.name), h('h1', null, 'Risk'), h('div', { class: 'small muted' }, 'Who is likely to pay late, and the next best move for each.'))),
    tiles,
    nudges.length ? h('section', { class: 'panel stack nudges' }, h('div', { class: 'spread' }, h('h2', null, h('span', { class: 'spark', 'aria-hidden': 'true' }, icon('sparkle')), ' Smart nudges'), h('span', { class: 'tiny faint' }, 'From payment habits, promises and due dates')),
      h('ul', { class: 'nudge-list' }, nudges.map(({ r, t }, i) => h('li', { style: `--i:${i}` }, h('span', { class: 'pill ' + BAND[r.band][1] }, r.score), h('div', null, h('a', { href: `#/w/${wid}/books/${r.id}` }, r.name), h('div', { class: 'small muted' }, t)))))) : null,
    h('div', { class: 'tbl-wrap' }, h('table', { class: 'board rk' }, h('thead', null, h('tr', null, h('th', null, 'Customer'), h('th', null, 'Score'), h('th', null, 'Band'), h('th', { class: 'r' }, 'Overdue'), h('th', null, 'Next best move'))), tbody)),
    h('p', { class: 'tiny faint', style: 'margin:0' }, 'Score out of 100: how late they are now, how late they usually pay, promises broken, credit limit and stop-supply. 60 and up is high risk, 30 and up is worth watching.'));
}

/* ================================================================ Samadhaan case pack */
// A dated, printable record of a delayed payment for the MSME Samadhaan portal (samadhaan.msme.gov.in): who, what is
// owed, the interest the MSMED Act adds, and every follow-up. The supplier files it themselves.
async function pageCase(info, bid) {
  const wid = info.workspace.id, w = info.workspace, d = await api('GET', `/api/w/${wid}/books/${bid}?full=1`), b = d.book;
  const open = d.invoices.filter(i => i.balance > 0), principal = open.reduce((s, i) => s + i.balance, 0), interest = open.reduce((s, i) => s + i.interest, 0);
  const tbl = (head, rows, foot) => h('table', null, h('thead', null, h('tr', null, head.map(x => h('th', { class: /Amount|Balance|Interest|Paid/.test(x) ? 'r' : '' }, x)))), h('tbody', null, rows), foot ? h('tfoot', null, foot) : null);
  document.title = `Case pack · ${b.name}`;
  root.replaceChildren(h('div', { class: 'stmt case' }, h('div', { class: 'stmt-in' },
    h('div', { class: 'spread no-print' }, h('a', { href: `#/w/${wid}/books/${bid}`, class: 'small' }, '← ' + b.name), h('button', { class: 'btn sm', onclick: () => print() }, 'Print or save PDF')),
    h('span', { class: 'eyebrow' }, 'Delayed payment record · MSMED Act, 2006'), h('h1', null, `${w.name} v. ${b.name}`), h('p', { class: 'muted', style: 'margin:0' }, `Prepared on ${dayLabel(d.today)}`),
    w.udyam ? null : h('div', { class: 'banner bad no-print' }, h('span', { class: 'pill bad' }, 'Udyam missing'), 'The Samadhaan portal needs your Udyam number. Add it in Settings.'),
    h('div', { class: 'grid2' },
      h('section', { class: 'panel stack' }, h('h2', null, 'Supplier'), h('div', null, h('b', null, w.name)), h('div', { class: 'small' }, 'Udyam: ', w.udyam || '–'), w.replyTo ? h('div', { class: 'small' }, w.replyTo) : null),
      h('section', { class: 'panel stack' }, h('h2', null, 'Buyer'), h('div', null, h('b', null, b.name)), b.contactEmail ? h('div', { class: 'small' }, b.contactEmail) : null, b.contactPhone ? h('div', { class: 'small' }, b.contactPhone) : null)),
    h('div', { class: 'statbar static' },
      h('div', null, h('span', { class: 'small muted' }, 'Principal unpaid'), h('span', { class: 'v' }, rs(principal))),
      h('div', null, h('span', { class: 'small muted' }, 'Interest to date'), h('span', { class: 'v' }, rs(interest)), h('span', { class: 'tiny faint' }, d.msmeRate ? `${d.msmeRate}% a year, compounded monthly` : '')),
      h('div', null, h('span', { class: 'small muted' }, 'Total claim'), h('span', { class: 'v' }, rs(principal + interest)))),
    h('section', { class: 'stack' }, h('h2', null, 'Unpaid invoices'), h('div', { class: 'tbl-wrap' }, tbl(['Invoice', 'Date', 'Due', 'Days late', 'Amount', 'Balance', 'Interest'],
      open.map(i => h('tr', null, h('td', { class: 'num' }, i.number), h('td', { class: 'small' }, dayLabel(i.issuedOn)), h('td', { class: 'small' }, dayLabel(i.dueOn)), h('td', { class: 'num' }, i.daysLate > 0 ? i.daysLate : '–'), h('td', { class: 'num r' }, rs(i.amount)), h('td', { class: 'num r' }, rs(i.balance)), h('td', { class: 'num r' }, rs(i.interest)))),
      h('tr', null, h('td', { colspan: 5 }, h('b', null, 'Total')), h('td', { class: 'num r' }, h('b', null, rs(principal))), h('td', { class: 'num r' }, h('b', null, rs(interest))))))),
    d.payments.length ? h('section', { class: 'stack' }, h('h2', null, 'Payments received'), h('div', { class: 'tbl-wrap' }, tbl(['Date', 'Invoice', 'Amount', 'Reference'],
      d.payments.map(p => h('tr', null, h('td', { class: 'small' }, dayLabel(p.paidOn)), h('td', { class: 'num' }, p.invoice), h('td', { class: 'num r' }, rs(p.amount)), h('td', { class: 'small' }, p.note)))))) : null,
    h('section', { class: 'stack' }, h('h2', null, 'Follow-up record'), d.activities.length ? h('div', { class: 'tbl-wrap' }, tbl(['When', 'What', 'By'],
      [...d.activities].reverse().map(a => h('tr', null, h('td', { class: 'small nowrap' }, fmtDate(a.at)), h('td', { class: 'small' }, a.text), h('td', { class: 'small' }, a.by || '–'))))) : h('p', { class: 'small muted' }, 'Nothing logged.')),
    h('section', { class: 'panel stack' }, h('h2', null, 'Filing on MSME Samadhaan'), h('ol', { class: 'small', style: 'margin:0; padding-left:1.2rem' },
      h('li', null, 'Sign in at samadhaan.msme.gov.in with your Udyam number and file a delayed payment application against the buyer.'),
      h('li', null, 'Attach the invoices, delivery proof (challans, LRs or signed receipts) and this record.'),
      h('li', null, 'The Facilitation Council first tries conciliation; if that fails it arbitrates. Its award carries the interest under section 16.')),
      h('p', { class: 'tiny faint', style: 'margin:0' }, `Interest is computed from the due date, or 45 days after the invoice date if that is earlier, at three times the RBI bank rate. Check the rate and the acceptance dates before filing. This record is not legal advice.`)))));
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
      h('div', { class: 'grid2' }, meter(b.usage.books, b.plan.books, nouns().Many), meter(b.usage.seats, b.plan.seats, 'Seats (members + invitations)')),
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
  'workspace.require_mfa': 'Changed the two-step requirement', 'book.created': 'Added a customer', 'book.updated': 'Edited customer details', 'book.archived': 'Archived a customer', 'book.assigned': 'Changed assignment',
  'invoice.added': 'Added an invoice', 'invoice.deleted': 'Deleted an invoice', 'invoices.imported': 'Imported invoices', 'payment.recorded': 'Recorded a payment', 'payment.deleted': 'Removed a payment',
  'book.note': 'Logged a note', 'book.call': 'Logged a call', 'book.promise': 'Logged a payment promise', 'book.promise_cleared': 'Cleared a promise', 'book.reminded': 'Emailed a statement', 'book.link_rotated': 'Replaced a statement link',
  'workspace.collections_settings': 'Changed reminder or payment settings', 'statement.reply': 'Customer replied on a statement link', 'book.whatsapp': 'Logged a WhatsApp reminder',
  'workspace.renamed': 'Renamed workspace', 'billing.checkout_started': 'Started checkout', 'billing.cancel_requested': 'Requested cancellation' };
async function pageActivity(info) {
  const wid = info.workspace.id;
  const tbody = h('tbody'); let before = '';
  const more = h('button', { class: 'btn sm' }, 'Load older');
  const load = async () => {
    const { events } = await api('GET', `/api/w/${wid}/audit${before ? '?before=' + before : ''}`);
    tbody.append(...events.map(e => h('tr', null, h('td', { class: 'small num' }, fmtDate(e.at)), h('td', { class: 'small' }, e.by), h('td', null, ACTION_LABEL[e.action] || e.action,
      e.action === 'invoices.imported' && e.meta ? h('span', { class: 'tiny faint' }, ` · ${e.meta.added} new, ${e.meta.updated} updated${e.meta.closed ? `, ${e.meta.closed} marked paid` : ''}`) : null,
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
    h('p', { class: 'small muted', style: 'margin:0' }, `Permanently deletes ${info.workspace.name}, its customers, invoices, payments, members and activity log. This cannot be undone.`),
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
  const w = info.workspace;
  const on = h('input', { type: 'checkbox', id: 'rem-on', checked: w.remindersOn });
  const digest = h('input', { type: 'checkbox', id: 'rem-digest', checked: w.digestOn });
  const days = input('rem-days', { value: w.reminderDays.join(', '), placeholder: '-3, 1, 7, 15, 30' });
  const reply = input('rem-reply', { type: 'email', value: w.replyTo, maxlength: 254, placeholder: 'accounts@yourcompany.in' });
  const upi = input('rem-upi', { value: w.upiId, maxlength: 100, placeholder: 'yourcompany@okhdfcbank' });
  const udyam = input('rem-udyam', { value: w.udyam, maxlength: 22, placeholder: 'UDYAM-MH-01-0001234' });
  const err = errBox(), saveCol = h('button', { class: 'btn primary' }, 'Save');
  saveCol.addEventListener('click', busy(saveCol, async () => {
    err.hidden = true;
    const list = days.value.split(/[\s,]+/).filter(Boolean).map(Number);
    if (list.some(n => !Number.isInteger(n))) return showErr(err, new Error('Reminder days are whole numbers, like -3, 1, 7.'));
    try { await api('PATCH', `/api/w/${wid}`, { remindersOn: on.checked, reminderDays: list, replyTo: reply.value, upiId: upi.value, udyam: udyam.value, digestOn: digest.checked }); G.wsCache.clear(); toast('Saved.'); }
    catch (e) { showErr(err, e); }
  }));
  const runNow = h('button', { class: 'btn', id: 'rem-run' }, 'Send due reminders now');
  runNow.addEventListener('click', busy(runNow, async () => {
    try {
      const r = await api('POST', `/api/w/${wid}/reminders/run`, {});
      const k = r.skipped || {}, why = [[k.emailedToday, 'already emailed today (Email statement now counts)'], [k.notADay, `no unpaid invoice exactly ${w.reminderDays.join(', ')} days from its due date`], [k.noEmail, 'no email'], [k.paused, 'paused'], [k.promised, 'promised to pay later']]
        .filter(([n]) => n).map(([n, t]) => `${n} ${t}`).join('; ');
      const head = r.sent ? `Sent ${r.sent} reminder${r.sent === 1 ? '' : 's'}; each customer’s follow-ups show it.` : r.owing ? 'Nothing sent.' : 'Nothing sent: no customer has an unpaid invoice.';
      toast(why ? `${head} Skipped: ${why}.` : head);
    } catch (e) { toast(e.message, true); }
  }));
  const col = h('section', { class: 'panel stack' }, h('h2', null, 'Reminders and payments'), err,
    h('label', { class: 'row', for: 'rem-on' }, on, 'Email statements to customers automatically'),
    info.plan.id === 'free' ? h('p', { class: 'small muted', style: 'margin:0' }, 'Automatic reminders need Pro or Business. On Free you can still email a statement from each customer’s page. ', h('a', { href: `#/w/${wid}/billing` }, 'See plans')) : null,
    field('Send on these days', days, 'Days from the due date: -3 is three days before, 7 is a week late. Sent between 9 am and 7 pm, at most once a day per customer.'),
    h('div', { class: 'grid2' }, field('Reply-to email', reply, 'Customer replies go here.'), field('UPI ID', upi, 'Shown as a pay button and QR code on statements.')),
    field('Udyam number (optional)', udyam, 'If you are a registered MSME, statements show the 45-day rule and the interest owed on late invoices (MSMED Act section 16), and you get a case pack for the Samadhaan portal.'),
    h('label', { class: 'row', for: 'rem-digest' }, digest, 'Email owners a 9 am summary: money due, promises due today, customer replies, who to call'),
    h('div', { class: 'row' }, saveCol, info.plan.id === 'free' ? null : runNow),
    info.plan.id === 'free' ? null : h('p', { class: 'tiny faint', style: 'margin:0' }, 'Runs today’s automatic reminders straight away, outside the 9 am–7 pm window. Save your changes first.'));
  return h('div', { class: 'stack' }, h('div', { class: 'page-head' }, h('h1', null, 'Workspace settings')),
    h('section', { class: 'panel stack' }, field('Workspace name', name), h('div', null, save)), col, sec, del);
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

// Used only if /api/me is unreachable; the server's PLANS are the source of truth.
const PLAN_FALLBACK = { free: { name: 'Free', priceInr: 0, books: 10, seats: 1 }, pro: { name: 'Pro', priceInr: 499, books: 250, seats: 3 }, firm: { name: 'Business', priceInr: 2499, books: 2500, seats: 15 } };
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
  // Each word in its own clipped box so the headline can rise in word by word.
  const words = (t, o) => t.split(' ').map((w, i) => [i ? ' ' : null, h('span', { class: 'w' }, h('span', { style: `--i:${o + i}` }, w))]);
  const signedIn = !!G.me?.user;
  document.title = 'Statement Desk · Get paid on time, without the chasing';

  const page = h('div', { class: 'lp' },
    h('div', { class: 'lp-progress', 'aria-hidden': 'true' }),
    h('a', { class: 'lp-announce', href: '#/signup' }, h('b', null, 'New'), trial ? ` Inbox, calendar, goals and risk scores. Pro free for ${trial}` : ' Inbox, calendar, goals and risk scores for your receivables', h('span', { 'aria-hidden': 'true' }, ' →')),
    lpNav([jump('features', 'Features'), jump('smart', 'Smart desk'), jump('pricing', 'Pricing'), h('a', { href: '#/security' }, 'Security'), jump('faq', 'FAQ')]),
    h('main', null,
      h('section', { class: 'lp-hero lp-hero3' }, h('div', { class: 'lp-stage' },
        h('div', { class: 'lp-float', 'aria-hidden': 'true' },
          h('div', { class: 'fl fl-note', style: '--d:1' }, h('i', { class: 'fl-pin' }), h('p', null, 'Sharma said cheque on Friday. Logged the promise, so reminders wait till then.')),
          h('div', { class: 'fl fl-tick', style: '--d:2' }, lpIco('M5 12.5l4.5 4.5L19 7.5')),
          h('div', { class: 'fl fl-clock', style: '--d:2.4' }, lpIco('M12 7v5l3 2 M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z')),
          h('div', { class: 'fl fl-rem', style: '--d:1.4' }, h('b', null, 'Reminders'), h('div', { class: 'fl-li' }, h('small', null, 'Going out today'), h('strong', { class: 'fl-who' }, 'Nova Retail LLP'), h('span', { class: 'fl-what' }, '₹86,500 · due in 3 days')), h('em', null, h('i'), '09:00 · email sent')),
          h('div', { class: 'fl fl-queue', style: '--d:1.8' }, h('b', null, 'Today’s calls'), [['Sharma Traders', '₹1,18,000', 78, 'Promise missed'], ['Kapoor & Sons', '₹24,000', 45, 'GST lapses soon']].map(([n, a, pc, t]) => h('div', { class: 'fl-row' }, h('span', { class: 'fl-n' }, h('em', null, n.split(' ').map(w => w[0]).join('').slice(0, 2)), n), h('small', null, t), h('i', { style: `--p:${pc}%` }), h('strong', null, a)))),
          h('div', { class: 'fl fl-apps', style: '--d:1.2' }, h('b', null, 'Works with what you use'), h('div', null, ['Tally', 'Excel', 'UPI', 'WhatsApp'].map((t, i) => h('span', { class: 'app a' + i }, h('i', null, t.slice(0, 1)), t))))),
        h('div', { class: 'lp-wrap lp-hero-c' },
          h('span', { class: 'lp-appicon', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'), h('i')),
          h('h1', { 'aria-label': 'Get paid on time, without the chasing.' }, h('span', { 'aria-hidden': 'true' }, words('Get paid on time,', 0), h('span', { class: 'lp-h1b' }, words('without the chasing.', 4)))),
          h('p', { class: 'lp-sub' }, 'Import unpaid invoices from Tally or Excel. Customers get a statement with a UPI pay button, reminders go out on their own, and your team gets one ranked list of who to call.'),
          h('div', { class: 'lp-cta' }, h('a', { class: 'lp-btn solid lg', href: '#/signup' }, 'Start free', h('span', { class: 'lp-arr', 'aria-hidden': 'true' }, '→')), h('a', { class: 'lp-btn line lg', href: '#/demo' }, 'Try the demo')),
          h('p', { class: 'lp-fine' }, trial ? `Pro free for your first ${trial}. No card needed.` : 'Free plan available. No card needed.'), h('p', { class: 'lp-hint' }, 'Psst: the cards are draggable.')))),
      h('section', { class: 'lp-trust' }, h('div', { class: 'lp-trust-in' }, [0, 1].map(k => h('div', { class: 'lp-mq', 'aria-hidden': k ? 'true' : null },
        ['Imports from Tally and Excel', 'UPI pay link and QR', 'Automatic email reminders', 'Bank statement matching', 'Customers reply on the link', 'GST 180-day alerts', 'MSME interest worked out', 'Two-step sign-in and audit trail'].map(t => h('span', null, tick.cloneNode(true), t)))))),
      h('section', { class: 'lp-sec lp-demo' }, h('div', { class: 'lp-wrap' },
        h('p', { class: 'lp-eyebrow' }, 'The collections screen'), h('h2', null, 'See who owes what, and who is late'),
        h('div', { class: 'lp-shot', role: 'img', 'aria-label': 'Preview of the Statement Desk receivables screen with sample data' },
          h('div', { class: 'lp-bar' }, h('i', null), h('i', null), h('i', null), h('span', null, 'statementdesk · Receivables'), h('em', { class: 'lp-live' }, 'Live')),
          h('div', { class: 'lp-app' },
            h('aside', null, h('b', null, 'Customers'), ...['Sharma Traders', 'Nova Retail', 'Kapoor & Sons', 'Bright Dental'].map((n, i) => h('span', { class: i === 0 ? 'on' : '' }, n, h('em', { class: 'dot s' + i }))), h('b', { class: 'gap' }, 'This month'), h('span', { class: 'lp-month' }, '₹3.1 lakh collected')),
            h('div', { class: 'lp-main' },
              h('div', { class: 'lp-stats' }, [['Outstanding', '₹4,82,300', 'cr'], ['Paid on time', '94%', ''], ['Late customers', '2', 'warn']].map(([a, b, c]) => h('div', null, h('small', null, a), h('strong', { class: c }, b)))),
              h('div', { class: 'lp-table' },
                row('INV-1102', 'Nova Retail LLP', 'Due in 5 days', '₹86,500', 'a'), row('INV-1041', 'Sharma Traders', '12 days late', '₹1,18,000', 'w'),
                row('INV-1077', 'Kapoor & Sons', 'Promised 18 Nov', '₹24,000', 'c'), row('INV-1063', 'Acme Traders', 'Due today', '₹31,800', 'd'),
                row('INV-1090', 'Bright Dental', 'Reminder sent', '₹42,000', 'b')))))
      )),
      h('section', { class: 'lp-sec', id: 'smart' }, h('div', { class: 'lp-wrap' },
        h('p', { class: 'lp-eyebrow' }, 'Smart desk'), h('h2', null, 'A collections desk your team will actually open'),
        h('p', { class: 'lp-lead' }, 'Goals and streaks make chasing feel like progress. The inbox, calendar and risk scores tell everyone what to do next.'),
        h('div', { class: 'lp-bento' },
          h('div', { class: 'bt bt-goal' }, h('div', { class: 'bt-h' }, h('b', null, 'Goals & streaks'), h('span', null, 'November')),
            h('div', { class: 'bt-goal-in' },
              h('div', { class: 'bt-ring', 'aria-hidden': 'true' }, (() => { const g = svgEl('svg', { viewBox: '0 0 120 120' }); g.append(svgEl('circle', { cx: 60, cy: 60, r: 50, class: 'bg' }), svgEl('circle', { cx: 60, cy: 60, r: 50, class: 'fg', pathLength: 100 })); return g; })(), h('strong', null, '72%')),
              h('div', { class: 'bt-goal-f' }, h('small', null, 'Collected this month'), h('strong', null, '₹7,24,000'), h('span', null, 'of a ₹10 lakh goal · ₹23,000 a day to go'),
                h('div', { class: 'bt-streak' }, h('span', { class: 'bt-fire', 'aria-hidden': 'true' }, lpIco('M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.07-2.14-.22-4.05 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.15.43-2.29 1-3a2.5 2.5 0 0 0 2.5 2.5z')), h('b', null, '12-day streak'), h('span', null, 'Sundays off')))),
            h('ol', { class: 'bt-lb' }, [['Priya', 64], ['Rahul', 51], ['You', 47]].map(([n, pts], i) => h('li', { class: n === 'You' ? 'me' : '' }, h('span', null, i + 1), h('b', null, n), h('i', { style: `--w:${pts}%` }), h('em', null, pts + ' pts'))))),
          h('div', { class: 'bt bt-inbox' }, h('div', { class: 'bt-h' }, h('b', null, 'Inbox'), h('span', { class: 'bt-n' }, '3')),
            [['ok', 'Kapoor & Sons', 'Says they paid ₹24,000, UTR 4471'], ['wr', 'Acme Traders', 'Disputed INV-1063: rate differs from PO'], ['', 'Bright Dental', 'Promised on the link to pay by 18 Nov']].map(([k, n, t], i) => h('div', { class: 'bt-msg ' + k, style: `--i:${i}` }, h('i'), h('div', null, h('b', null, n), h('span', null, t))))),
          h('div', { class: 'bt bt-cal' }, h('div', { class: 'bt-h' }, h('b', null, 'Calendar'), h('span', null, 'dues · promises · reminders')),
            h('div', { class: 'bt-grid', 'aria-hidden': 'true' }, Array.from({ length: 35 }, (_, i) => h('span', { class: [3, 10, 17, 24].includes(i) ? 'due' : [8, 22].includes(i) ? 'pr' : [5, 12, 13, 26].includes(i) ? 'rm' : i === 15 ? 'now' : '' }, i < 30 ? i + 1 : '')))),
          h('div', { class: 'bt bt-risk' }, h('div', { class: 'bt-h' }, h('b', null, 'Risk & smart nudges'), h('span', null, 'score / 100')),
            [['Sharma Traders', 82], ['Nova Retail', 46], ['Bright Dental', 12]].map(([n, sc]) => h('div', { class: 'bt-meter' + (sc >= 60 ? ' hi' : sc >= 30 ? ' mid' : '') }, h('span', null, n), h('i', { style: `--w:${sc}%` }), h('b', null, sc))),
            h('p', { class: 'bt-nudge' }, h('span', { 'aria-hidden': 'true' }, '✦'), ' Nova usually pays 12 days late. Send the statement before the 20th, not after.'))))),
      h('section', { class: 'lp-sec', id: 'features' }, h('div', { class: 'lp-wrap' },
        h('p', { class: 'lp-eyebrow' }, 'Features'), h('h2', null, 'The follow-up, done for you'),
        h('p', { class: 'lp-lead' }, 'Statements, reminders and the payment link go out on their own. Your team only calls the customers who still have not paid.'),
        h('div', { class: 'lp-grid' },
          feat('M4 4h16v16H4z M4 9h16 M9 9v11', 'Import from Tally or Excel', 'Export Bills Receivable from Tally, or drop any sheet. Customers and invoices are matched by name and number, so importing again just updates what changed.'),
          feat('M3 7h18v13H3z M3 7l2-4h14l2 4 M12 11v5 M9.5 13.5h5', 'Statements customers can pay', 'Each customer gets a private link with their unpaid invoices, the total, and a UPI button and QR code with the amount filled in.'),
          feat('M4 4h16v12H5l-1 4z M8 9h8 M8 12h5', 'Reminders on autopilot', 'Polite emails go out 3 days before the due date and 1, 7, 15 and 30 days after. Change the days, pause a customer, or send one now.'),
          feat('M8 3v4 M16 3v4 M3 9h18 M4 5h16v16H4z M9 15l2 2 4-4', 'Promises that stick', 'Log calls and payment promises. Reminders wait until the promised date, and a missed promise shows up in red.'),
          feat('M12 3l8 3v6c0 4.5-3.2 8-8 9-4.8-1-8-4.5-8-9V6z', 'MSME protection, stated plainly', 'Add your Udyam number and every reminder notes the 45-day rule, and that buyers cannot claim the expense under section 43B(h) until they pay.'),
          feat('M16 20v-1a4 4 0 00-4-4H7a4 4 0 00-4 4v1 M9.5 11a3.5 3.5 0 100-7 3.5 3.5 0 000 7 M21 20v-1a4 4 0 00-3-3.9 M16 4.1a3.5 3.5 0 010 6.8', 'Teams, roles and audit', 'Assign customers to staff, who see only their own list. Two-step sign-in and a full log of who did what.')))),
      h('section', { class: 'lp-sec lp-story', id: 'how' }, h('div', { class: 'lp-wrap' },
        h('p', { class: 'lp-eyebrow' }, 'How it works'), h('h2', null, 'From unpaid to paid, in one scroll'),
        h('div', { class: 'st', 'data-step': '1' },
          h('div', { class: 'st-stage', 'aria-hidden': 'true' },
            h('div', { class: 'st-s s1' }, h('span', { class: 'st-file' }, lpIco('M4 4h16v16H4z M4 9h16 M9 9v11'), 'Bills-Receivable.xlsx'), ['Nova Retail LLP|₹86,500', 'Sharma Traders|₹1,18,000', 'Kapoor & Sons|₹24,000', 'Acme Traders|₹31,800'].map(r => { const [a, b] = r.split('|'); return h('div', { class: 'st-row' }, h('span', null, a), h('b', null, b)); })),
            h('div', { class: 'st-s s2' }, h('small', null, 'Statement for Sharma Traders'), h('strong', null, '₹1,18,000'), h('span', { class: 'st-sub' }, '2 open invoices · 12 days late'), h('span', { class: 'st-pay' }, 'Pay with UPI', h('i', null, '→')), h('span', { class: 'st-qr' }, Array.from({ length: 49 }, (_, i) => h('i', { class: [0, 2, 3, 6, 8, 12, 14, 18, 20, 24, 27, 30, 31, 35, 38, 40, 44, 46, 48].includes(i) ? 'on' : '' })))),
            h('div', { class: 'st-s s3' }, h('div', { class: 'st-mail' }, h('small', null, 'Today · 9:00 am'), h('b', null, 'A gentle reminder from Rao Traders'), h('p', null, 'Hi Sharma Traders, your statement is attached with a pay link.')), h('div', { class: 'st-mail me' }, h('small', null, 'Sharma Traders'), h('b', null, 'Paying Friday 🙌'), h('p', null, 'Promise logged. Reminders now wait.'))),
            h('div', { class: 'st-s s4' }, h('span', { class: 'st-paid' }, lpIco('M5 12.5l4.5 4.5L19 7.5')), h('small', null, 'Paid via UPI'), h('strong', null, '₹1,18,000'), h('span', { class: 'st-sub' }, 'Ageing shrinks. Streak: 13 days'))),
          h('ol', { class: 'st-steps' }, [
            ['Drop in your unpaid invoices', 'Export Bills Receivable from Tally or use any Excel sheet. It is read in your browser and only the collections fields are sent.'],
            ['Customers get a statement they can pay', 'A private link with their open invoices, a UPI button and a QR code. No account needed.'],
            ['Reminders go out, replies come back', 'Polite emails on the right days. Customers reply with a promise or a question and it lands in your inbox.'],
            ['Money lands, the ring fills', 'Record the payment or match it from your bank file. Goals, streaks and the ageing update right away.']
          ].map(([t, d], i) => h('li', { 'data-i': i + 1 }, h('span', null, '0' + (i + 1)), h('h3', null, t), h('p', null, d))))))),
      h('section', { class: 'lp-sec lp-play' }, h('div', { class: 'lp-wrap' },
        h('p', { class: 'lp-eyebrow' }, 'Play with it'), h('h2', null, 'What is late money costing you?'),
        h('p', { class: 'lp-lead' }, 'Drag the sliders. Registered micro and small suppliers can charge interest after 45 days. Statement Desk works it out for every customer.'),
        h('div', { class: 'pl' },
          h('label', null, h('span', null, 'Stuck with customers', h('b', { class: 'pl-av' }, '₹10 lakh')), h('input', { type: 'range', min: 1, max: 100, value: 10, 'aria-label': 'Amount stuck in lakh rupees' })),
          h('label', null, h('span', null, 'Average days late', h('b', { class: 'pl-dv' }, '75 days')), h('input', { type: 'range', min: 46, max: 180, value: 75, 'aria-label': 'Average days late' })),
          h('div', { class: 'pl-o' }, h('small', null, 'Interest you could claim'), h('strong', { class: 'pl-out' }, '₹0'), h('span', null, 'Estimate at 3× the RBI bank rate, compounded monthly.'))))),
      h('section', { class: 'lp-sec alt', id: 'pricing' }, h('div', { class: 'lp-wrap' },
        h('p', { class: 'lp-eyebrow' }, 'Pricing'), h('h2', null, 'Simple plans that grow with your customers'),
        h('p', { class: 'lp-lead' }, trial ? `Every new workspace gets Pro free for the first ${trial}, so you can try it on real customers. Keep it, or stay on Free.` : 'Start free. Upgrade when you add customers or teammates.'),
        h('div', { class: 'lp-plans' },
          [['free', 'Try it on your top customers.', ['Statement links with UPI', 'Reminders you send']],
          ['pro', 'For small businesses.', ['Automatic reminders', 'Audit trail'], true],
          ['firm', 'For distributors and growing teams.', ['Everything in Pro', 'Role-based access']]].map(([id, blurb, extra, feat]) => {
            const p = (G.me?.plans || []).find(x => x.id === id) || PLAN_FALLBACK[id];
            return plan(p.name, inr(p.priceInr), blurb, [`${p.books.toLocaleString('en-IN')} customers`, `${p.seats} seat${p.seats === 1 ? '' : 's'}`, ...extra], feat);
          })))),
      h('section', { class: 'lp-sec', id: 'faq' }, h('div', { class: 'lp-wrap lp-faq' },
        h('p', { class: 'lp-eyebrow' }, 'FAQ'), h('h2', null, 'Questions, answered'),
        faq('Do my customers need an account?', 'No. They open a private link from the email. It shows only their own invoices, and you can replace the link at any time.'),
        faq('Who are the emails from?', 'They are sent by Statement Desk in your company’s name, and replies go to the reply-to address you set in Settings.'),
        faq('Do you take a cut of payments?', 'No. UPI payments go straight from your customer to your own UPI ID. We never touch the money.'),
        faq('Does it work with Tally?', 'Yes. Export the Bills Receivable report to Excel and import it. Import again whenever you like: new invoices are added and part-payments are updated.'),
        faq('Can I invite my team?', 'Yes. Pro includes 3 seats and Business includes 15. Staff only see the customers assigned to them.'),
        trial ? faq('What happens when the free Pro period ends?', `Nothing is charged automatically. After ${trial} you move to Free unless you choose a plan, and your customers and invoices stay as they are.`) : null,
        faq('Can I change plans later?', 'Yes. Upgrade or cancel from your account at any time.'))),
      h('section', { class: 'lp-final' }, h('div', { class: 'lp-wrap' },
        h('h2', null, 'Get this month’s payments in on time'),
        h('p', { class: 'lp-lead' }, 'Create a free workspace in under a minute.'),
        h('div', { class: 'lp-cta' }, h('a', { class: 'lp-btn solid lg', href: '#/signup' }, 'Start free'), h('a', { class: 'lp-btn line lg', href: '#/login' }, 'Sign in'))))),
    lpFoot(),
    // Phones: the sign-up button follows you down the page once the hero's buttons scroll away.
    h('div', { class: 'lp-sticky' }, signedIn ? h('a', { class: 'lp-btn solid lg', href: '#/w' }, 'Open app') : h('a', { class: 'lp-btn solid lg', href: '#/signup' }, trial ? `Start free · Pro for ${trial}` : 'Start free')));
  lpInit(page); lpPlay(page);
  return page;
}

function lpIco(d) { const NS = 'http://www.w3.org/2000/svg', s = document.createElementNS(NS, 'svg'), p = document.createElementNS(NS, 'path'); for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.7', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })) s.setAttribute(k, v); p.setAttribute('d', d); p.setAttribute('pathLength', '100'); s.append(p); return h('span', { class: 'lp-ico', 'aria-hidden': 'true' }, s); }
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
    h('div', { class: 'lp-foot-brand' }, h('a', { class: 'lp-brand', href: '#/' }, h('span', { class: 'lp-logo', 'aria-hidden': 'true' }), 'Statement Desk'), h('p', null, 'Get paid on time.')),
    h('nav', { class: 'lp-foot-links', 'aria-label': 'Footer' }, h('a', { href: '#/security' }, 'Security'), h('a', { href: '#/privacy' }, 'Privacy'), h('a', { href: '#/terms' }, 'Terms'), mail ? h('a', { href: 'mailto:' + mail }, 'Contact') : null, h('a', { href: '#/login' }, 'Log in')),
    h('p', { class: 'lp-foot-c' }, '© ' + new Date().getFullYear() + ' Statement Desk')));
}

/* ================================================================ public policy pages */
// Plain statements of what the code does. Keep them true: change the page when the behaviour changes.
const DOCS = {
  security: () => ({ eyebrow: 'Security', title: 'How we protect your data', lead: 'Your customer list and unpaid invoices are commercial secrets. This page says exactly what we hold and how it is protected.', sections: [
    ['What we store', 'To send statements and reminders, the server keeps what you import or type in:', ['Your account: name, email, a hash of your password and your two-step sign-in settings', 'Your workspace: members and their roles, settings, your UPI ID, Udyam number and reply-to email', 'Customers: name, email, phone and notes', 'Invoices: number, dates, amount and what has been paid, plus the payments, notes, calls and promises your team records'],
      'Spreadsheets you import are read in your browser; only the rows above are sent. The file itself is not uploaded.',
      'Bank statements you match are read in your browser too. For each credit you confirm, only the customer, amount, date and bank reference are saved, as a payment; narrations, balances and every other line stay on your computer.',
      'When a customer replies on their statement link (a date they will pay, a payment they made with its reference, or a question about an invoice), the reply is saved in that customer’s follow-up log.',
      'Payments are not handled by us: UPI money goes directly from your customer to your UPI ID.'],
    ['Signing in', ['Passwords are hashed with scrypt, a slow, memory-hard algorithm. We never store or see them in plain text.', 'Two-step sign-in works with any authenticator app (TOTP), with one-time recovery codes. Authenticator secrets are encrypted with AES-256-GCM; recovery codes are stored only as hashes.', 'Workspace owners can require two-step sign-in for every member.', 'Sessions use HttpOnly, Secure, SameSite cookies that scripts cannot read. They expire after a period without use and after a maximum age, and you can sign out any device from your account page.', 'Changing your password signs out your other devices.', 'Sign-in, sign-up and password-reset attempts are rate limited per account and per network address.']],
    ['Inside your workspace', ['Every request is checked against the workspace it belongs to. Automated tests try to read and change other companies’ records on every route, and each attempt must be refused.', 'Four roles: owner, admin, member and viewer. Members and viewers see only the customers assigned to them.', 'An activity log records changes to members, customers, invoices, payments, settings and billing: who made them and when.']],
    ['Customer statement links', ['Each customer’s link carries a signed, unguessable key and shows only that customer’s open invoices. It cannot be used to see anything else.', 'You can replace a link at any time; the old one stops working at once. Archiving a customer turns the link off.', 'Statement pages are marked so search engines do not index them, and requests to them are rate limited.']],
    ['On the wire and in the browser', ['All traffic uses HTTPS, with HSTS so browsers refuse plain HTTP.', 'A strict Content Security Policy allows scripts only from our own site, which blocks injected code.', 'Every change is protected against cross-site request forgery with per-session tokens and origin checks.', 'Fonts and libraries are served from our own domain. The only outside script is Razorpay’s checkout, loaded when you choose to pay. Card and UPI details are entered with Razorpay and never reach our servers.', 'No analytics, advertising or tracking scripts.']],
    ['Infrastructure', 'The application runs on Render, the database is managed PostgreSQL on Neon, and email is sent through Brevo. Payments are handled by Razorpay. Each is reached over encrypted connections, and production refuses to start without HTTPS and its encryption key.'],
    ['Your data, your control', ['Download your account data as a file from your account page.', 'Delete your account from the same page.', 'Owners can delete a workspace, which removes its customers, invoices, payments and activity log.']],
    ['Reporting a vulnerability', () => P('If you find a security problem, email ', mailLink(), ' with the steps to reproduce it. We will acknowledge your report and keep you updated while we fix it.'),
      'Please do not access or change other people’s data, and do not disrupt the service while testing. We will not take action against good-faith research that follows these rules.',
      () => P('Our contact details are also published at ', h('a', { href: '/.well-known/security.txt' }, '/.well-known/security.txt'), '.')],
  ] }),
  privacy: () => ({ eyebrow: 'Privacy policy', title: 'Your privacy', lead: 'This policy explains what personal data Statement Desk handles, why, and the rights you have under India’s Digital Personal Data Protection Act, 2023.', sections: [
    ['Who we are', 'Statement Desk provides software for following up unpaid invoices. We decide how your account data is used, so for that data we are the data fiduciary. Information you add about your own customers, such as their names, emails and invoices, is processed on behalf of your company, which decides why it is used.',
      () => P('Questions or requests: ', mailLink(), '.')],
    ['What we collect', ['Account: your name, email address, a hash of your password, and your two-step sign-in settings.', 'Workspace: its name, members and their roles, invitations (the invitee’s email address), assignments, and settings such as your UPI ID, Udyam number and reply-to email.', 'Your customers: names, emails, phone numbers, credit limits and notes; their replies on statement links; their invoices, payments, and the calls, notes and payment promises your team logs.', 'Billing: your plan and the subscription and payment references from Razorpay. Card and UPI details are held by Razorpay, not by us.', 'Security records: the IP address and browser type of your signed-in sessions, and the IP address on activity-log entries.']],
    ['Why we use it', ['To provide the service and keep your workspace working.', 'To sign you in securely and protect accounts from abuse.', 'To send emails about your account (verification, password resets, invitations, billing and the optional morning summary for owners), and statements and reminders to your customers on your behalf.',
      'WhatsApp reminders open in your own WhatsApp with the message typed in; we do not send them or see the chat.', 'To process payments for paid plans.', 'To meet legal obligations.'],
      'We do not sell your data, use it for advertising, or share it for anyone else’s marketing.'],
    ['Who processes it for us', ['Render: hosts the application.', 'Neon: hosts the database.', 'Brevo: sends our emails.', 'Razorpay: processes payments.'], 'These providers act on our instructions and may store data outside India.'],
    ['Cookies and browser storage', ['One cookie keeps you signed in. It is strictly necessary and is not used for tracking.', 'Your browser’s local storage remembers preferences such as theme, density, the last workspace you opened and customers you skipped on today’s list.', 'Customer statement pages set no cookies.'], 'We do not use analytics or advertising cookies.'],
    ['How long we keep it', ['Account and workspace data: while your account exists. Deleting your account or workspace removes it.', 'Expired sessions and sign-in links are deleted automatically.', 'Billing records may be kept longer where tax or accounting law requires.']],
    ['Your rights', ['Access: download your account data from your account page.', 'Correction: change your name and email from your account page, or ask us.', 'Erasure: delete your account from your account page, or ask us.', 'Withdraw consent: stop using the service and delete your account.', 'Nominate: name someone to exercise these rights if you cannot.', 'Grievance: complain to us, and if you are not satisfied, to the Data Protection Board of India.'],
      () => P('Our grievance officer can be reached at ', mailLink(), '. We will respond within the time the law requires.')],
    ['Children', 'Statement Desk is meant for businesses and is not for anyone under 18.'],
    ['Changes', 'If we change this policy we will update the date on this page, and tell you by email before any change that reduces your rights.'],
  ] }),
  terms: () => ({ eyebrow: 'Terms of service', title: 'Terms of service', lead: 'These terms apply when you use Statement Desk. By creating an account you agree to them.', sections: [
    ['Your account', ['You must be at least 18 and able to accept these terms, for yourself or for the company you sign up for.', 'Keep your password and two-step sign-in device safe. You are responsible for what happens in your account.', 'Workspace owners decide who joins their workspace and what role each person has.']],
    ['Your data', ['You own the data you add. We use it only to provide the service, as described in the privacy policy.', 'Your accounting system, such as Tally, stays your record of truth; keep your own copies.', 'You confirm you are allowed to process your customers’ information in Statement Desk, and to email them about money they owe you.']],
    ['Fair use', ['Do not break the law, harm other users, or try to get around security, rate limits or plan limits.', 'Do not probe the service in a way that disrupts it, or access data that is not yours. See the security page for how to report a vulnerability.', 'Do not resell the service without our written permission.']],
    ['Plans and payment', () => ['Prices are shown in Indian rupees on our website. Paid plans renew each month through Razorpay until you cancel.', trialText() ? `New workspaces get Pro free for ${trialText()}. Nothing is charged when it ends unless you choose a plan.` : null, 'You can cancel at any time from the billing page. Your plan continues until the end of the period you paid for.', 'Payments already made are not refunded for part of a month, except where the law requires.', 'We may change prices with at least 30 days’ notice by email.'].filter(Boolean)],
    ['Reminders and notices', ['You are responsible for the invoices you send reminders about being correct and genuinely due.', 'Do not use Statement Desk to send messages that harass, threaten or mislead anyone. We may suspend sending for accounts that receive abuse complaints.', 'The MSME notice in reminders summarises the law to help you; it is not legal advice.']],
    ['Availability and changes', 'We work to keep Statement Desk available and secure but cannot promise it will never be interrupted. We may improve or change features; we will tell you before removing anything you pay for.'],
    ['Suspension and closing', 'We may suspend an account that breaks these terms or puts other users at risk. You can delete your account at any time from your account page.'],
    ['Liability', 'Statement Desk is provided as is. As far as the law allows, we are not liable for indirect or consequential losses, and our total liability for any claim is limited to the amount you paid us in the 12 months before it.'],
    ['Law', 'These terms are governed by the laws of India, and the courts of India have jurisdiction.'],
    ['Contact', () => P('Questions about these terms: ', mailLink(), '.')],
  ] }),
};
const P = (...parts) => h('p', null, ...parts);
function mailLink() { const m = G.me?.contactEmail || ''; return h('a', { href: 'mailto:' + m }, m); }
// Public, no-login sample of the desk. Fake data, nothing is saved or sent.
function pageDemo() {
  const L = 100; // rupees → paise
  const books = [['Bhatia Logistics', 223000, 95, 2], ['Kiran Textiles', 178500, 41, 3], ['Anand Exports', 145000, 0, 1], ['Mehta Foods', 128500, 3, 2], ['Sharma Traders', 118000, 52, 3], ['Nova Retail LLP', 59200, 37, 2], ['Kapoor & Sons', 24000, 18, 1], ['Green Leaf Café', 9800, 18, 1]]
    .map(([name, o, daysLate, open], i) => ({ id: i, name, outstanding: o * L, overdue: daysLate ? o * L : 0, daysLate, open }));
  const sum = k => books.reduce((t, b) => t + b[k], 0);
  const tile = (label, v, sub) => h('div', null, h('span', { class: 'small muted' }, label), h('span', { class: 'v' }, v), h('span', { class: 'tiny faint' }, sub));
  const pickBox = h('section', { class: 'panel stack dm-pick', 'aria-live': 'polite' });
  const pick = b => pickBox.replaceChildren(
    h('div', { class: 'spread' }, h('h2', null, b.name), h('span', { class: 'pill' + (b.daysLate > 60 ? ' bad' : '') }, b.daysLate ? `${b.daysLate} days late` : 'Not due yet')),
    h('p', { class: 'muted', style: 'margin:0' }, `${rs(b.outstanding)} across ${b.open} invoice${b.open === 1 ? '' : 's'}. ` + (b.daysLate > 45 ? 'Past 45 days, so you can claim MSME interest on this.' : 'No interest claim yet.')),
    h('div', { class: 'row' },
      h('button', { class: 'btn primary sm', type: 'button', onclick: () => toast('In your account this emails the statement with a UPI pay button. Here, nothing is sent.') }, 'Email statement'),
      h('button', { class: 'btn sm', type: 'button', onclick: () => toast('In your account this logs the promise and pauses reminders until that date.') }, 'Log a promise')));
  pick(books[0]);
  const page = h('div', { class: 'lp' },
    lpNav([h('a', { href: '#/' }, 'Product'), h('a', { href: '#/demo', 'aria-current': 'page' }, 'Demo')]),
    h('main', { class: 'lp-doc' }, h('div', { class: 'lp-wrap stack dm' },
      h('header', { class: 'lp-doc-head' }, h('p', { class: 'lp-eyebrow' }, 'Live demo'), h('h1', null, 'Try the desk. No sign-up.'), h('p', { class: 'lp-lead' }, 'Sample customers and amounts. Click a bubble to open a customer. Nothing here is saved or emailed.')),
      h('div', { class: 'statbar', role: 'group', 'aria-label': 'Totals' },
        tile('Outstanding', rs(sum('outstanding')), `${books.length} customers`), tile('Overdue', rs(sum('overdue')), `${books.filter(b => b.overdue).length} customers late`),
        tile('Promised', '1', 'payment promise'), tile('Collected this month', rs(95600 * L), 'recorded payments')),
      moneyMap(books, () => '#/demo', pick), pickBox,
      h('div', { class: 'lp-cta', style: 'justify-content:flex-start' }, h('a', { class: 'lp-btn solid lg', href: '#/signup' }, 'Start free with your own invoices', h('span', { class: 'lp-arr', 'aria-hidden': 'true' }, '→')), h('a', { class: 'lp-btn line lg', href: '#/' }, 'Back to the product')))),
    lpFoot());
  lpInit(page);
  document.title = 'Live demo · ' + G.appName;
  root.replaceChildren(page);
}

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
// The landing's playful bits: draggable hero cards, the scroll story, the interest calculator.
function lpPlay(page) {
  if (matchMedia('(hover: hover)').matches) page.querySelectorAll('.lp-float .fl').forEach(el => {
    let x0 = 0, y0 = 0, ox = 0, oy = 0, on = false;
    el.addEventListener('pointerdown', e => { on = true; x0 = e.clientX - ox; y0 = e.clientY - oy; el.setPointerCapture(e.pointerId); el.classList.add('drag'); });
    el.addEventListener('pointermove', e => { if (!on) return; ox = e.clientX - x0; oy = e.clientY - y0; el.style.setProperty('--dx', ox + 'px'); el.style.setProperty('--dy', oy + 'px'); });
    const end = () => { on = false; el.classList.remove('drag'); };
    el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
  });
  const st = page.querySelector('.st');
  if (st) { const io = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) st.dataset.step = e.target.dataset.i; }), { rootMargin: '-45% 0px -45% 0px' }); st.querySelectorAll('.st-steps li').forEach(li => io.observe(li)); }
  const pl = page.querySelector('.pl');
  if (pl) {
    const [a, d] = pl.querySelectorAll('input'), out = pl.querySelector('.pl-out');
    const upd = () => {
      const months = (+d.value - 45) / 30, r = 3 * 5.5 / 1200; // 3x the RBI bank rate, compounded monthly (same as the statements)
      out.textContent = '₹' + Math.round(+a.value * 1e5 * (Math.pow(1 + r, months) - 1)).toLocaleString('en-IN');
      pl.querySelector('.pl-av').textContent = '₹' + a.value + ' lakh'; pl.querySelector('.pl-dv').textContent = d.value + ' days';
      for (const i of [a, d]) i.style.setProperty('--p', ((i.value - i.min) / (i.max - i.min) * 100) + '%');
    };
    pl.addEventListener('input', upd); upd();
  }
}
function lpInit(page) {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  // One theme for landing, sign-in and the app: the same 'theme' key and the same OS default.
  page.dataset.theme = isDark() ? 'dark' : 'light';
  page.querySelector('.lp-theme').addEventListener('click', () => { toggleTheme(); page.dataset.theme = isDark() ? 'dark' : 'light'; });
  const nav = page.querySelector('.lp-nav'), heroCta = page.querySelector('.lp-hero .lp-cta'), final = page.querySelector('.lp-final'), sticky = page.querySelector('.lp-sticky');
  const onScroll = () => {
    if (!page.isConnected) return removeEventListener('scroll', onScroll);
    nav.classList.toggle('stuck', scrollY > 8);
    sticky?.classList.toggle('show', heroCta.getBoundingClientRect().bottom < 0 && final.getBoundingClientRect().top > innerHeight);
  };
  addEventListener('scroll', onScroll, { passive: true });
  page.addEventListener('pointermove', e => {
    const c = e.target.closest?.('.lp-card,.lp-plan,.lp-box,.lp-step'); if (!c) return;
    const b = c.getBoundingClientRect(); c.style.setProperty('--mx', e.clientX - b.left + 'px'); c.style.setProperty('--my', e.clientY - b.top + 'px');
  }, { passive: true });

  if (!sticky) return; // policy pages share the header and theme, not the landing motion
  // Hero: floating cards drift with the pointer; the reminder card works through today's list.
  const stage = page.querySelector('.lp-stage'), who = page.querySelector('.fl-who'), what = page.querySelector('.fl-what'), rem = page.querySelector('.fl-rem');
  const REM = [['Nova Retail LLP', '₹86,500 · due in 3 days'], ['Acme Traders', '₹31,800 · due today'], ['Sharma Traders', '₹1,18,000 · 12 days late'], ['Bright Dental', '₹42,000 · 7 days late']];
  let n = 0;
  const push = () => { const [a, b] = REM[++n % REM.length]; rem.classList.remove('swap'); void rem.offsetWidth; rem.classList.add('swap'); who.textContent = a; what.textContent = b; };
  // The collections screen: numbers roll in, a late customer gets a reminder, then pays.
  const shot = page.querySelector('.lp-demo .lp-shot'), table = shot.querySelector('.lp-table'), month = shot.querySelector('.lp-month');
  const nums = [...shot.querySelectorAll('.lp-stats strong')], rows = [...shot.querySelectorAll('.lp-tr')];
  const fmt = [v => '₹' + Math.round(v).toLocaleString('en-IN'), v => Math.round(v) + '%', v => String(Math.round(v))], cur = [0, 0, 0];
  const roll = to => {
    const from = [...cur], t0 = performance.now();
    const tick = t => { const p = Math.min((t - t0) / 900, 1), e = 1 - (1 - p) ** 3; nums.forEach((el, i) => { cur[i] = from[i] + (to[i] - from[i]) * e; el.textContent = fmt[i](cur[i]); }); if (p < 1 && page.isConnected) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  };
  rows.forEach((r, i) => r.style.setProperty('--i', i));
  const orig = rows.map(r => [r.querySelector('.lp-c').className, r.querySelector('.lp-c').textContent]);
  const chip = (i, cls, text) => { const c = rows[i].querySelector('.lp-c'); c.className = 'lp-c ' + cls; c.textContent = text; void c.offsetWidth; c.classList.add('flip'); };

  if (reduce) return nums.forEach((el, i) => { el.textContent = fmt[i]([482300, 94, 2][i]); });

  const els = [...page.querySelectorAll('.lp-sec .lp-eyebrow,.lp-sec h2,.lp-sec .lp-lead,.lp-card,.bt,.lp-step,.lp-plan,.lp-box,.lp-q,.lp-final .lp-wrap > *')];
  els.forEach(el => { el.classList.add('rv'); el.style.setProperty('--d', Math.min([...el.parentNode.children].indexOf(el), 6) * 70 + 'ms'); });
  const io = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }), { rootMargin: '0px 0px -8% 0px' });
  requestAnimationFrame(() => els.forEach(el => io.observe(el)));

  stage.addEventListener('pointermove', e => { const b = stage.getBoundingClientRect(); stage.style.setProperty('--px', ((e.clientX - b.left) / b.width - .5).toFixed(3)); stage.style.setProperty('--py', ((e.clientY - b.top) / b.height - .5).toFixed(3)); }, { passive: true });
  stage.addEventListener('pointerleave', () => { stage.style.setProperty('--px', 0); stage.style.setProperty('--py', 0); });
  const timer = setInterval(() => { if (!page.isConnected) return clearInterval(timer); if (!document.hidden) push(); }, 2800);

  const wait = ms => new Promise(r => setTimeout(r, ms));
  let visible = false, running = false;
  const story = async () => {
    roll([482300, 94, 2]); await wait(1800);
    chip(1, 'lp-c-s', 'Reminder sent'); await wait(1800);
    chip(1, 'lp-c-p', 'Paid via UPI'); rows[1].classList.add('paid'); roll([364300, 96, 1]); month.textContent = '₹4.3 lakh collected'; await wait(1800);
    chip(3, 'lp-c-s', 'Reminder sent'); await wait(1500);
    chip(0, 'lp-c-s', 'Statement opened'); await wait(3000);
    table.classList.add('reset'); await wait(300);
    rows.forEach((r, i) => { r.classList.remove('paid'); const c = r.querySelector('.lp-c'); [c.className, c.textContent] = orig[i]; });
    month.textContent = '₹3.1 lakh collected'; table.classList.remove('reset');
  };
  const loop = async () => { running = true; while (visible && page.isConnected) await story(); running = false; };
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; if (visible) shot.classList.add('go'); if (visible && !running) loop(); }, { threshold: 0.35 }).observe(shot);
}

/* ================================================================ operator console */
async function pageOps() {
  let d;
  try { d = await api('GET', '/api/ops/overview'); }
  catch (e) { return h('div', { class: 'panel' }, h('h2', null, 'Operator console'), h('p', { class: 'muted' }, e.message), e.code === 'mfa_required' ? h('a', { class: 'btn', href: '#/account' }, 'Set up two-step sign-in') : null); }
  const t = d.totals;
  const tile = (label, v) => h('div', { class: 'panel', style: 'display:grid; gap:4px' }, h('span', { class: 'eyebrow' }, label), h('span', { class: 'num', style: 'font-size:1.4rem' }, v));
  return h('div', { class: 'stack' }, h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Operator console'), h('p', { class: 'small muted', style: 'margin:4px 0 0' }, 'Account-level data only. Customer names and invoices are not shown here.'))),
    h('div', { class: 'plans' }, tile('MRR (active subscriptions)', inr(t.mrrInr)), tile('Workspaces', `${t.workspaces} · ${t.byPlan.pro} Pro · ${t.byPlan.firm} Firm`), tile('Users', `${t.users} · ${t.signups30d} new in 30 days`), tile('Active users, 7 days', t.activeUsers7d)),
    h('div', { class: 'tbl-wrap' }, h('table', { style: 'min-width:760px' }, h('thead', null, h('tr', null, ['Workspace', 'Owner', 'Plan', 'Members', 'Books', 'Created', ''].map(x => h('th', null, x)))),
      h('tbody', null, d.workspaces.map(w => h('tr', null, h('td', null, h('strong', null, w.name), h('div', { class: 'tiny faint' }, w.kind)), h('td', { class: 'small' }, w.ownerEmail || '–'),
        h('td', null, h('span', { class: 'pill' + (w.plan === 'free' ? '' : ' good') }, w.plan), w.status ? h('span', { class: 'tiny faint' }, ' ' + w.status) : null), h('td', { class: 'num' }, w.members), h('td', { class: 'num' }, w.books), h('td', { class: 'small muted' }, fmtDay(w.createdAt)),
        h('td', null, h('button', { class: 'btn sm ' + (w.suspended ? '' : 'danger'), onclick: async () => { await api('POST', `/api/ops/workspaces/${w.id}/suspend`, { suspended: !w.suspended }); toast(w.suspended ? 'Reinstated.' : 'Suspended.'); route(); } }, w.suspended ? 'Reinstate' : 'Suspend'))))))));
}

route();
})();
