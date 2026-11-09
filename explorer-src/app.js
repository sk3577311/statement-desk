(() => {
'use strict';

/* ---------------------------------------------------------------- constants */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const PAISE = 100;
const BANDS = [
  { label: 'Under ₹100',             short: '< ₹100',      min: 0,          max: 100 * PAISE },
  { label: '₹100 to under ₹1,000',   short: '₹100–999',    min: 100 * PAISE, max: 1000 * PAISE },
  { label: '₹1,000 to under ₹10,000', short: '₹1K–9.9K',   min: 1000 * PAISE, max: 10000 * PAISE },
  { label: '₹10,000 to under ₹50,000', short: '₹10K–49.9K', min: 10000 * PAISE, max: 50000 * PAISE },
  { label: '₹50,000 and above',      short: '≥ ₹50K',      min: 50000 * PAISE, max: Infinity },
];
const bandOf = p => { for (let i = 0; i < BANDS.length; i++) if (p >= BANDS[i].min && p < BANDS[i].max) return i; return -1; };

const CATS = {
  purchase: { label: 'Purchases & consumption', spend: true },
  atm:      { label: 'ATM / cash withdrawal', spend: true },
  fees:     { label: 'Bank charges & fees', spend: true },
  transfer: { label: 'Transfer between own accounts', spend: false },
  wallet:   { label: 'Wallet load', spend: false },
  ccbill:   { label: 'Credit card bill payment', spend: false },
  income:   { label: 'Salary & other income', spend: false },
  interest: { label: 'Bank interest', spend: false },
  refund:   { label: 'Refund / reimbursement', spend: false },
  unknown:  { label: 'Unclassified', spend: true },
};
const CAT_ORDER = ['purchase', 'atm', 'fees', 'transfer', 'wallet', 'ccbill', 'income', 'interest', 'refund', 'unknown'];

// Ordered: first match wins. dir: D = debits only, C = credits only, * = either.
const RULES = [
  { cat: 'atm', dir: 'D', re: /\bATM\b|\bATW\b|\bNWD\b|\bEAW\b|CASH\s*(WDL|WITHDRAWAL|WD)\b/ },
  { cat: 'ccbill', dir: 'D', re: /CREDIT\s?CARD|\bCC\s?(BILL|PAYMENT|PMT|PAY)\b|CARD\s?(BILL|DUES)|\bCRED\b|CREDCLUB|CRED\.CLUB/ },
  { cat: 'wallet', dir: 'D', re: /WALLET|ADD\s?MONEY|MOBIKWIK|FREECHARGE|OLA\s?MONEY|AMAZON\s?PAY\s?(BALANCE|LOAD|TOP)/ },
  { cat: 'interest', dir: 'C', re: /INTEREST|\bINT\.?\s?(PD|PAID|CR|CREDIT|COLL)\b|\bSB\s?INT\b|INT\.PD/ },
  { cat: 'income', dir: 'C', re: /SALARY|\bSAL\b|PAYROLL|STIPEND|\bBONUS\b/ },
  { cat: 'refund', dir: 'C', re: /REFUND|REVERSAL|\bREV\b|CASHBACK|REIMB|CHARGEBACK|\bRETURN/ },
  { cat: 'fees', dir: 'D', re: /\bCHARGES?\b|\bCHGS?\b|\bFEES?\b|\bGST\b|SMS\s?ALERT|\bAMC\b|PENALTY|ANNUAL FEE/ },
  { cat: 'transfer', dir: '*', re: /\bSELF\b|OWN\s?A\/?C|OWN ACCOUNT|\bSWEEP|FIXED DEPOSIT|RECURRING DEPOSIT|\bFD\s?(BOOK|CREAT|OPEN)/ },
  { cat: 'purchase', dir: 'D', re: /\bPOS\b|\bECOM\b|PURCHASE|SWIGGY|ZOMATO|AMAZON|FLIPKART|MYNTRA|BLINKIT|ZEPTO|BIGBASKET|INSTAMART|\bUBER\b|\bOLA\b|RAPIDO|IRCTC|NETFLIX|SPOTIFY|HOTSTAR|YOUTUBE|\bJIO\b|AIRTEL|ELECTRICITY|BESCOM|DMART|BOOKMYSHOW|MAKEMYTRIP|STARBUCKS|DOMINOS|MCDONALD|NYKAA|AJIO|PHARM|APOLLO|MEDPLUS|PETROL|\bFUEL\b|HPCL|BPCL|IOCL|FASTAG|RECHARGE|BILL\s?PAY|BBPS/ },
];

const NOISE = new Set('UPI DR CR NEFT IMPS RTGS POS ECOM TRF TRANSFER TO FROM BY PAYMENT PAYMENTS PAY PAID TXN TRAN REF REFNO P2A P2M P2P MB IB INB NA NULL SENT USING VIA MOB MOBILE BANKING ACH NACH ECS INFT IFT DEBIT CREDIT REQ COLLECT REQUEST FT OTHER OTHERS UPIINTENT VPS IPS PCD MPS BIL ONL INR RS NO FOR THE OF AND ON AT IN A/C AC ACCT'.split(' '));
const BANKCODE = /^(SBIN|HDFC|ICIC|UTIB|KKBK|PUNB|BARB|YESB|IDFB|INDB|CNRB|UBIN|BKID|IOBA|FDRL|SIBL|KARB|RATN|AUBL|PYTM|AIRP|JIOP|CITI|SCBL|HSBC|DBSS|IDIB|MAHB|CBIN|UCBA|PSIB|ESFB|FINO|NSPB|JAKA|TMBL|CIUB|KVBL|DLXB|BDBL|IBKL|SVCB|COSB|ABHY|AXIS|ICICI|SBI|KOTAK)$/;

const ROLE_SYNS = {
  date: ['date', 'txn date', 'transaction date', 'tran date', 'trans date', 'posting date', 'post date', 'book date', 'dt', 'value date'],
  desc: ['particulars', 'description', 'narration', 'transaction details', 'details', 'remarks', 'transaction remarks', 'transaction description', 'narrative', 'transaction particulars'],
  name: ['readable name', 'readable', 'readable transaction name', 'payee', 'merchant', 'simplified name', 'clean name', 'payee name', 'name'],
  credit: ['credit', 'credits', 'credit amount', 'credit amt', 'deposit', 'deposits', 'deposit amount', 'deposit amt', 'cr', 'cr amount', 'money in', 'paid in'],
  debit: ['debit', 'debits', 'debit amount', 'debit amt', 'withdrawal', 'withdrawals', 'withdrawal amount', 'withdrawal amt', 'dr', 'dr amount', 'money out', 'paid out'],
  balance: ['balance', 'closing balance', 'running balance', 'available balance', 'balance amount', 'bal'],
  amount: ['amount', 'transaction amount', 'txn amount', 'amt'],
  type: ['type', 'dr/cr', 'cr/dr', 'debit/credit', 'txn type', 'transaction type', 'dr / cr', 'cr / dr'],
};
const ROLE_CONTAINS = [
  ['credit', /deposit|credit/], ['debit', /withdraw|debit/], ['balance', /balance/],
  ['desc', /narration|particular|description|remark/], ['name', /readable/], ['date', /date/],
];

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
const MON_LABEL = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const FMT = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = p => (p < 0 ? '−₹' : '₹') + FMT.format(Math.abs(p) / PAISE);
const plain = p => p ? FMT.format(p / PAISE) : '';
const compact = p => {
  const r = Math.abs(p) / PAISE, s = p < 0 ? '−' : '';
  if (r >= 1e7) return s + '₹' + (r / 1e7).toFixed(r >= 1e8 ? 0 : 1) + 'Cr';
  if (r >= 1e5) return s + '₹' + (r / 1e5).toFixed(r >= 1e6 ? 0 : 1) + 'L';
  if (r >= 1e3) return s + '₹' + (r / 1e3).toFixed(r >= 1e4 ? 0 : 1) + 'K';
  return s + '₹' + Math.round(r);
};
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ---------------------------------------------------------------- storage */
const STORE_KEY = 'bte.v1';
function loadStore() {
  try { const v = JSON.parse(localStorage.getItem(STORE_KEY) || '{}'); return { nameRules: v.nameRules || {}, overrides: v.overrides || {}, selfKw: v.selfKw || '', tally: v.tally || null }; }
  catch { return { nameRules: {}, overrides: {}, selfKw: '' }; }
}
// When the explorer runs inside the hosted product, window.BTE_HOST stores rules on the server instead of in this browser.
const host = () => window.BTE_HOST || null;
let READONLY = false;
function saveStore() {
  // Per-entry overrides are keyed by date, amount and description, so they never leave the browser in hosted mode.
  if (host()) { if (!READONLY) host().save({ nameRules: store.nameRules, overrides: {}, selfKw: store.selfKw, ...(store.tally && { tally: store.tally }) }); return; }
  try { localStorage.setItem(STORE_KEY, JSON.stringify(store)); } catch { /* storage unavailable: keep in memory */ }
}
let store = host() ? { nameRules: {}, overrides: {}, selfKw: '' } : loadStore();

/* ---------------------------------------------------------------- parsing helpers */
function normHeader(h) {
  return String(h ?? '').toLowerCase().replace(/\(.*?\)/g, ' ').replace(/₹|\binr\b|\brs\b\.?/g, ' ')
    .replace(/[^a-z0-9/ ]+/g, ' ').replace(/\s+/g, ' ').trim();
}
function roleOf(h) {
  const n = normHeader(h);
  if (!n) return null;
  for (const [role, syns] of Object.entries(ROLE_SYNS)) if (syns.includes(n)) return role;
  for (const [role, re] of ROLE_CONTAINS) if (re.test(n)) return role;
  return null;
}
function mapHeader(row) {
  const m = {}; const dates = [];
  row.forEach((h, i) => {
    const role = roleOf(h);
    if (!role) return;
    if (role === 'date') { dates.push({ i, value: normHeader(h) === 'value date' }); return; }
    if (m[role] === undefined) m[role] = i;
  });
  if (dates.length) m.date = (dates.find(d => !d.value) || dates[0]).i;
  return m;
}
const headerScore = m => (m.date !== undefined ? 3 : 0) + ['desc', 'credit', 'debit', 'balance', 'amount', 'name'].filter(k => m[k] !== undefined).length;
const isTxnHeader = m => m.date !== undefined && (m.credit !== undefined || m.debit !== undefined || m.amount !== undefined);

function parseAmount(v) {
  if (v == null) return null;
  if (typeof v === 'number') return isFinite(v) ? { p: Math.round(v * PAISE), mark: '' } : null;
  let s = String(v).trim();
  if (!s) return null;
  let neg = false, mark = '';
  const mm = s.match(/\s*\b(cr|dr)\.?\s*$/i);
  if (mm) { mark = mm[1].toUpperCase(); s = s.slice(0, mm.index); }
  s = s.replace(/₹|\brs\.?|\binr\b/gi, '').replace(/[,\s]/g, '');
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  if (s === '' || /^-+$/.test(s)) return null;
  if (s.endsWith('-')) { neg = !neg; s = s.slice(0, -1); }
  if (s.startsWith('-')) { neg = !neg; s = s.slice(1); } else if (s.startsWith('+')) s = s.slice(1);
  if (!/^(\d+\.?\d*|\.\d+)$/.test(s)) return { p: NaN, mark };
  const p = Math.round(parseFloat(s) * PAISE);
  return { p: neg ? -p : p, mark };
}

function mkDate(y, m, d) {
  if (y < 100) y += y < 70 ? 2000 : 1900;
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCMonth() !== m - 1) return null;
  return { y, m, d, ord: y * 10000 + m * 100 + d, iso: `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`, label: `${String(d).padStart(2, '0')} ${MON_LABEL[m - 1]} ${y}` };
}
// order: 'dmy' (Indian default) or 'mdy', decided per column
function parseDate(v, order = 'dmy') {
  if (v == null || v === '') return null;
  if (typeof v === 'number') {
    if (v < 20000 || v > 80000 || !window.XLSX) return null;
    const c = XLSX.SSF.parse_date_code(v);
    return c ? mkDate(c.y, c.m, c.d) : null;
  }
  if (v instanceof Date && !isNaN(v)) return mkDate(v.getFullYear(), v.getMonth() + 1, v.getDate());
  const s = String(v).trim();
  let m;
  if ((m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/))) return mkDate(+m[1], +m[2], +m[3]);
  if ((m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})\b/))) return order === 'mdy' ? mkDate(+m[3], +m[1], +m[2]) : mkDate(+m[3], +m[2], +m[1]);
  if ((m = s.match(/^(\d{1,2})[\s\-/.]*([A-Za-z]{3,9})[\s\-/.,]*(\d{2,4})\b/))) { const mo = MONTHS[m[2].toLowerCase().slice(0, m[2].length > 3 && m[2].toLowerCase().startsWith('sept') ? 4 : 3)]; return mo ? mkDate(+m[3], mo, +m[1]) : null; }
  if ((m = s.match(/^([A-Za-z]{3,9})[\s\-/.]*(\d{1,2}),?[\s\-/.]*(\d{2,4})\b/))) { const mo = MONTHS[m[1].toLowerCase().slice(0, 3)]; return mo ? mkDate(+m[3], mo, +m[2]) : null; }
  return null;
}
function detectDateOrder(values) {
  let dmy = 0, mdy = 0;
  for (const v of values) {
    if (typeof v !== 'string') continue;
    const m = v.trim().match(/^(\d{1,2})[-/.](\d{1,2})[-/.]\d{2,4}/);
    if (!m) continue;
    if (+m[1] > 12) dmy++; else if (+m[2] > 12) mdy++;
  }
  return mdy > dmy ? 'mdy' : 'dmy';
}

function titleCase(s) {
  if (/[a-z]/.test(s)) return s; // already mixed case: leave it as the bank wrote it
  return s.toLowerCase().replace(/\b([a-z])/g, c => c.toUpperCase());
}
// Pull the merchant or recipient out of a bank narration without inventing anything.
function simplifyName(desc) {
  const raw = String(desc || '').trim();
  if (!raw) return '';
  const junkWord = w => !w || w.includes('@') || /^[\d.,:]+$/.test(w) || /[X*]{3,}/i.test(w) || /^[A-Z]{4}0[A-Z0-9]{6}$/i.test(w)
    || (w.replace(/\D/g, '').length / w.length > 0.4 && w.length > 5) || BANKCODE.test(w.toUpperCase());
  const tokens = raw.split(/[/|:;*~]+|\s+-\s+|-(?=\S)/);
  for (const tok of tokens) {
    let words = tok.trim().split(/\s+/).filter(w => !junkWord(w));
    while (words.length && NOISE.has(words[0].toUpperCase().replace(/[^A-Z/]/g, ''))) words.shift();
    while (words.length && NOISE.has(words[words.length - 1].toUpperCase().replace(/[^A-Z/]/g, ''))) words.pop();
    const out = words.join(' ').replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9.)]+$/g, '');
    if ((out.match(/[A-Za-z]/g) || []).length >= 3 && !BANKCODE.test(out.toUpperCase())) return titleCase(out).slice(0, 48);
  }
  return raw.slice(0, 48);
}

/* ---------------------------------------------------------------- workbook → table candidates */
function sheetToRows(ws) {
  return XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null, blankrows: false });
}
function findTable(rows) {
  let best = null;
  const limit = Math.min(rows.length, 60);
  for (let r = 0; r < limit; r++) {
    const row = rows[r]; if (!row || !row.length) continue;
    const m = mapHeader(row);
    if (!isTxnHeader(m)) continue;
    const sc = headerScore(m);
    if (!best || sc > best.score) best = { headerRow: r, map: m, score: sc };
  }
  return best;
}

/* ---------------------------------------------------------------- rows → transactions */
function buildDataset(rows, table, meta) {
  const { headerRow, map } = table;
  const body = rows.slice(headerRow + 1);
  const order = detectDateOrder(body.map(r => r && r[map.date]));
  const issues = { skipped: [], both: 0, negativeCol: 0 };
  let openingStated = null, closingStated = null;
  const txns = [];
  const cell = (r, k) => (map[k] === undefined ? null : r[map[k]]);
  body.forEach((r, idx) => {
    if (!r || r.every(v => v == null || String(v).trim() === '')) return;
    const srcRow = headerRow + idx + 2; // 1-based spreadsheet row
    const rawDate = cell(r, 'date');
    const desc = String(cell(r, 'desc') ?? '').replace(/\s+/g, ' ').trim();
    const nameCol = String(cell(r, 'name') ?? '').trim();
    let cr = parseAmount(cell(r, 'credit')), dr = parseAmount(cell(r, 'debit'));
    const amt = parseAmount(cell(r, 'amount')), bal = parseAmount(cell(r, 'balance'));
    if (map.amount !== undefined && map.credit === undefined && map.debit === undefined && amt && !isNaN(amt.p)) {
      const t = String(cell(r, 'type') ?? '').trim().toUpperCase();
      const isCr = t ? /^C/.test(t) : (amt.mark ? amt.mark === 'CR' : amt.p > 0);
      cr = isCr ? { p: Math.abs(amt.p) } : null; dr = isCr ? null : { p: Math.abs(amt.p) };
    }
    const text = (desc + ' ' + (typeof rawDate === 'string' ? rawDate : '')).toLowerCase();
    const balP = bal && !isNaN(bal.p) ? (bal.mark === 'DR' ? -Math.abs(bal.p) : bal.p) : null;
    const date = parseDate(rawDate, order);
    const crP0 = cr && !isNaN(cr.p) ? cr.p : 0, drP0 = dr && !isNaN(dr.p) ? dr.p : 0;
    if (/opening balance|balance b\/?f|brought forward/.test(text) && !crP0 && !drP0) { if (balP != null) openingStated = balP; return; }
    if (/closing balance|balance c\/?f|carried forward/.test(text) && !crP0 && !drP0) { if (balP != null) closingStated = balP; return; }
    if (!date) {
      if (crP0 || drP0) issues.skipped.push({ row: srcRow, reason: 'date could not be read', value: rawDate });
      return;
    }
    if ((cr && isNaN(cr.p)) || (dr && isNaN(dr.p))) { issues.skipped.push({ row: srcRow, reason: 'amount is not a number', value: cell(r, cr && isNaN(cr.p) ? 'credit' : 'debit') }); return; }
    if (!crP0 && !drP0) { issues.skipped.push({ row: srcRow, reason: 'no credit or debit amount', value: desc.slice(0, 40) }); return; }
    const flags = [];
    if (crP0 < 0 || drP0 < 0) { issues.negativeCol++; }
    const crP = Math.abs(crP0), drP = Math.abs(drP0);
    if (crP && drP) { flags.push('both'); issues.both++; }
    txns.push({ srcRow, date, desc, nameCol, crP, drP, balP, flags });
  });

  // Orientation: statements are often newest-first. Use the balance chain to decide, else the dates.
  const fwd = chainMatches(txns), rev = chainMatches(txns.slice().reverse());
  let reversed = false;
  if (rev > fwd || (rev === fwd && txns.length > 1 && txns[0].date.ord > txns[txns.length - 1].date.ord)) { txns.reverse(); reversed = true; }
  let resorted = false;
  for (let i = 1; i < txns.length; i++) if (txns[i].date.ord < txns[i - 1].date.ord) { resorted = true; break; }
  if (resorted) txns.sort((a, b) => a.date.ord - b.date.ord); // Array.sort is stable

  // Balance chain check
  let breaks = 0, checked = 0;
  for (let i = 0; i < txns.length; i++) {
    const t = txns[i];
    const prev = i === 0 ? openingStated : txns[i - 1].balP;
    if (t.balP == null || prev == null) continue;
    checked++;
    const expected = prev + t.crP - t.drP;
    if (expected !== t.balP) { t.flags.push('chain'); t.chainDiff = t.balP - expected; breaks++; }
  }

  const first = txns[0], last = txns[txns.length - 1];
  let opening = null, openingSrc = '';
  if (openingStated != null) { opening = openingStated; openingSrc = 'Stated in the statement'; }
  else if (first && first.balP != null) { opening = first.balP - first.crP + first.drP; openingSrc = 'Worked back from the first entry’s balance'; }
  let closing = null, closingSrc = '';
  if (closingStated != null) { closing = closingStated; closingSrc = 'Stated in the statement'; }
  else if (last && last.balP != null) { closing = last.balP; closingSrc = 'Balance after the last entry'; }

  txns.forEach((t, i) => {
    t.id = i;
    t.dir = t.crP > t.drP ? 'C' : 'D';
    t.amtP = Math.abs(t.crP - t.drP);
    t.band = bandOf(t.amtP);
    t.key = `${t.date.iso}|${t.crP}|${t.drP}|${t.desc.toUpperCase().replace(/\s+/g, ' ')}`;
  });
  // make keys unique for repeated identical entries on the same day
  const seen = {};
  txns.forEach(t => { const n = (seen[t.key] = (seen[t.key] || 0) + 1); if (n > 1) t.key += '#' + n; });

  return { ...meta, txns, issues, opening, openingSrc, closing, closingSrc, breaks, checked, reversed, resorted, dateOrder: order, map };
}
function chainMatches(list) {
  let n = 0;
  for (let i = 1; i < list.length; i++) {
    const a = list[i - 1], b = list[i];
    if (a.balP != null && b.balP != null && a.balP + (b.crP || 0) - (b.drP || 0) === b.balP) n++;
  }
  return n;
}

/* ---------------------------------------------------------------- classification */
function selfKeywords() { return store.selfKw.split(',').map(s => s.trim().toUpperCase()).filter(s => s.length >= 3); }
function classify(t) {
  const ov = store.overrides[t.key];
  if (ov && CATS[ov]) return { cat: ov, src: 'manual' };
  const nr = store.nameRules[t.name.toLowerCase()];
  if (nr && CATS[nr]) return { cat: nr, src: 'rule' };
  const hay = (t.desc + ' ' + t.nameCol).toUpperCase();
  for (const kw of selfKeywords()) if (hay.includes(kw)) return { cat: 'transfer', src: 'auto' };
  for (const r of RULES) {
    if (r.dir !== '*' && r.dir !== t.dir) continue;
    if (r.re.test(hay)) return { cat: r.cat, src: 'auto' };
  }
  return { cat: 'unknown', src: 'auto' };
}
function applyNames(ds) {
  const atm = RULES.find(r => r.cat === 'atm').re, intr = RULES.find(r => r.cat === 'interest').re;
  for (const t of ds.txns) {
    const up = t.desc.toUpperCase();
    t.name = t.nameCol || (t.dir === 'D' && atm.test(up) ? 'ATM withdrawal' : t.dir === 'C' && intr.test(up) ? 'Interest credit' : simplifyName(t.desc)) || '(no description)';
  }
  reclassify(ds);
}
function reclassify(ds) {
  for (const t of ds.txns) { const c = classify(t); t.cat = c.cat; t.catSrc = c.src; t.conf = null; }
  autopilot(ds);
  for (const t of ds.txns) {
    t.search = [t.name, t.desc, t.date.iso, t.date.label, `${String(t.date.d).padStart(2, '0')}/${String(t.date.m).padStart(2, '0')}/${t.date.y}`,
      `${String(t.date.d).padStart(2, '0')}-${String(t.date.m).padStart(2, '0')}-${t.date.y}`, (t.amtP / PAISE).toFixed(2), FMT.format(t.amtP / PAISE), CATS[t.cat].label].join(' ').toLowerCase();
  }
}


/* ---------------------------------------------------------------- on-device AI (Autopilot)
   Everything below runs in this browser. Nothing it reads or works out is sent anywhere. */
const CAT_DIR = Object.fromEntries(RULES.map(r => [r.cat, r.dir]));
const words = s => [...new Set(String(s).toUpperCase().split(/[^A-Z]+/).filter(w => w.length >= 3 && !NOISE.has(w)))];
// Naive Bayes over narration words. It learns from this book's saved merchant rules and from every entry in this
// statement that a rule already placed, then labels what the rules could not.
// ponytail: bag-of-words NB, good at merchant-name variants; swap for a small on-device embedding model if that stops being enough.
function trainModel(ds) {
  const m = { n: 0, cats: {}, vocab: new Set() };
  const add = (ws, cat, w) => { const c = m.cats[cat] ||= { n: 0, total: 0, t: {} }; m.n += w; c.n += w; for (const x of ws) { c.t[x] = (c.t[x] || 0) + w; c.total += w; m.vocab.add(x); } };
  for (const [name, cat] of Object.entries(store.nameRules)) if (CATS[cat] && cat !== 'unknown') add(words(name), cat, 3);
  for (const t of ds.txns) if (t.cat !== 'unknown') add([...words(t.name + ' ' + t.desc), 'DIR_' + t.dir], t.cat, 1);
  return m;
}
function predict(m, t) {
  const own = new Set(words(t.name)), ws = [...new Set([...own, ...words(t.desc)]), 'DIR_' + t.dir], V = m.vocab.size + 1;
  const scores = [];
  for (const [cat, c] of Object.entries(m.cats)) {
    if (CAT_DIR[cat] && CAT_DIR[cat] !== '*' && CAT_DIR[cat] !== t.dir) continue;
    let lp = Math.log(c.n / m.n), hits = 0;
    for (const x of ws) { const k = c.t[x] || 0; if (k && own.has(x)) hits++; lp += Math.log((k + 1) / (c.total + V)); }
    scores.push({ cat, lp, hits });
  }
  if (!scores.length) return null;
  const top = Math.max(...scores.map(x => x.lp)), z = scores.reduce((s, x) => s + Math.exp(x.lp - top), 0);
  const best = scores.find(x => x.lp === top), conf = 1 / z;
  return best.hits && conf >= 0.6 ? { cat: best.cat, conf } : null; // no shared merchant-name word = no evidence, so no guess
}
const median = a => { const b = a.slice().sort((x, y) => x - y), i = b.length >> 1; return b.length % 2 ? b[i] : (b[i - 1] + b[i]) / 2; };
function autopilot(ds) {
  const m = trainModel(ds);
  ds.ai = { suggested: 0, watch: [] };
  if (m.n) for (const t of ds.txns) {
    if (t.cat !== 'unknown') continue;
    const p = predict(m, t);
    if (p) { t.cat = p.cat; t.catSrc = 'ai'; t.conf = p.conf; ds.ai.suggested++; }
  }
  // Things a reviewer should look at. Kept separate from parsing flags so filters behave as before.
  const W = ds.ai.watch, seen = new Map();
  for (const t of ds.txns) {
    if (t.amtP < 500 * PAISE) continue;
    const k = t.dir + '|' + t.amtP + '|' + t.name.toLowerCase(), prev = seen.get(k);
    if (prev && t.date.ord - prev.date.ord <= 2) W.push({ t, kind: 'dup', text: `Possible duplicate of the ${prev.date.label} entry` });
    seen.set(k, t);
  }
  const spend = ds.txns.filter(t => t.drP && CATS[t.cat].spend), debits = spend.map(t => t.drP); // transfers and card bills are big by nature
  if (debits.length >= 8) {
    const med = median(debits), mad = median(debits.map(x => Math.abs(x - med))) * 1.4826 || med;
    spend.filter(t => t.drP >= 10000 * PAISE && t.drP > med + 8 * mad).sort((a, b) => b.drP - a.drP).slice(0, 5)
      .forEach(t => W.push({ t, kind: 'big', text: `About ${Math.round(t.drP / med)}× a typical debit` }));
  }
  ds.txns.filter(t => t.crP >= 50000 * PAISE && t.cat === 'unknown').forEach(t => W.push({ t, kind: 'credit', text: 'Large credit with no known source' }));
  return ds.ai;
}
function reviewNotes(ds) {
  const n = ds.txns.length, unk = ds.txns.filter(t => t.cat === 'unknown').length;
  const totCr = ds.txns.reduce((s, t) => s + t.crP, 0), totDr = ds.txns.reduce((s, t) => s + t.drP, 0);
  const rec = ds.opening == null || ds.closing == null ? 'Reconciliation not possible (no balance column).'
    : ds.closing === ds.opening + totCr - totDr ? 'Balances reconcile.' : `Balances do NOT reconcile (difference ${money(ds.closing - (ds.opening + totCr - totDr))}).`;
  const by = {};
  ds.txns.filter(t => t.drP && CATS[t.cat].spend).forEach(t => { const b = by[t.name] ||= { p: 0, n: 0 }; b.p += t.drP; b.n++; });
  const top = Object.entries(by).sort((a, b) => b[1].p - a[1].p).slice(0, 5).map(([k, v]) => `${k} ${money(v.p)} (${v.n})`);
  const w = ds.ai.watch, cnt = k => w.filter(x => x.kind === k).length;
  const lines = [
    `Review notes: ${ds.fileName || 'statement'}${n ? `, ${ds.txns[0].date.label} – ${ds.txns[n - 1].date.label}` : ''}`,
    `• ${n} transactions; ${n ? Math.round((n - unk) / n * 100) : 0}% classified automatically${ds.ai.suggested ? ` (${ds.ai.suggested} by on-device AI)` : ''}.`,
    `• ${rec}${ds.breaks ? ` Balance chain breaks at ${ds.breaks} entr${ds.breaks === 1 ? 'y' : 'ies'}.` : ''}`,
    `• Credits ${money(totCr)}, debits ${money(totDr)}.`,
    top.length ? `• Top spending: ${top.join('; ')}.` : '',
    w.length ? `• Needs a look: ${[cnt('dup') && `${cnt('dup')} possible duplicate(s)`, cnt('big') && `${cnt('big')} unusually large debit(s)`, cnt('credit') && `${cnt('credit')} large unexplained credit(s)`].filter(Boolean).join(', ')}.` : '• Nothing unusual found.',
    unk ? `• ${unk} entr${unk === 1 ? 'y' : 'ies'} still unclassified.` : '',
  ];
  return lines.filter(Boolean).join('\n');
}
function renderAutopilot() {
  const ds = S.ds, el = $('#autopilot'); if (!ds || !el) return;
  const n = ds.txns.length, unk = ds.txns.filter(t => t.cat === 'unknown').length, ai = ds.ai, auto = n ? Math.round((n - unk) / n * 100) : 0;
  const kindLbl = { dup: 'Duplicate?', big: 'Unusual', credit: 'Unexplained' };
  el.innerHTML = `<div class="ap-head"><div><span class="ap-badge"><span class="ap-spark" aria-hidden="true"></span>Autopilot</span>
      <h2>${auto}% sorted automatically</h2>
      <p class="small muted">On-device AI learns from this book’s rules and labels the rest. It runs in your browser; nothing is uploaded.</p></div>
    <div class="ap-meter" role="img" aria-label="${auto}% classified"><span style="width:${auto}%"></span></div></div>
    <div class="ap-grid">
      <div class="ap-card"><b>${ai.suggested}</b><span>AI suggestion${ai.suggested === 1 ? '' : 's'}</span>
        ${ai.suggested && !READONLY ? `<button class="btn sm primary" data-act="ai-accept">Accept and remember</button>` : ''}
        ${ai.suggested ? `<button class="btn sm ghost" data-act="ai-show">Show them</button>` : ''}</div>
      <div class="ap-card"><b>${ai.watch.length}</b><span>Thing${ai.watch.length === 1 ? '' : 's'} to check</span></div>
      <div class="ap-card"><b>${unk}</b><span>Still unclassified</span>${unk ? `<button class="btn sm ghost" data-act="ai-unk">Show them</button>` : ''}</div>
      <div class="ap-card"><b>Notes</b><span>Review summary, written for you</span><button class="btn sm" data-act="ai-notes">Copy review notes</button></div>
    </div>
    ${ai.watch.length ? `<ul class="ap-watch">${ai.watch.slice(0, 8).map(x => `<li><span class="ap-k ${x.kind}">${kindLbl[x.kind]}</span><span class="num">${x.t.date.label}</span><b>${esc(x.t.name)}</b><span class="num">${money(x.t.amtP)}</span><span class="small muted">${esc(x.text)}</span><button class="btn sm ghost" data-act="ai-find" data-id="${x.t.id}">Find</button></li>`).join('')}</ul>` : ''}`;
}

/* ---------------------------------------------------------------- PDF extraction */
let pdfReady = null;
// pdf.js: hosted → same-origin module files and a real worker (allowed by the CSP); offline file → embedded code via blob: URLs.
function ensurePdf() {
  if (window.pdfjsLib) return Promise.resolve();
  if (pdfReady) return pdfReady;
  pdfReady = (async () => {
    const inlineLib = document.getElementById('lib-pdf'), inlineWorker = document.getElementById('lib-pdfworker');
    let lib;
    if (inlineLib && inlineWorker) {
      // Browsers will not start a worker for a page opened from disk (file://), so the worker code runs on the
      // main thread: importing it sets globalThis.pdfjsWorker, which pdf.js then uses instead of a Worker.
      const blobUrl = code => URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
      await import(blobUrl(inlineWorker.textContent));
      lib = await import(blobUrl(inlineLib.textContent));
    } else {
      lib = await import(window.BTE_PDF_URL);
      lib.GlobalWorkerOptions.workerSrc = window.BTE_PDF_WORKER_URL;
    }
    if (!lib || !lib.getDocument) throw new Error('The PDF reader did not load.');
    window.pdfjsLib = lib;
  })();
  pdfReady.catch(() => { pdfReady = null; });
  return pdfReady;
}
const AMT_RE = /^-?(?:\d{1,3}(?:,\d{2,3})+|\d+)\.\d{2}(?:\s?(?:Cr|Dr|CR|DR)\.?)?$/;
const DATE_START = /^(\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|\d{4}-\d{2}-\d{2}|\d{1,2}[\s-][A-Za-z]{3,9}[\s-,]*\d{2,4})/;
async function pdfToRows(buf, password) {
  await ensurePdf();
  let doc;
  try { doc = await pdfjsLib.getDocument({ data: new Uint8Array(buf), password: password || undefined, isEvalSupported: false }).promise; }
  catch (e) {
    if (e && e.name === 'PasswordException') {
      const err = new Error(e.code === 2 ? 'That password did not open the PDF. Check it and try again.' : 'This PDF is password-protected. Enter the statement password below, then click Upload & Process File again.');
      err.needPassword = true; throw err;
    }
    throw new Error('The PDF could not be opened. It may be damaged or not a real PDF.');
  }
  const lines = [];
  for (let pn = 1; pn <= doc.numPages; pn++) {
    const page = await doc.getPage(pn);
    const tc = await page.getTextContent();
    const items = tc.items.filter(it => it.str && it.str.trim()).map(it => ({ s: it.str.trim(), x: it.transform[4], y: it.transform[5], w: it.width }));
    items.sort((a, b) => b.y - a.y || a.x - b.x);
    for (const it of items) {
      const ln = lines.length && lines[lines.length - 1].page === pn && Math.abs(lines[lines.length - 1].y - it.y) <= 2.5 ? lines[lines.length - 1] : null;
      if (ln) ln.items.push(it); else lines.push({ page: pn, y: it.y, items: [it] });
    }
  }
  if (!lines.length) throw new Error('This PDF has no readable text. It is probably a scanned image. Download the Excel or CSV statement from net banking instead.');
  lines.forEach(l => { l.items.sort((a, b) => a.x - b.x); l.text = l.items.map(i => i.s).join(' '); });

  // Column positions from the header line, if there is one
  let cols = null;
  for (const l of lines) {
    const t = l.text.toLowerCase();
    if (!/date/.test(t)) continue;
    const pick = re => { const it = l.items.find(i => re.test(i.s.toLowerCase())); return it ? it.x + it.w : null; };
    const c = { debit: pick(/withdraw|debit|^dr\b/), credit: pick(/deposit|credit|^cr\b/), balance: pick(/balance/) };
    if ((c.debit != null || c.credit != null) && c.balance != null) { cols = c; break; }
  }
  const header = ['Date', 'Particulars', 'Debit', 'Credit', 'Balance'];
  const rows = [header];
  let cur = null, prevBal = null, opening = null, closing = null, guessed = 0;
  const isHeaderLine = t => /date/i.test(t) && /balance/i.test(t) && /(withdraw|debit|deposit|credit)/i.test(t);
  const isFooter = t => /^page\s*\d|statement of|generated on|this is a (computer|system)|^\*+|customer care|registered office|abbreviations/i.test(t);
  for (const l of lines) {
    const t = l.text;
    if (isHeaderLine(t)) { cur = null; continue; }
    const amts = l.items.filter(i => AMT_RE.test(i.s));
    const dm = t.match(DATE_START);
    if (/opening balance|balance b\/?f|brought forward/i.test(t) && amts.length) { opening = parseAmount(amts[amts.length - 1].s).p; prevBal = opening; cur = null; continue; }
    if (/closing balance|balance c\/?f|carried forward/i.test(t) && amts.length && !dm) { closing = parseAmount(amts[amts.length - 1].s).p; cur = null; continue; }
    if (dm && amts.length) {
      let debit = null, credit = null, balance = null;
      if (cols) {
        for (const a of amts) {
          const right = a.x + a.w;
          const cands = [['debit', cols.debit], ['credit', cols.credit], ['balance', cols.balance]].filter(c => c[1] != null);
          cands.sort((p, q) => Math.abs(right - p[1]) - Math.abs(right - q[1]));
          const v = parseAmount(a.s);
          if (cands[0][0] === 'balance') balance = v.mark === 'DR' ? -v.p : v.p;
          else if (cands[0][0] === 'debit') debit = Math.abs(v.p); else credit = Math.abs(v.p);
        }
      } else {
        const b = parseAmount(amts[amts.length - 1].s); balance = b.mark === 'DR' ? -b.p : b.p;
        if (amts.length >= 2) {
          const v = parseAmount(amts[amts.length - 2].s);
          if (v.mark === 'CR') credit = Math.abs(v.p); else if (v.mark === 'DR') debit = Math.abs(v.p);
          else if (prevBal != null) { if (balance - prevBal >= 0) credit = Math.abs(v.p); else debit = Math.abs(v.p); }
          else { debit = Math.abs(v.p); guessed++; }
        }
      }
      // description: everything that is not the leading date(s) or an amount
      const amtSet = new Set(amts);
      let desc = l.items.filter(i => !amtSet.has(i)).map(i => i.s).join(' ').slice(dm[0].length);
      desc = desc.replace(/(^|\s)\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}(?=\s|$)/g, ' ').replace(/\s+/g, ' ').trim();
      cur = [dm[0], desc, debit != null ? debit / PAISE : null, credit != null ? credit / PAISE : null, balance != null ? balance / PAISE : null];
      rows.push(cur);
      if (balance != null) prevBal = balance;
      continue;
    }
    if (cur && !amts.length && !dm && !isFooter(t) && t.length < 140) {
      // continuation of a wrapped narration; drop a trailing value date if the bank prints it here
      cur[1] = (cur[1] + ' ' + t).trim();
      continue;
    }
    if (isFooter(t)) cur = null;
  }
  if (opening != null) rows.splice(1, 0, ['', 'Opening Balance', null, null, opening / PAISE]);
  if (closing != null) rows.push(['', 'Closing Balance', null, null, closing / PAISE]);
  if (rows.length < 2) throw new Error('No transaction rows were found in this PDF. Its layout may not be supported. Download the Excel or CSV statement instead.');
  return { rows, pages: doc.numPages, columnsFound: !!cols, guessed };
}

/* ---------------------------------------------------------------- file processing */
async function readFile(file, opts = {}) {
  const name = file.name || 'file';
  const ext = (name.match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase() || '';
  if (!file.size) throw new Error(`“${name}” is empty.`);
  const buf = await file.arrayBuffer();
  const head = new Uint8Array(buf.slice(0, 5));
  const isPdf = ext === 'pdf' || (head[0] === 0x25 && head[1] === 0x50 && head[2] === 0x44 && head[3] === 0x46);
  if (isPdf) {
    const pdf = await pdfToRows(buf, opts.password);
    const table = findTable(pdf.rows);
    const ds = buildDataset(pdf.rows, table, { fileName: name, kind: 'pdf', sheets: [], sheet: null, pdfInfo: pdf });
    if (!ds.txns.length) throw new Error('No transaction rows were found in this PDF. Download the Excel or CSV statement instead.');
    return ds;
  }
  if (!['xlsx', 'xls', 'xlsm', 'csv', 'txt', ''].includes(ext)) throw new Error(`“.${ext}” files are not supported. Choose an Excel (.xlsx, .xls), CSV or PDF statement.`);
  const sig = new Uint8Array(buf.slice(0, 1024));
  const isZip = sig[0] === 0x50 && sig[1] === 0x4B, isOle = sig[0] === 0xD0 && sig[1] === 0xCF && sig[2] === 0x11 && sig[3] === 0xE0;
  const textLike = sig.length && Array.from(sig).filter(c => c === 9 || c === 10 || c === 13 || (c >= 32 && c < 127) || c >= 128).length / sig.length > 0.95;
  if ((ext === 'xlsx' || ext === 'xlsm') && !isZip) throw new Error(`“${name}” is not a valid Excel file. It may be damaged, or it is a different file renamed to .${ext}. Open it in Excel and save it again as .xlsx, or download the statement again.`);
  if (ext === 'xls' && !isOle && !isZip && !textLike) throw new Error(`“${name}” is not a valid Excel file. It may be damaged. Download the statement again, or save it as .xlsx or .csv.`);
  if ((ext === 'csv' || ext === 'txt') && !textLike) throw new Error(`“${name}” does not contain text, so it is not a CSV file. Choose the statement exported as CSV or Excel.`);
  let wb;
  try {
    if (ext === 'csv' || ext === 'txt') {
      let text = new TextDecoder('utf-8').decode(buf);
      if (text.includes('\uFFFD')) text = new TextDecoder('windows-1252').decode(buf);
      wb = XLSX.read(text.replace(/^﻿/, ''), { type: 'string', raw: true });
    } else {
      wb = XLSX.read(new Uint8Array(buf), { type: 'array', cellDates: false });
    }
  } catch (e) {
    throw new Error(`“${name}” could not be read as a spreadsheet. It may be damaged, password-protected, or saved in another format. Open it in Excel and save it again as .xlsx or .csv.`);
  }
  const sheets = wb.SheetNames.map(sn => {
    const rows = sheetToRows(wb.Sheets[sn]);
    const table = findTable(rows);
    let count = 0;
    if (table) { try { count = buildDataset(rows, table, {}).txns.length; } catch { count = 0; } }
    return { name: sn, rows, table, count };
  });
  const usable = sheets.filter(s => s.table && s.count > 0);
  if (!usable.length) {
    const any = sheets.find(s => s.rows.length);
    if (!any) throw new Error(`“${name}” has no data in it.`);
    throw new Error(`No transaction table was found in “${name}”. It needs a Date column and at least one of Credit, Debit or Amount (Deposit and Withdrawal also work). Columns seen: ${(any.rows.find(r => r && r.some(v => v != null)) || []).filter(v => v != null).slice(0, 8).map(v => `“${v}”`).join(', ') || 'none'}.`);
  }
  let chosen = usable.reduce((a, b) => (b.count > a.count ? b : a));
  if (opts.sheet) chosen = sheets.find(s => s.name === opts.sheet && s.table) || chosen;
  const ds = buildDataset(chosen.rows, chosen.table, { fileName: name, kind: ext === 'csv' || ext === 'txt' ? 'csv' : 'excel', sheets: sheets.map(s => ({ name: s.name, count: s.count })), sheet: chosen.name });
  if (!ds.txns.length) throw new Error(`The sheet “${chosen.name}” has a header row but no readable transactions under it.`);
  return ds;
}

/* ---------------------------------------------------------------- state */
const S = {
  ds: null, sample: false, file: null,
  dir: 'all', basis: 'txn', cat: 'all', q: '', band: null, spendOnly: true, issuesOnly: false,
  sort: { key: 'date', asc: true }, page: 0, pageSize: 50, trendPeriod: 'day',
};
const charts = {};

function eligible(t) {
  if (S.dir !== 'all' && t.dir !== S.dir) return false;
  if (S.basis === 'dr' && !t.drP) return false;
  if (S.basis === 'cr' && !t.crP) return false;
  if (S.cat !== 'all' && t.cat !== S.cat) return false;
  if (S.issuesOnly && !t.flags.length) return false;
  if (S.aiOnly && t.catSrc !== 'ai') return false;
  if (S.q) { const parts = S.q.toLowerCase().split(/\s+/).filter(Boolean); if (!parts.every(p => t.search.includes(p))) return false; }
  return true;
}
const basisAmt = t => (S.basis === 'dr' ? t.drP : S.basis === 'cr' ? t.crP : t.amtP);
const basisBand = t => bandOf(basisAmt(t));
function baseSet() { return S.ds ? S.ds.txns.filter(eligible) : []; }
function tableSet() { const b = baseSet(); return S.band == null ? b : b.filter(t => basisBand(t) === S.band); }
const isSpend = t => t.drP > 0 && (!S.spendOnly || CATS[t.cat].spend);

/* ---------------------------------------------------------------- rendering */
function css(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }
function chartBase() {
  Chart.defaults.color = css('--ink-2');
  Chart.defaults.borderColor = css('--line-2');
  Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
  Chart.defaults.font.size = 12;
}

function renderAll() {
  if (!S.ds) return;
  renderPeriod(); renderAlerts(); renderTiles(); renderCatOptions();
  renderBands(); renderTable(); renderInsights(); renderTypeTable(); renderAutopilot();
}
function renderPeriod() {
  const t = S.ds.txns, el = $('#period');
  el.hidden = !t.length;
  if (t.length) el.textContent = `${t[0].date.label} – ${t[t.length - 1].date.label}`;
}
function renderAlerts() {
  const ds = S.ds, out = [];
  const totCr = ds.txns.reduce((s, t) => s + t.crP, 0), totDr = ds.txns.reduce((s, t) => s + t.drP, 0);
  if (ds.opening != null && ds.closing != null) {
    const diff = ds.closing - (ds.opening + totCr - totDr);
    if (diff === 0) out.push(['ok', `<b>Balances reconcile.</b> Opening ${money(ds.opening)} + credits ${money(totCr)} − debits ${money(totDr)} = closing ${money(ds.closing)}.`]);
    else out.push(['warn', `<b>Balances do not reconcile.</b> Opening ${money(ds.opening)} + credits ${money(totCr)} − debits ${money(totDr)} = ${money(ds.opening + totCr - totDr)}, but the closing balance is ${money(ds.closing)}. Difference: <span class="num">${money(diff)}</span>. Figures below are shown as imported, not adjusted.`]);
  } else {
    out.push(['warn', `<b>Reconciliation not possible.</b> ${ds.opening == null ? 'No opening balance' : 'No closing balance'} could be found in the file (no Balance column, or it is empty). Totals are shown as imported.`]);
  }
  if (ds.breaks) out.push(['warn', `<b>Balance chain breaks at ${ds.breaks} of ${ds.checked} entries.</b> At these rows the balance does not equal the previous balance plus credit minus debit, which usually means a missing or misread row.<div class="actions"><button class="btn sm" data-act="show-issues">Show those rows</button></div>`]);
  else if (ds.checked) out.push(['ok', `<b>Balance chain intact:</b> all ${ds.checked} entries with a balance follow from the one before.`]);
  if (ds.issues.both) out.push(['warn', `<b>${ds.issues.both} row(s) have both a credit and a debit.</b> Each is counted once, using the net amount, and marked “both”.`]);
  if (ds.issues.skipped.length) {
    const sample = ds.issues.skipped.slice(0, 4).map(s => `row ${s.row} (${esc(s.reason)}${s.value != null && s.value !== '' ? ': “' + esc(String(s.value).slice(0, 30)) + '”' : ''})`).join('; ');
    out.push(['warn', `<b>${ds.issues.skipped.length} row(s) were not imported.</b> ${sample}${ds.issues.skipped.length > 4 ? '; …' : ''}`]);
  }
  if (ds.issues.negativeCol) out.push(['info', `${ds.issues.negativeCol} amount(s) in the Credit or Debit columns were negative and were read as positive values in that column.`]);
  if (ds.kind === 'pdf') out.push([ds.breaks ? 'warn' : 'info', `<b>Read from a PDF (${ds.pdfInfo.pages} page${ds.pdfInfo.pages > 1 ? 's' : ''}).</b> ${ds.pdfInfo.columnsFound ? 'Debit and credit columns were located from the header.' : 'No column header was found, so credit or debit was worked out from the balance change.'}${ds.pdfInfo.guessed ? ` ${ds.pdfInfo.guessed} entry direction(s) could not be determined and were assumed to be debits.` : ''} Check the reconciliation above before relying on these figures.`]);
  if (ds.reversed) out.push(['info', 'The file lists the newest entries first. They were put in date order for the balance checks.']);
  if (ds.openingSrc && ds.openingSrc.startsWith('Worked')) out.push(['info', 'The file has no opening-balance row, so the opening balance is worked back from the first entry: its balance, minus its credit, plus its debit.']);
  $('#alerts').innerHTML = out.map(([k, h]) => `<div class="alert ${k}"><span class="dot"></span><div>${h}</div></div>`).join('');
}
function renderTiles() {
  const ds = S.ds;
  const cr = ds.txns.reduce((s, t) => s + t.crP, 0), dr = ds.txns.reduce((s, t) => s + t.drP, 0), net = cr - dr;
  const tile = (label, v, sub, cls = '') => `<div class="tile"><span class="eyebrow">${label}</span><span class="v ${cls}">${v}</span><span class="s">${sub}</span></div>`;
  $('#tiles').innerHTML = [
    tile('Opening balance', ds.opening == null ? 'Not available' : money(ds.opening), ds.opening == null ? 'Not in the file' : ds.openingSrc),
    tile('Closing balance', ds.closing == null ? 'Not available' : money(ds.closing), ds.closing == null ? 'Not in the file' : ds.closingSrc),
    tile('Total credits', money(cr), `${ds.txns.filter(t => t.crP).length} entries`, 'cr'),
    tile('Total debits', money(dr), `${ds.txns.filter(t => t.drP).length} entries`, 'dr'),
    tile('Net cash flow', (net > 0 ? '+' : '') + money(net), 'Credits − debits', net >= 0 ? 'cr' : 'dr'),
    tile('Transactions', ds.txns.length.toLocaleString('en-IN'), esc(ds.sheet ? `Sheet “${ds.sheet}”` : ds.kind.toUpperCase())),
  ].join('');
}
function renderCatOptions() {
  const sel = $('#cat'), present = new Set(S.ds.txns.map(t => t.cat));
  if (S.cat !== 'all' && !present.has(S.cat)) S.cat = 'all';
  sel.innerHTML = `<option value="all">All types</option>` + CAT_ORDER.filter(c => present.has(c)).map(c => `<option value="${c}">${CATS[c].label}</option>`).join('');
  sel.value = S.cat;
}

function bandStats(set) {
  const st = BANDS.map(() => ({ count: 0, cr: 0, dr: 0 }));
  for (const t of set) { const b = basisBand(t); if (b < 0) continue; st[b].count++; st[b].cr += t.crP; st[b].dr += t.drP; }
  return st;
}
function bandColors() { return BANDS.map((_, i) => css(`--band-${i}`)); }
function renderBands() {
  const set = baseSet(), st = bandStats(set);
  const basisLabel = { txn: 'transaction amount', dr: 'debit amount', cr: 'credit amount' }[S.basis];
  $('#bands-note').textContent = `${set.length.toLocaleString('en-IN')} transactions, grouped by ${basisLabel}. Click a bar or row to filter the table; click it again to clear.`;
  const colors = bandColors(), accent = css('--accent');
  const bg = colors.map((c, i) => (S.band == null || S.band === i ? c : c + '55'));
  chartBase();
  const data = { labels: BANDS.map(b => b.short), datasets: [{ data: st.map(s => s.count), backgroundColor: bg, borderColor: colors.map((c, i) => (S.band === i ? accent : c)), borderWidth: colors.map((_, i) => (S.band === i ? 2 : 0)), borderRadius: 4, maxBarThickness: 64 }] };
  if (charts.band) { charts.band.data = data; charts.band.update(); }
  else {
    charts.band = new Chart($('#band-chart'), {
      type: 'bar', data,
      options: {
        responsive: true, maintainAspectRatio: false, animation: { duration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 300 },
        interaction: { mode: 'index', intersect: false },
        plugins: { legend: { display: false }, tooltip: { callbacks: { title: it => BANDS[it[0].dataIndex].label, label: it => ` ${it.raw} transaction${it.raw === 1 ? '' : 's'}` } } },
        scales: { y: { beginAtZero: true, ticks: { precision: 0 }, title: { display: true, text: 'Transactions' } }, x: { grid: { display: false } } },
        onClick: (e, els) => { const pts = charts.band.getElementsAtEventForMode(e, 'index', { intersect: false }, true); if (pts.length) toggleBand(pts[0].index); },
        onHover: (e, els) => { e.native.target.style.cursor = els.length ? 'pointer' : 'default'; },
      },
    });
  }
  const tb = $('#band-tbl tbody');
  tb.innerHTML = st.map((s, i) => `<tr data-band="${i}" tabindex="0" role="button" aria-pressed="${S.band === i}" class="${S.band === i ? 'on' : ''}">
    <td><span class="swatch" style="background:${colors[i]}"></span>${BANDS[i].label}</td><td class="r num">${s.count}</td><td class="r num cr">${s.cr ? money(s.cr) : '–'}</td><td class="r num dr">${s.dr ? money(s.dr) : '–'}</td></tr>`).join('');
  const tot = st.reduce((a, s) => ({ count: a.count + s.count, cr: a.cr + s.cr, dr: a.dr + s.dr }), { count: 0, cr: 0, dr: 0 });
  $('#band-tbl tfoot').innerHTML = `<tr><td>Total</td><td class="r num">${tot.count}</td><td class="r num">${money(tot.cr)}</td><td class="r num">${money(tot.dr)}</td></tr>`;
  const slot = $('#sel-chip-slot');
  slot.innerHTML = S.band == null ? '' : `<span class="sel-chip">Showing <b>${BANDS[S.band].label}</b> · ${st[S.band].count} transaction${st[S.band].count === 1 ? '' : 's'} <button data-act="clear-band">Clear</button></span>`;
}
function toggleBand(i) { S.band = S.band === i ? null : i; S.page = 0; renderBands(); renderTable(); renderInsights(); }

function sortVal(t, k) {
  switch (k) { case 'date': return t.date.ord * 100000 + t.id; case 'name': return t.name.toLowerCase(); case 'cr': return t.crP; case 'dr': return t.drP; case 'amt': return basisAmt(t); case 'bal': return t.balP ?? -Infinity; }
}
function renderTable() {
  const set = tableSet().slice();
  const { key, asc } = S.sort;
  set.sort((a, b) => { const x = sortVal(a, key), y = sortVal(b, key); return (x < y ? -1 : x > y ? 1 : a.id - b.id) * (asc ? 1 : -1); });
  $$('#tx-tbl th button').forEach(b => { b.querySelector('span').textContent = b.dataset.sort === key ? (asc ? '▲' : '▼') : ''; b.closest('th').setAttribute('aria-sort', b.dataset.sort === key ? (asc ? 'ascending' : 'descending') : 'none'); });
  const cr = set.reduce((s, t) => s + t.crP, 0), dr = set.reduce((s, t) => s + t.drP, 0);
  const filtersOn = S.band != null || S.dir !== 'all' || S.basis !== 'txn' || S.cat !== 'all' || S.q || S.issuesOnly || S.aiOnly;
  $('#tx-totals').innerHTML = `<span><b class="num">${set.length.toLocaleString('en-IN')}</b> ${filtersOn ? 'matching' : ''} transaction${set.length === 1 ? '' : 's'}</span><span>Credits <b class="num cr">${money(cr)}</b></span><span>Debits <b class="num dr">${money(dr)}</b></span><span>Net <b class="num">${money(cr - dr)}</b></span>${filtersOn ? '<button class="btn sm ghost" data-act="clear-all">Clear all filters</button>' : ''}`;
  const size = S.pageSize || set.length || 1, pages = Math.max(1, Math.ceil(set.length / size));
  if (S.page >= pages) S.page = pages - 1;
  const rows = set.slice(S.page * size, S.page * size + size);
  const opts = c => CAT_ORDER.map(k => `<option value="${k}"${k === c ? ' selected' : ''}>${CATS[k].label}</option>`).join('');
  const flagLbl = { both: 'both', chain: 'balance break' };
  $('#tx-tbl tbody').innerHTML = rows.length ? rows.map(t => `<tr class="${t.flags.length ? 'flagged' : ''}" data-id="${t.id}">
    <td class="date">${t.date.label}</td>
    <td class="name">${esc(t.name)}${t.flags.map(f => `<span class="flag" title="${f === 'chain' ? 'Balance differs from expected by ' + money(t.chainDiff) : 'Row has both a credit and a debit'}">${flagLbl[f]}</span>`).join('')}</td>
    <td class="desc">${esc(t.desc)}</td>
    <td><select class="cat-sel ${t.catSrc === 'ai' ? 'ai' : t.catSrc !== 'auto' ? 'manual' : ''}" data-id="${t.id}"${READONLY ? ' disabled' : ''} aria-label="Type for ${esc(t.name)}"${t.catSrc === 'ai' ? ` title="Suggested by on-device AI, ${Math.round(t.conf * 100)}% sure"` : ''}>${opts(t.cat)}</select>${t.catSrc === 'ai' ? `<span class="ai-tag" title="Suggested by on-device AI">AI ${Math.round(t.conf * 100)}%</span>` : ''}</td>
    <td class="r num cr">${plain(t.crP)}</td><td class="r num dr">${plain(t.drP)}</td>
    <td class="r num">${plain(basisAmt(t))}</td><td class="r num">${t.balP == null ? '' : FMT.format(t.balP / PAISE)}</td></tr>`).join('')
    : `<tr><td colspan="8" class="empty">No transactions match these filters.</td></tr>`;
  $('#pager').innerHTML = pages > 1 ? `<button class="btn sm" data-act="prev" ${S.page === 0 ? 'disabled' : ''}>Previous</button><span class="small muted">Page ${S.page + 1} of ${pages}</span><button class="btn sm" data-act="next" ${S.page >= pages - 1 ? 'disabled' : ''}>Next</button>` : '';
}

function weekKey(d) { // Monday-start week
  const t = new Date(Date.UTC(d.y, d.m - 1, d.d)); const wd = (t.getUTCDay() + 6) % 7; t.setUTCDate(t.getUTCDate() - wd);
  return mkDate(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}
function eachDay(a, b) {
  const out = []; const t = new Date(Date.UTC(a.y, a.m - 1, a.d)), end = Date.UTC(b.y, b.m - 1, b.d);
  while (t.getTime() <= end && out.length < 1200) { out.push(mkDate(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate())); t.setUTCDate(t.getUTCDate() + 1); }
  return out;
}
function upsertChart(id, cfg) {
  if (charts[id]) { charts[id].data = cfg.data; if (cfg.options) Object.assign(charts[id].options, cfg.options); charts[id].update(); return charts[id]; }
  charts[id] = new Chart(document.getElementById(id), cfg); return charts[id];
}
function renderInsights() {
  chartBase();
  const set = tableSet(), all = S.ds.txns;
  const accent = css('--accent'), debit = css('--debit'), credit = css('--credit'), grid = css('--line-2');
  const span = all.length ? [all[0].date, all[all.length - 1].date] : null;
  const weekly = S.trendPeriod === 'week';
  // Spending trend
  const spend = set.filter(isSpend);
  $('#trend-h').textContent = S.spendOnly ? 'Spending trend' : 'Debits trend';
  let labels = [], vals = [];
  if (span) {
    const buckets = new Map();
    const keys = weekly ? [...new Set(eachDay(span[0], span[1]).map(d => weekKey(d).iso))] : eachDay(span[0], span[1]).map(d => d.iso);
    keys.forEach(k => buckets.set(k, 0));
    for (const t of spend) { const k = weekly ? weekKey(t.date).iso : t.date.iso; buckets.set(k, (buckets.get(k) || 0) + t.drP); }
    labels = [...buckets.keys()].map(k => { const [y, m, d] = k.split('-').map(Number); return (weekly ? 'Wk of ' : '') + `${d} ${MON_LABEL[m - 1]}`; });
    vals = [...buckets.values()].map(v => v / PAISE);
  }
  const yMoney = { beginAtZero: true, ticks: { callback: v => compact(v * PAISE) }, grid: { color: grid } };
  upsertChart('trend-chart', { type: 'bar', data: { labels, datasets: [{ data: vals, backgroundColor: debit, borderRadius: 0, maxBarThickness: 28 }] },
    options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false }, tooltip: { callbacks: { label: it => ' ' + money(Math.round(it.raw * PAISE)) } } }, scales: { y: yMoney, x: { grid: { display: false }, ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 8 } } } } });
  // Credits vs debits by week
  const wk = new Map();
  if (span) [...new Set(eachDay(span[0], span[1]).map(d => weekKey(d).iso))].forEach(k => wk.set(k, { cr: 0, dr: 0 }));
  for (const t of set) { const k = weekKey(t.date).iso; const w = wk.get(k) || { cr: 0, dr: 0 }; w.cr += t.crP; w.dr += t.drP; wk.set(k, w); }
  const wl = [...wk.keys()].map(k => { const [y, m, d] = k.split('-').map(Number); return `${d} ${MON_LABEL[m - 1]}`; });
  upsertChart('cvd-chart', { type: 'bar', data: { labels: wl, datasets: [
    { label: 'Credits', data: [...wk.values()].map(w => w.cr / PAISE), backgroundColor: credit, borderRadius: 0, maxBarThickness: 26 },
    { label: 'Debits', data: [...wk.values()].map(w => w.dr / PAISE), backgroundColor: debit, borderRadius: 0, maxBarThickness: 26 }] },
    options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'bottom', labels: { boxWidth: 10 } }, tooltip: { callbacks: { title: it => 'Week of ' + it[0].label, label: it => ` ${it.dataset.label}: ${money(Math.round(it.raw * PAISE))}` } } }, scales: { y: yMoney, x: { grid: { display: false } } } } });
  // Top names by debit
  const byName = new Map();
  for (const t of set) if (isSpend(t)) { const k = t.name; const v = byName.get(k) || { p: 0, n: 0 }; v.p += t.drP; v.n++; byName.set(k, v); }
  const top = [...byName.entries()].sort((a, b) => b[1].p - a[1].p).slice(0, 10);
  const topChart = upsertChart('top-chart', { type: 'bar', data: { labels: top.map(e => e[0].length > 22 ? e[0].slice(0, 21) + '…' : e[0]), datasets: [{ data: top.map(e => e[1].p / PAISE), backgroundColor: accent, borderRadius: 0, maxBarThickness: 22 }] },
    options: { indexAxis: 'y', responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false }, tooltip: { callbacks: { title: it => top[it[0].dataIndex][0], label: it => ` ${money(top[it.dataIndex][1].p)} across ${top[it.dataIndex][1].n} payment${top[it.dataIndex][1].n === 1 ? '' : 's'}` } } },
      scales: { x: yMoney, y: { grid: { display: false } } },
      onClick: (e) => { const pts = charts['top-chart'].getElementsAtEventForMode(e, 'index', { intersect: false }, true); if (pts.length) { const n = charts['top-chart'].$names[pts[0].index]; S.q = n; $('#q').value = n; S.page = 0; renderBands(); renderTable(); renderInsights(); renderTypeTable(); $('#tx-h').scrollIntoView({ behavior: 'smooth', block: 'start' }); } },
      onHover: (e, els) => { e.native.target.style.cursor = els.length ? 'pointer' : 'default'; } } });
  topChart.$names = top.map(e => e[0]);
  // Largest debits
  const largest = set.filter(t => t.drP > 0).sort((a, b) => b.drP - a.drP).slice(0, 10);
  $('#largest tbody').innerHTML = largest.length ? largest.map(t => `<tr><td class="date num small">${t.date.label}</td><td>${esc(t.name)}<div class="tiny muted">${CATS[t.cat].label}</div></td><td class="r num dr">${money(t.drP)}</td></tr>`).join('') : '<tr><td class="empty">No debits in this selection.</td></tr>';
}
function renderTypeTable() {
  const set = S.ds.txns.filter(t => { const keep = S.cat; S.cat = 'all'; const ok = eligible(t); S.cat = keep; return ok; });
  const st = {}; for (const t of set) { const s = (st[t.cat] = st[t.cat] || { n: 0, cr: 0, dr: 0 }); s.n++; s.cr += t.crP; s.dr += t.drP; }
  $('#type-tbl tbody').innerHTML = CAT_ORDER.filter(c => st[c]).map(c => `<tr data-cat="${c}" tabindex="0" role="button" class="${S.cat === c ? 'on' : ''}" aria-pressed="${S.cat === c}">
    <td>${CATS[c].label}</td><td class="r num">${st[c].n}</td><td class="r num cr">${st[c].cr ? money(st[c].cr) : '–'}</td><td class="r num dr">${st[c].dr ? money(st[c].dr) : '–'}</td><td class="hide-sm small muted">${CATS[c].spend ? 'Yes' : 'No'}</td></tr>`).join('') || '<tr><td class="empty" colspan="5">Nothing to show.</td></tr>';
}

/* ---------------------------------------------------------------- export */
async function saveFile(filename, data) {
  if (window.claude && typeof window.claude.use === 'function') {
    let dl = null;
    try { dl = await window.claude.use('downloads'); } catch { dl = null; }
    if (dl) {
      try { await dl.save({ filename, data }); return 'saved'; }
      catch (e) { if (e && e.code === 'declined') return 'declined'; throw new Error('This view cannot save files. Download the offline copy of the explorer to export.'); }
    }
  }
  const blob = data instanceof Blob ? data : new Blob([data]);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  return 'saved';
}
/* ---------------------------------------------------------------- Tally export (built in this browser) */
const TALLY_DEFAULT = { purchase: 'Purchases', atm: 'Cash', fees: 'Bank Charges', transfer: 'Suspense A/c', wallet: 'Suspense A/c', ccbill: 'Suspense A/c', income: 'Sales', interest: 'Interest Received', refund: 'Suspense A/c', unknown: 'Suspense A/c' };
const tallyLedger = cat => (store.tally?.ledgers?.[cat] || '').trim() || TALLY_DEFAULT[cat];
// A merchant's own ledger (e.g. a supplier's party ledger) wins over the ledger for its type.
const ledgerFor = t => (store.tally?.parties?.[t.name.toLowerCase()] || '').trim() || tallyLedger(t.cat);
// Cheque number, or the UTR/RRN in a UPI/NEFT/RTGS/IMPS description, for Tally's bank reconciliation.
function instrument(desc) {
  const chq = desc.match(/\b(?:CHQ|CHEQUE|CLG)\b\D{0,8}(\d{4,10})/i);
  if (chq) return { type: 'Cheque', no: chq[1] };
  const no = desc.split(/[\s/:|-]+/).find(w => /^[A-Z0-9]{10,22}$/i.test(w) && (w.match(/\d/g) || []).length >= 8) || '';
  return { type: /\b(UPI|NEFT|RTGS|IMPS)\b/i.test(desc) ? 'e-Fund Transfer' : 'Others', no };
}
// 64-bit string hash (cyrb53 variant): a voucher's ID is the same every time the same statement is exported.
function hash64(str) {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) { const c = str.charCodeAt(i); h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677); }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
}
const xmlEsc = s => String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);
// One voucher per entry: debits are Payment (ATM withdrawals are Contra, bank to cash), credits are Receipt.
// Tally's signs: a debit line is a negative amount with ISDEEMEDPOSITIVE Yes; a credit line is positive with No.
// Each voucher carries a stable REMOTEID/GUID so importing the same month twice does not double the entries,
// and a bank allocation dated on the statement date, so Tally's bank reconciliation shows it as already cleared.
function tallyXml(txns, bank) {
  const amt = (p, dr) => `${dr ? '-' : ''}${(p / PAISE).toFixed(2)}`;
  const line = (ledger, p, dr, inner = '') => `<ALLLEDGERENTRIES.LIST><LEDGERNAME>${xmlEsc(ledger)}</LEDGERNAME><ISDEEMEDPOSITIVE>${dr ? 'Yes' : 'No'}</ISDEEMEDPOSITIVE><AMOUNT>${amt(p, dr)}</AMOUNT>${inner}</ALLLEDGERENTRIES.LIST>`;
  const voucher = (t, debit) => {
    const p = debit ? t.drP : t.crP, other = ledgerFor(t), type = debit ? (t.cat === 'atm' ? 'Contra' : 'Payment') : 'Receipt';
    const d = t.date.iso.replace(/-/g, ''), id = 'sd-' + hash64(`${bank.toLowerCase()}|${t.key}|${debit ? 'D' : 'C'}`), ins = instrument(t.desc);
    const alloc = `<BANKALLOCATIONS.LIST><DATE>${d}</DATE><INSTRUMENTDATE>${d}</INSTRUMENTDATE><BANKERSDATE>${d}</BANKERSDATE><TRANSACTIONTYPE>${ins.type}</TRANSACTIONTYPE>`
      + `<PAYMENTFAVOURING>${xmlEsc(t.name)}</PAYMENTFAVOURING>${ins.no ? `<INSTRUMENTNUMBER>${xmlEsc(ins.no)}</INSTRUMENTNUMBER>` : ''}<AMOUNT>${amt(p, !debit)}</AMOUNT></BANKALLOCATIONS.LIST>`;
    return `<TALLYMESSAGE xmlns:UDF="TallyUDF"><VOUCHER REMOTEID="${id}" VCHTYPE="${type}" ACTION="Create"><GUID>${id}</GUID><DATE>${d}</DATE><VOUCHERTYPENAME>${type}</VOUCHERTYPENAME><NARRATION>${xmlEsc(t.desc)}</NARRATION>`
      + (debit ? line(other, p, true) + line(bank, p, false, alloc) : line(bank, p, true, alloc) + line(other, p, false)) + '</VOUCHER></TALLYMESSAGE>';
  };
  const vouchers = txns.flatMap(t => [...(t.drP > 0 ? [voucher(t, true)] : []), ...(t.crP > 0 ? [voucher(t, false)] : [])]);
  return { count: vouchers.length, xml: `<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>Vouchers</REPORTNAME></REQUESTDESC><REQUESTDATA>\n${vouchers.join('\n')}\n</REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>\n` };
}
const tallyLedgersUsed = txns => [...new Set(txns.map(ledgerFor))].sort();
async function exportTally() {
  const bank = (store.tally?.bank || '').trim();
  if (!bank) { $('#tally').open = true; $('#tally-bank').focus(); toast('Enter the name of this bank account’s ledger in Tally first.'); return; }
  const { xml, count } = tallyXml(S.ds.txns, bank);
  const name = (S.ds.fileName || 'statement').replace(/\.[^.]+$/, '').replace(/[^\w-]+/g, '_').slice(0, 60) + '_tally.xml';
  try {
    if (await saveFile(name, new Blob([xml], { type: 'application/xml' })) !== 'saved') return;
    toast(`Exported ${count} vouchers to ${esc(name)}. In Tally: Import → Transactions. Ledgers needed: ${esc([bank, ...tallyLedgersUsed(S.ds.txns)].join(', '))}.`);
    host()?.log('export', count, 'tally');
  } catch (e) { toast(esc(e.message)); }
}
function renderTally() {
  const t = store.tally || {};
  $('#tally-bank').value = t.bank || '';
  $('#tally-map').replaceChildren(...CAT_ORDER.map(c => {
    const row = document.createElement('label'); row.className = 'tally-row';
    const span = document.createElement('span'); span.textContent = CATS[c].label;
    const inp = document.createElement('input'); inp.dataset.cat = c; inp.maxLength = 100; inp.placeholder = TALLY_DEFAULT[c]; inp.value = t.ledgers?.[c] || ''; inp.disabled = READONLY;
    row.append(span, inp); return row;
  }));
  $('#tally-bank').disabled = READONLY;
  const parties = Object.entries(t.parties || {}).sort();
  $('#tally-parties').replaceChildren(...(parties.length ? parties.map(([n, l]) => {
    const row = document.createElement('div'), span = document.createElement('span'), b = document.createElement('b');
    b.textContent = l; span.append(n + ' → ', b); row.append(span);
    if (!READONLY) { const x = document.createElement('button'); x.type = 'button'; x.className = 'btn sm ghost'; x.dataset.party = n; x.textContent = 'Remove'; row.append(x); }
    return row;
  }) : [Object.assign(document.createElement('span'), { className: 'small muted', textContent: 'None yet. Entries use the ledger for their type.' })]));
  $('#tally-party-add').hidden = READONLY;
}
// Suggest merchants from the open statement, most frequent first.
function fillMerchants() {
  const counts = {}; for (const x of S.ds?.txns || []) counts[x.name] = (counts[x.name] || 0) + 1;
  $('#tally-merchants').replaceChildren(...Object.keys(counts).sort((a, b) => counts[b] - counts[a]).slice(0, 200).map(n => Object.assign(document.createElement('option'), { value: n })));
}
function readTally() {
  const ledgers = {};
  $$('#tally-map input').forEach(i => { const v = i.value.trim(); if (v) ledgers[i.dataset.cat] = v; });
  store.tally = { bank: $('#tally-bank').value.trim(), ledgers, ...(store.tally?.parties && { parties: store.tally.parties }) };
  saveStore();
}
function setParty(name, ledger) {
  readTally();
  const parties = { ...(store.tally.parties || {}) };
  if (ledger) parties[name.toLowerCase()] = ledger; else delete parties[name.toLowerCase()];
  store.tally.parties = parties; saveStore(); renderTally();
}

function exportRows() {
  const set = tableSet().slice();
  const { key, asc } = S.sort;
  set.sort((a, b) => { const x = sortVal(a, key), y = sortVal(b, key); return (x < y ? -1 : x > y ? 1 : a.id - b.id) * (asc ? 1 : -1); });
  const head = ['Date', 'Readable name', 'Original description', 'Type', 'Credit (INR)', 'Debit (INR)', 'Amount (INR)', 'Balance (INR)', 'Amount band', 'Warnings', 'Source row'];
  const rows = set.map(t => [t.date.iso, t.name, t.desc, CATS[t.cat].label, t.crP ? t.crP / PAISE : '', t.drP ? t.drP / PAISE : '', basisAmt(t) / PAISE, t.balP == null ? '' : t.balP / PAISE, basisBand(t) >= 0 ? BANDS[basisBand(t)].label : '', t.flags.join(' '), t.srcRow]);
  return { head, rows };
}
function filterSummary() {
  const parts = [];
  if (S.dir !== 'all') parts.push(S.dir === 'D' ? 'Debits only' : 'Credits only');
  if (S.basis !== 'txn') parts.push('Basis: ' + (S.basis === 'dr' ? 'debit amount' : 'credit amount'));
  if (S.cat !== 'all') parts.push('Type: ' + CATS[S.cat].label);
  if (S.band != null) parts.push('Band: ' + BANDS[S.band].label);
  if (S.q) parts.push('Search: ' + S.q);
  if (S.issuesOnly) parts.push('Rows with warnings only');
  return parts.join(' · ') || 'No filters';
}
function baseName() { return (S.ds.fileName || 'statement').replace(/\.[^.]+$/, '').replace(/[^\w-]+/g, '_').slice(0, 60) + (S.band != null || S.dir !== 'all' || S.cat !== 'all' || S.q ? '_filtered' : ''); }
async function exportCsv() {
  const { head, rows } = exportRows();
  const q = v => { const s = String(v ?? ''); return /[",\n\r]/.test(s) || /^[=+\-@]/.test(s) ? '"' + (/^[=+\-@]/.test(s) ? "'" : '') + s.replace(/"/g, '""') + '"' : s; };
  const csv = '﻿' + [head, ...rows].map(r => r.map(q).join(',')).join('\r\n');
  await doSave(baseName() + '.csv', csv, rows.length);
}
async function exportXlsx() {
  const { head, rows } = exportRows();
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([head, ...rows]);
  ws['!cols'] = [12, 28, 60, 26, 14, 14, 14, 16, 22, 14, 10].map(w => ({ wch: w }));
  XLSX.utils.book_append_sheet(wb, ws, 'Transactions');
  const sum = XLSX.utils.aoa_to_sheet([['Source file', S.ds.fileName], ['Filters', filterSummary()], ['Rows', rows.length],
    ['Total credits (INR)', rows.reduce((s, r) => s + (r[4] || 0), 0)], ['Total debits (INR)', rows.reduce((s, r) => s + (r[5] || 0), 0)], ['Exported', new Date().toISOString()]]);
  XLSX.utils.book_append_sheet(wb, sum, 'Export info');
  const out = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  await doSave(baseName() + '.xlsx', new Blob([out], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), rows.length);
}
async function doSave(name, data, n) {
  try { const r = await saveFile(name, data); if (r === 'saved') { toast(`Exported ${n} transaction${n === 1 ? '' : 's'} to ${name}`); host()?.log('export', n, name.endsWith('.csv') ? 'csv' : 'xlsx'); } }
  catch (e) { toast(e.message); }
}

/* ---------------------------------------------------------------- UI wiring */
let toastTimer;
function toast(html, actions = []) {
  const el = $('#toast');
  el.innerHTML = `<span>${html}</span>` + actions.map((a, i) => `<button class="btn sm" data-t="${i}">${esc(a.label)}</button>`).join('');
  el.hidden = false;
  actions.forEach((a, i) => el.querySelector(`[data-t="${i}"]`).onclick = () => { el.hidden = true; a.run(); });
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.hidden = true; }, actions.length ? 9000 : 3500);
}
function setStatus(kind, html) {
  const el = $('#status');
  if (!kind) { el.hidden = true; el.innerHTML = ''; return; }
  el.className = 'status ' + kind; el.hidden = false;
  el.innerHTML = (kind === 'busy' ? '<span class="spinner" aria-hidden="true"></span>' : '') + `<div>${html}</div>`;
}
function resetFilters() { Object.assign(S, { dir: 'all', basis: 'txn', cat: 'all', q: '', band: null, issuesOnly: false, aiOnly: false, page: 0, sort: { key: 'date', asc: true } }); syncControls(); }
function syncControls() {
  $$('#dir button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === S.dir)));
  $('#basis').value = S.basis; $('#q').value = S.q; $('#issues-only').checked = S.issuesOnly; $('#spend-only').checked = S.spendOnly;
  $$('#trend-period button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === S.trendPeriod)));
}
function loadDataset(ds, sample = false) {
  applyNames(ds);
  S.ds = ds; S.sample = sample;
  resetFilters();
  $('#dash').hidden = false;
  $('#sample-banner').hidden = !sample;
  renderAll();
}

// Hosted only: the last statement per book stays in this browser (IndexedDB) so it reopens after navigating away.
// It is never sent to the server; Reset or signing out deletes it.
const kept = {
  run(mode, fn) {
    return new Promise((ok, no) => {
      const r = indexedDB.open('sd-statements', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('files');
      r.onerror = () => no(r.error);
      r.onsuccess = () => { const db = r.result, t = db.transaction('files', mode), q = fn(t.objectStore('files')); t.oncomplete = () => { db.close(); ok(q.result); }; t.onerror = () => { db.close(); no(t.error); }; };
    });
  },
  get: k => kept.run('readonly', s => s.get(k)),
  put: (k, v) => kept.run('readwrite', s => s.put(v, k)),
  del: k => kept.run('readwrite', s => s.delete(k)),
};

async function processSelected(opts) {
  const restored = opts?.restored === true;
  const file = S.file;
  if (!file) { setStatus('err', '<b>No file selected.</b> Click Choose file first.'); return; }
  const btn = $('#process'); btn.disabled = true;
  setStatus('busy', `Processing <b>${esc(file.name)}</b>…`);
  await new Promise(r => setTimeout(r, 30)); // let the spinner paint
  try {
    const ds = await readFile(file, { password: $('#pdf-pw').value, sheet: restored ? opts.sheet || null : $('#sheet').dataset.forFile === fileSig(file) ? $('#sheet').value : null });
    $('#pw-field').hidden = true;
    loadDataset(ds, false);
    const sf = $('#sheet-field'), sel = $('#sheet');
    const multi = ds.sheets.filter(s => s.count > 0).length > 1 || ds.sheets.length > 1;
    sf.hidden = !multi;
    if (multi) {
      sel.innerHTML = ds.sheets.map(s => `<option value="${esc(s.name)}"${s.name === ds.sheet ? ' selected' : ''}${s.count ? '' : ' disabled'}>${esc(s.name)}${s.count ? ` (${s.count} rows)` : ' (no transactions)'}</option>`).join('');
      sel.dataset.forFile = fileSig(file);
    }
    const warn = (ds.breaks || ds.issues.skipped.length || (ds.opening != null && ds.closing != null && ds.closing !== ds.opening + ds.txns.reduce((s, t) => s + t.crP - t.drP, 0))) ? ' Some checks need your attention; see the notes below.' : '';
    const ext = (file.name.match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase();
    if (!restored) host()?.log('statement_opened', ds.txns.length, ['xlsx', 'xls', 'csv', 'pdf'].includes(ext) ? ext : 'other', ds.txns.length ? ds.txns[ds.txns.length - 1].date.iso.slice(0, 7) : undefined);
    if (host()) kept.put(host().key, { file, sheet: ds.sheet || null }).catch(() => {});
    setStatus('ok', `<b>${restored ? 'Reopened' : 'Imported'} ${ds.txns.length.toLocaleString('en-IN')} transactions</b> from ${esc(file.name)}${ds.sheet && ds.sheets.length > 1 ? ` (sheet “${esc(ds.sheet)}”)` : ''}.${restored ? ' Kept in this browser only; Reset removes it.' : ''}${warn}`);
  } catch (e) {
    console.error(e);
    if (e.needPassword) { $('#pw-field').hidden = false; $('#pdf-pw').focus(); }
    setStatus('err', `<b>Could not process the file.</b> ${esc(e.message || String(e))}${S.ds && !S.sample ? ' The previous statement is still shown.' : ''}`);
  } finally { btn.disabled = !S.file; }
}
const fileSig = f => `${f.name}|${f.size}|${f.lastModified}`;
function selectFile(f) {
  S.file = f || null;
  const fn = $('#file-name');
  if (f) { fn.textContent = `${f.name} · ${(f.size / 1024).toFixed(f.size < 10240 ? 1 : 0)} KB`; fn.classList.remove('empty'); }
  else { fn.textContent = 'No file selected · Excel (.xlsx, .xls), CSV or PDF'; fn.classList.add('empty'); }
  $('#process').disabled = !f;
  $('#pw-field').hidden = true; $('#pdf-pw').value = '';
  if (!f || $('#sheet').dataset.forFile !== fileSig(f)) $('#sheet-field').hidden = true;
  setStatus(f ? 'info' : null, f ? `Ready: <b>${esc(f.name)}</b>. Click <b>Upload &amp; Process File</b> to load it.` : '');
}
function resetAll() {
  $('#file').value = ''; selectFile(null);
  $('#sheet').innerHTML = ''; delete $('#sheet').dataset.forFile; $('#sheet-field').hidden = true;
  S.ds = null; S.sample = false;
  if (host()) kept.del(host().key).catch(() => {});
  for (const k of Object.keys(charts)) { charts[k].destroy(); delete charts[k]; }
  $('#dash').hidden = true; $('#sample-banner').hidden = true; $('#period').hidden = true;
  resetFilters();
  setStatus('ok', 'Cleared. Choose the next statement to load.');
}

function bind() {
  $('#file').addEventListener('change', e => selectFile(e.target.files[0]));
  $('#process').addEventListener('click', processSelected);
  $('#reset').addEventListener('click', resetAll);
  $('#sheet').addEventListener('change', () => { if (S.file) processSelected(); });
  $('#pdf-pw').addEventListener('keydown', e => { if (e.key === 'Enter') processSelected(); });
  const desk = $('#desk');
  ['dragenter', 'dragover'].forEach(ev => desk.addEventListener(ev, e => { e.preventDefault(); desk.classList.add('drag'); }));
  ['dragleave', 'drop'].forEach(ev => desk.addEventListener(ev, e => { e.preventDefault(); desk.classList.remove('drag'); }));
  desk.addEventListener('drop', e => { const f = e.dataTransfer?.files?.[0]; if (f) selectFile(f); });

  $('#dir').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; S.dir = b.dataset.v; S.page = 0; syncControls(); rerender(); });
  $('#basis').addEventListener('change', e => { S.basis = e.target.value; S.band = null; S.page = 0; rerender(); });
  $('#cat').addEventListener('change', e => { S.cat = e.target.value; S.page = 0; rerender(); });
  let qt; $('#q').addEventListener('input', e => { clearTimeout(qt); qt = setTimeout(() => { S.q = e.target.value.trim(); S.page = 0; rerender(); }, 150); });
  $('#spend-only').addEventListener('change', e => { S.spendOnly = e.target.checked; renderInsights(); });
  $('#issues-only').addEventListener('change', e => { S.issuesOnly = e.target.checked; S.page = 0; rerender(); });
  $('#trend-period').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; S.trendPeriod = b.dataset.v; syncControls(); renderInsights(); });
  $('#page-size').addEventListener('change', e => { S.pageSize = +e.target.value; S.page = 0; renderTable(); });
  $('#exp-csv').addEventListener('click', exportCsv);
  $('#exp-xlsx').addEventListener('click', exportXlsx);
  $('#exp-tally').addEventListener('click', exportTally);
  renderTally();
  let tt; $('#tally').addEventListener('input', e => { if (e.target.closest('#tally-party-add')) return; clearTimeout(tt); tt = setTimeout(readTally, 500); });
  $('#tally-party-add').addEventListener('submit', e => {
    e.preventDefault();
    const m = $('#tally-party-name').value.trim(), l = $('#tally-party-ledger').value.trim();
    if (!m || !l) return;
    setParty(m, l); $('#tally-party-name').value = ''; $('#tally-party-ledger').value = ''; $('#tally-party-name').focus();
  });
  $('#tally-party-name').addEventListener('focus', fillMerchants);
  $('#tally-parties').addEventListener('click', e => { const b = e.target.closest('[data-party]'); if (b) setParty(b.dataset.party, ''); });

  const bandRow = e => { const tr = e.target.closest('tr[data-band]'); if (tr) toggleBand(+tr.dataset.band); };
  $('#band-tbl').addEventListener('click', bandRow);
  $('#band-tbl').addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); bandRow(e); } });
  const typeRow = e => { const tr = e.target.closest('tr[data-cat]'); if (!tr) return; S.cat = S.cat === tr.dataset.cat ? 'all' : tr.dataset.cat; $('#cat').value = S.cat; S.page = 0; rerender(); };
  $('#type-tbl').addEventListener('click', typeRow);
  $('#type-tbl').addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); typeRow(e); } });
  $('#tx-tbl thead').addEventListener('click', e => { const b = e.target.closest('button[data-sort]'); if (!b) return; const k = b.dataset.sort; S.sort = { key: k, asc: S.sort.key === k ? !S.sort.asc : k === 'date' || k === 'name' }; renderTable(); });
  $('#tx-tbl tbody').addEventListener('change', e => { const sel = e.target.closest('select.cat-sel'); if (sel) changeCategory(+sel.dataset.id, sel.value); });

  document.addEventListener('click', e => {
    const a = e.target.closest('[data-act]'); if (!a) return;
    const act = a.dataset.act;
    if (act === 'clear-band') toggleBand(S.band);
    else if (act === 'clear-all') { resetFilters(); rerender(); }
    else if (act === 'prev') { S.page--; renderTable(); }
    else if (act === 'next') { S.page++; renderTable(); }
    else if (act === 'ai-accept') {
      let n = 0;
      for (const t of S.ds.txns) if (t.catSrc === 'ai' && !store.nameRules[t.name.toLowerCase()]) { store.nameRules[t.name.toLowerCase()] = t.cat; n++; }
      saveStore(); reclassify(S.ds); rerender(); renderRules(); toast(`${n} merchant rule${n === 1 ? '' : 's'} learned. Future statements will be sorted the same way.`);
    }
    else if (act === 'ai-show' || act === 'ai-unk') { resetFilters(); if (act === 'ai-show') S.aiOnly = true; else S.cat = 'unknown'; syncControls(); renderCatOptions(); rerender(); $('#tx-h').scrollIntoView({ behavior: 'smooth', block: 'start' }); }
    else if (act === 'ai-find') { const t = S.ds.txns[+a.dataset.id]; resetFilters(); S.q = t.name; syncControls(); rerender(); $('#tx-h').scrollIntoView({ behavior: 'smooth', block: 'start' }); }
    else if (act === 'ai-notes') navigator.clipboard.writeText(reviewNotes(S.ds)).then(() => toast('Review notes copied. Paste them into your working papers or an email.'), () => toast('Could not copy. Your browser blocked the clipboard.'));
    else if (act === 'show-issues') { resetFilters(); S.issuesOnly = true; syncControls(); rerender(); $('#tx-h').scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  });

  // settings
  const kw = $('#self-kw'); kw.value = store.selfKw;
  let kt; kw.addEventListener('input', () => { clearTimeout(kt); kt = setTimeout(() => { store.selfKw = kw.value; saveStore(); if (S.ds) { reclassify(S.ds); rerender(); } }, 400); });
  $('#rules-export').addEventListener('click', async () => { try { const r = await saveFile('bank-explorer-rules.json', JSON.stringify({ version: 1, ...store }, null, 2)); if (r === 'saved') $('#rules-msg').textContent = 'Rules exported.'; } catch (e) { $('#rules-msg').textContent = e.message; } });
  $('#rules-import').addEventListener('change', async e => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const v = JSON.parse(await f.text());
      if (typeof v !== 'object' || !v) throw 0;
      const clean = o => Object.fromEntries(Object.entries(o || {}).filter(([k, c]) => typeof k === 'string' && CATS[c]));
      store.nameRules = { ...store.nameRules, ...clean(v.nameRules) }; store.overrides = { ...store.overrides, ...clean(v.overrides) };
      if (typeof v.selfKw === 'string' && v.selfKw) store.selfKw = v.selfKw;
      saveStore(); kw.value = store.selfKw; renderRules(); if (S.ds) { reclassify(S.ds); rerender(); }
      $('#rules-msg').textContent = `Imported ${Object.keys(clean(v.nameRules)).length} rules.`;
    } catch { $('#rules-msg').textContent = 'That file is not a rules export from this explorer.'; }
    e.target.value = '';
  });
  $('#rules-clear').addEventListener('click', () => {
    const btn = $('#rules-clear');
    if (btn.dataset.armed !== '1') { btn.dataset.armed = '1'; btn.textContent = 'Click again to clear'; setTimeout(() => { btn.dataset.armed = ''; btn.textContent = 'Clear all rules'; }, 4000); return; }
    btn.dataset.armed = ''; btn.textContent = 'Clear all rules';
    store.nameRules = {}; store.overrides = {}; saveStore(); renderRules(); if (S.ds) { reclassify(S.ds); rerender(); } $('#rules-msg').textContent = 'All rules cleared.';
  });
  $('#rules-list').addEventListener('click', e => { const b = e.target.closest('[data-del]'); if (!b) return; delete store.nameRules[b.dataset.del]; saveStore(); renderRules(); if (S.ds) { reclassify(S.ds); rerender(); } });
  renderRules();

  // theme: remembered per browser, shared with the main app when hosted
  try { document.documentElement.dataset.theme = localStorage.getItem('theme') || 'dark'; const dn = localStorage.getItem('density'); if (dn) document.documentElement.dataset.density = dn; } catch (e) {}
  $('#theme-btn')?.addEventListener('click', () => {
    const d = document.documentElement, dark = d.dataset.theme ? d.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
    d.dataset.theme = dark ? 'light' : 'dark'; try { localStorage.setItem('theme', d.dataset.theme); } catch (e) {}
  });
  // theme changes → recolour charts
  const recolor = () => { if (!S.ds) return; for (const k of Object.keys(charts)) { charts[k].destroy(); delete charts[k]; } renderBands(); renderInsights(); };
  matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', recolor);
  new MutationObserver(recolor).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
}
function rerender() { renderBands(); renderTable(); renderInsights(); renderTypeTable(); renderAutopilot(); }
function changeCategory(id, cat) {
  const t = S.ds.txns[id]; if (!t || READONLY) return;
  store.overrides[t.key] = cat; saveStore();
  reclassify(S.ds); rerender();
  const same = S.ds.txns.filter(x => x.name.toLowerCase() === t.name.toLowerCase());
  toast(`Changed to ${esc(CATS[cat].label)}.`, [{ label: same.length > 1 ? `Apply to all ${same.length} “${t.name.slice(0, 24)}” and remember` : `Remember for “${t.name.slice(0, 24)}”`, run: () => {
    store.nameRules[t.name.toLowerCase()] = cat;
    for (const x of same) delete store.overrides[x.key];
    saveStore(); reclassify(S.ds); rerender(); renderRules(); toast(`Rule saved: “${esc(t.name)}” → ${esc(CATS[cat].label)}`);
  } }]);
}
function renderRules() {
  const entries = Object.entries(store.nameRules);
  $('#rules-count').textContent = entries.length ? `${entries.length} rule${entries.length === 1 ? '' : 's'}` : '';
  $('#rules-list').innerHTML = entries.length ? entries.sort().map(([n, c]) => `<div><span>${esc(n)} → <b>${CATS[c]?.label || c}</b></span><button class="btn sm ghost" data-del="${esc(n)}">Remove</button></div>`).join('') : '<span class="small muted">No saved rules yet.</span>';
}

/* ---------------------------------------------------------------- boot */
async function boot() {
  if (!window.XLSX || !window.Chart) {
    setStatus('err', '<b>The chart or spreadsheet library did not load.</b> If you opened the online version without internet, use the downloaded offline copy instead.');
    return;
  }
  bind();
  window.__bte = { S, charts, readFile, tallyXml, parseDate, parseAmount, simplifyName, bandOf, BANDS, get store() { return store; } };
  if (host()) {
    try {
      const r = await host().load();
      store = { nameRules: { ...(r.doc.nameRules || {}) }, overrides: { ...(r.doc.overrides || {}) }, selfKw: r.doc.selfKw || '', tally: r.doc.tally || null };
      READONLY = !r.canEdit;
      renderTally();
      $('#self-kw').value = store.selfKw; renderRules();
      if (READONLY) { $$('#settings input, #settings button').forEach(e => { e.disabled = true; }); }
      const k = await kept.get(host().key).catch(() => null);
      if (k?.file && !S.file) { selectFile(k.file); await processSelected({ restored: true, sheet: k.sheet }); }
      // Nothing kept in this browser: say who opened the last statement, since it was never uploaded.
      const o = r.lastOpened;
      if (!S.file && o) {
        const what = (o.month ? 'the ' + new Date(o.month + '-01T00:00:00Z').toLocaleDateString('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' }) + ' statement' : 'a statement') + (o.format ? ` (${o.format.toUpperCase()}${o.rows != null ? `, ${o.rows} entries` : ''})` : '');
        const day = new Date(o.at).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
        setStatus('info', o.mine ? `<b>You opened ${what} on ${day}</b> in another browser, or pressed Reset. Statements are never uploaded, so choose the file again.`
          : `<b>${esc(o.by)} opened ${what} on ${day}.</b> Statements stay in the browser that opened them and are never uploaded. Ask ${esc(o.by)} for the file and open it here.`);
      }
    } catch (e) { setStatus('err', `<b>Could not load this book.</b> ${esc(e.message || String(e))}`); $('#process').disabled = true; $('#file').disabled = true; }
    return;
  }
  try {
    const wb = XLSX.read(window.BTE_SAMPLE_CSV, { type: 'string', raw: true });
    const rows = sheetToRows(wb.Sheets[wb.SheetNames[0]]);
    loadDataset(buildDataset(rows, findTable(rows), { fileName: 'sample.csv', kind: 'csv', sheets: [], sheet: null }), true);
  } catch (e) { console.error(e); }
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
