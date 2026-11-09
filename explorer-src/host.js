/* Connects the in-browser statement explorer to the hosted product.
   Loads and saves a book's classification rules; reports only counts (never amounts or descriptions). */
(() => {
  'use strict';
  const qs = new URLSearchParams(location.search);
  const wid = qs.get('w'), bid = qs.get('b');
  window.BTE_PDF_URL = '/vendor/pdf.min.mjs';
  window.BTE_PDF_WORKER_URL = '/vendor/pdf.worker.min.mjs';
  let csrf = '', version = 0, pending = null, timer = null, saving = false, indicator = null;

  const topbar = document.body.appendChild(Object.assign(document.createElement('i'), { className: 'topbar' }));
  let barN = 0;
  async function api(method, url, body) {
    barN++; topbar.className = 'topbar on';
    try { return await apiRaw(method, url, body); } finally { if (--barN === 0) { topbar.className = 'topbar end'; setTimeout(() => { if (!barN) topbar.className = 'topbar'; }, 300); } }
  }
  async function apiRaw(method, url, body) {
    const res = await fetch(url, { method, credentials: 'same-origin', headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(csrf ? { 'x-csrf-token': csrf } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) { location.href = '/#/login'; throw new Error('Sign in to continue.'); }
    if (!res.ok) { const e = new Error(data.error || 'Request failed.'); e.code = data.code; throw e; }
    return data;
  }
  const show = (text, bad) => { if (!indicator) return; indicator.textContent = text; indicator.dataset.bad = bad ? '1' : ''; };
  async function flush() {
    if (!pending) return;
    if (saving) { timer = setTimeout(flush, 300); return; }
    const doc = pending; pending = null; saving = true; show('Saving rules…');
    try { version = (await api('PUT', `/api/w/${wid}/books/${bid}/rules`, { version, doc })).version; show('Rules saved to this book'); }
    catch (e) { show(e.code === 'conflict' ? 'Someone else changed the rules. Reload the page to get their changes.' : 'Rules not saved: ' + e.message, true); }
    finally { saving = false; }
  }
  function bar(book) {
    const wrap = document.querySelector('.wrap');
    const el = document.createElement('div');
    el.className = 'hostbar';
    const back = document.createElement('a'); back.href = `/#/w/${wid}/books/${bid}`; back.textContent = '← Back to ' + book.name;
    indicator = document.createElement('span'); indicator.className = 'hostbar-status'; indicator.setAttribute('role', 'status');
    el.append(back, indicator);
    wrap.prepend(el);
    document.title = book.name + ' · Statement explorer';
    const h1 = document.querySelector('.mast h1'); if (h1) h1.textContent = book.name;
    const eb = document.querySelector('.mast .eyebrow'); if (eb) eb.textContent = 'Statement explorer';
    const help = document.querySelector('details.help'); if (help) help.remove();
    const rulesP = document.querySelector('#settings .rules-list')?.previousElementSibling;
    if (rulesP) rulesP.textContent = 'Rules are saved to this book and shared with everyone who can open it. They apply to every future statement you load here. Statements themselves are never uploaded.';
    const privacy = document.querySelector('.privacy'); if (privacy) privacy.textContent = 'Statements are read inside your browser and never uploaded. The last one stays in this browser until you press Reset or sign out.';
  }
  window.BTE_HOST = {
    key: `${wid}/${bid}`, // where this browser keeps the book's last statement (IndexedDB, never sent)
    async load() {
      if (!wid || !bid) throw new Error('This link is missing the book. Open it from the book page.');
      const me = await api('GET', '/api/me');
      if (!me.user) { location.href = '/#/login'; throw new Error('Sign in to continue.'); }
      csrf = me.csrf;
      const [b, r] = await Promise.all([api('GET', `/api/w/${wid}/books/${bid}`), api('GET', `/api/w/${wid}/books/${bid}/rules`)]);
      version = r.version;
      bar(b.book);
      show(r.canEdit ? 'Rules are saved to this book automatically' : 'View only: your role cannot change rules');
      return { doc: r.doc, canEdit: r.canEdit, lastOpened: b.lastOpened };
    },
    save(doc) { pending = JSON.parse(JSON.stringify(doc)); clearTimeout(timer); timer = setTimeout(flush, 500); },
    log(type, rows, format, month) {
      api('POST', `/api/w/${wid}/books/${bid}/events`, { type, rows, format, ...(month ? { month } : {}) })
        .then(r => { if (r.status === 'in_review') show('Autopilot moved ' + month + ' to In review'); }).catch(() => {});
    },
  };
})();
