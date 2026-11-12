'use strict';
// Receivables: statements of account, customer links, UPI payment links and reminder emails.
const crypto = require('node:crypto');
const cfg = require('./config');
const { effectivePlan, sendMail } = require('./support');

// India time, as YYYY-MM-DD. Due dates and reminder days are counted in it.
const today = (ms = Date.now()) => new Date(ms + 5.5 * 3600e3).toISOString().slice(0, 10);
const daysLate = (due, on = today()) => Math.round((Date.parse(on) - Date.parse(due)) / 864e5);
const rupees = paise => '₹' + (paise / 100).toLocaleString('en-IN', { minimumFractionDigits: paise % 100 ? 2 : 0, maximumFractionDigits: 2 });
const addDays = (d, n) => new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10);
const fmtDay = d => new Date(d + 'T00:00:00Z').toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });

// Customer statement link: no login, so the token is an HMAC of the customer id and a version that can be bumped to revoke it.
const linkSig = (bookId, ver) => crypto.createHmac('sha256', cfg.encKey).update(`statement:${bookId}:${ver}`).digest('base64url').slice(0, 32);
const linkToken = b => `${b.id}.${linkSig(b.id, b.link_ver)}`;
const linkUrl = b => `${cfg.APP_URL}/#/s/${linkToken(b)}`;
async function bookByToken(db, token) {
  const [id, sig] = String(token).split('.');
  if (!id || !sig || id.length > 40) return null;
  const b = await db.prepare('SELECT * FROM books WHERE id = ? AND archived_at IS NULL').get(id);
  if (!b) return null;
  const a = Buffer.from(sig), e = Buffer.from(linkSig(b.id, b.link_ver));
  return a.length === e.length && crypto.timingSafeEqual(a, e) ? b : null;
}

async function openInvoices(db, bookId) {
  return db.prepare('SELECT id, number, issued_on, due_on, amount, paid FROM invoices WHERE book_id = ? AND paid < amount ORDER BY due_on, number').all(bookId);
}
// MSMED Act s.15–16: a buyer must pay by the agreed day, at most 45 days after acceptance (taken as the invoice date);
// after that the supplier is owed compound interest with monthly rests at three times the RBI bank rate.
const msmeRate = () => 3 * cfg.RBI_BANK_RATE;
function msmeInterest(l, on) {
  const cap = addDays(l.issuedOn, 45), d = daysLate(l.dueOn < cap ? l.dueOn : cap, on);
  return d > 0 && l.balance > 0 ? Math.round(l.balance * ((1 + msmeRate() / 1200) ** (d * 12 / 365) - 1)) : 0;
}
// GST Rule 37: the buyer reverses its input tax credit if it has not paid within 180 days of the invoice date.
// gstBy is set in the last 30 days before that, when it is worth telling them.
function statement(invoices, on = today(), ws = null) {
  const lines = invoices.map(i => {
    const l = { id: i.id, number: i.number, issuedOn: i.issued_on, dueOn: i.due_on, amount: i.amount, paid: i.paid, balance: i.amount - i.paid, daysLate: daysLate(i.due_on, on) };
    const age = daysLate(i.issued_on, on);
    l.gstBy = l.balance > 0 && age >= 150 && age < 180 ? addDays(i.issued_on, 180) : null;
    l.interest = ws?.udyam ? msmeInterest(l, on) : 0;
    return l;
  });
  const sum = (f, k) => lines.filter(f).reduce((s, l) => s + l[k], 0);
  return { lines, total: sum(() => true, 'balance'), overdue: sum(l => l.daysLate > 0, 'balance'), interest: sum(() => true, 'interest'), msmeRate: ws?.udyam ? msmeRate() : null };
}
// upi:// deep link that opens any UPI app with the payee and amount filled in.
const upiLink = (ws, amount, note) => ws.upi_id ? `upi://pay?${new URLSearchParams({ pa: ws.upi_id, pn: ws.name.slice(0, 50), am: (amount / 100).toFixed(2), cu: 'INR', tn: note.slice(0, 60) })}` : null;

function reminderText(ws, book, st) {
  const late = st.lines.filter(l => l.daysLate > 0), gst = st.lines.filter(l => l.gstBy);
  const rows = st.lines.map(l => `• ${l.number}  ${rupees(l.balance)}  due ${fmtDay(l.dueOn)}${l.daysLate > 0 ? ` (${l.daysLate} days overdue)` : ''}`).join('\n');
  const subject = late.length ? `Payment reminder from ${ws.name}: ${rupees(st.overdue)} overdue` : `Statement of account from ${ws.name}: ${rupees(st.total)} due`;
  const text = `Dear ${book.name},\n\n` +
    (late.length ? `This is a reminder that ${late.length === 1 ? 'an invoice is' : `${late.length} invoices are`} past due. ` : '') +
    `Here is your statement of account with ${ws.name}.\n\n${rows}\n\nTotal outstanding: ${rupees(st.total)}\n\n` +
    `View the statement${ws.upi_id ? ' and pay by UPI' : ''}, or tell us when you will pay: ${linkUrl(book)}\n` +
    (gst.length ? `\nGST: under Rule 37 you must reverse the input tax credit on an invoice that is not paid within 180 days of its date. ${gst.map(l => `${l.number} reaches 180 days on ${fmtDay(l.gstBy)}`).join('; ')}.\n` : '') +
    (ws.udyam ? `\n${ws.name} is a registered micro or small enterprise (Udyam ${ws.udyam}). Under the MSMED Act, 2006, buyers must pay within 45 days of acceptance; later payments attract compound interest, and the buyer cannot deduct the expense for income tax until it is paid (section 43B(h)).` +
      (st.interest ? ` Interest on the late invoices comes to about ${rupees(st.interest)} as of today (three times the RBI bank rate: ${st.msmeRate}% a year, compounded monthly).` : '') + '\n' : '') +
    `\nIf you have already paid, please ignore this email or reply with the payment details.\n\nThank you,\n${ws.name}`;
  return { subject, text };
}

// Sends one customer their statement. Returns false when there is nothing to send.
async function sendReminder(db, ws, book, userId = null) {
  const st = statement(await openInvoices(db, book.id), today(), ws);
  if (!st.total || !book.contact_email) return false;
  const { subject, text } = reminderText(ws, book, st);
  await sendMail(book.contact_email, subject, text, ws.reply_to || undefined);
  await db.prepare('UPDATE books SET last_reminded_on = ? WHERE id = ?').run(today(), book.id);
  await db.prepare('INSERT INTO activities (book_id, user_id, kind, text, created_at) VALUES (?, ?, ?, ?, ?)').run(book.id, userId, 'reminder', `Statement sent to ${book.contact_email}: ${rupees(st.total)} outstanding`, Date.now());
  return true;
}

const parseDays = s => [...new Set(String(s || '').split(',').map(x => parseInt(x, 10)).filter(n => Number.isInteger(n) && n >= -30 && n <= 365))].sort((a, b) => a - b);

// Automatic reminders. Runs hourly and at start-up; sends only 9:00–19:00 India time, at most once a day per customer,
// when an open invoice is exactly one of the workspace's reminder days past its due date (negative = before it is due).
// ponytail: one pass over every workspace with reminders on; batch per workspace if this grows past a few thousand customers.
// `ws` limits the run to one workspace (the owner's "Send due reminders now" button).
async function remindTick(db, { now = Date.now(), force = false, ws: only = null } = {}) {
  const hour = new Date(now + 5.5 * 3600e3).getUTCHours();
  if (!force && (hour < 9 || hour >= 19)) return 0;
  const on = today(now);
  let sent = 0;
  for (const ws of only ? [only] : await db.prepare('SELECT * FROM workspaces WHERE reminders_on AND suspended_at IS NULL').all()) {
    if (effectivePlan(ws).id === 'free') continue; // automatic reminders are a paid feature (the trial counts)
    const days = new Set(parseDays(ws.reminder_days));
    const due = await db.prepare(`SELECT DISTINCT b.* FROM books b JOIN invoices i ON i.book_id = b.id
      WHERE b.workspace_id = ? AND b.archived_at IS NULL AND NOT b.reminders_paused AND b.contact_email IS NOT NULL AND b.contact_email <> ''
        AND (b.last_reminded_on IS NULL OR b.last_reminded_on < ?) AND (b.promise_on IS NULL OR b.promise_on < ?) AND i.paid < i.amount`).all(ws.id, on, on);
    for (const b of due) {
      const open = await openInvoices(db, b.id);
      if (!open.some(i => days.has(daysLate(i.due_on, on)))) continue;
      // Claim the customer for today first, so two instances never send the same reminder twice.
      const claimed = await db.prepare('UPDATE books SET last_reminded_on = ? WHERE id = ? AND (last_reminded_on IS NULL OR last_reminded_on < ?)').run(on, b.id, on);
      if (!claimed.changes) continue;
      try { if (await sendReminder(db, ws, b)) sent++; } catch (e) { console.error('reminder failed:', e.message); }
    }
  }
  return sent;
}

// The board: what each customer owes, totals, ageing, and today's call list. Shared by the dashboard and the morning digest.
// Call list order: broken promises, promises due today, customers to stop supplying (over the credit limit, or 60+ days late),
// GST credit about to lapse, then the rest of the overdue by amount × days. Customers someone already called, noted,
// messaged or got a promise from today drop off; so do customers with a promise still in the future.
const STOP_DAYS = 60;
async function board(db, books, on = today()) {
  const ids = books.map(b => b.id);
  const q = async (sql, args) => ids.length ? (await db.query(sql, [ids, ...args])).rows : [];
  const open = await q('SELECT book_id, issued_on, due_on, amount - paid AS bal FROM invoices WHERE book_id = ANY($1) AND paid < amount', []);
  const touched = new Set((await q("SELECT DISTINCT book_id FROM activities WHERE book_id = ANY($1) AND user_id IS NOT NULL AND kind IN ('call', 'note', 'promise', 'whatsapp') AND created_at >= $2", [Date.parse(on) - 5.5 * 3600e3])).map(r => r.book_id));
  const collected = Number((await q('SELECT COALESCE(SUM(p.amount), 0)::bigint AS n FROM payments p JOIN invoices i ON i.id = p.invoice_id WHERE i.book_id = ANY($1) AND p.paid_on >= $2', [on.slice(0, 8) + '01']))[0]?.n || 0);
  const per = new Map(), ageing = { current: 0, d30: 0, d60: 0, d90: 0, older: 0 };
  for (const i of open) {
    const late = daysLate(i.due_on, on), a = per.get(i.book_id) || { outstanding: 0, overdue: 0, daysLate: 0, open: 0, nextDue: null, gstBy: null };
    a.outstanding += i.bal; a.open++;
    if (late > 0) { a.overdue += i.bal; a.daysLate = Math.max(a.daysLate, late); } else if (!a.nextDue || i.due_on < a.nextDue) a.nextDue = i.due_on;
    const age = daysLate(i.issued_on, on);
    if (age >= 150 && age < 180 && (!a.gstBy || addDays(i.issued_on, 180) < a.gstBy)) a.gstBy = addDays(i.issued_on, 180);
    ageing[late <= 0 ? 'current' : late <= 30 ? 'd30' : late <= 60 ? 'd60' : late <= 90 ? 'd90' : 'older'] += i.bal;
    per.set(i.book_id, a);
  }
  const rows = books.map(b => {
    const a = { outstanding: 0, overdue: 0, daysLate: 0, open: 0, nextDue: null, gstBy: null, ...per.get(b.id) };
    a.stop = b.credit_limit && a.outstanding > b.credit_limit ? 'limit' : a.daysLate >= STOP_DAYS ? 'late' : null;
    a.touchedToday = touched.has(b.id);
    const p = b.promise_on;
    const r = !a.outstanding || (p && p > on) ? null
      : p && p < on ? [5, `Promised ${fmtDay(p)}, not paid`]
      : p === on ? [4, 'Promised to pay today']
      : a.stop ? [3, a.stop === 'limit' ? `${rupees(a.outstanding - b.credit_limit)} over the credit limit` : `${a.daysLate} days late: hold supply`]
      : a.gstBy ? [2, `Their GST credit lapses ${fmtDay(a.gstBy)}`]
      : a.overdue ? [1, `${rupees(a.overdue)} overdue, ${a.daysLate} days`] : null;
    a.reason = r && r[1]; a.tier = r ? r[0] : 0;
    return [b, a];
  });
  const queue = rows.filter(([, a]) => a.tier && !a.touchedToday).sort(([, x], [, y]) => y.tier - x.tier || y.overdue * y.daysLate - x.overdue * x.daysLate).map(([b]) => b.id);
  const sum = k => rows.reduce((s, [, a]) => s + a[k], 0);
  return { rows, queue, ageing, totals: { outstanding: sum('outstanding'), overdue: sum('overdue'), collected, customers: rows.length, late: rows.filter(([, a]) => a.overdue).length } };
}

// Risk score 0–100 for one customer who owes money, and what to do next. The weights are judgment, not a fitted model:
// how late they are now (up to 40), how late they usually pay (up to 25; 8 when there is no history), broken promises
// (up to 20), stop-supply (15), a promise missed right now (10). 60+ is high, 30+ is watch.
function risk(b, a, x, on = today()) {
  if (!a.outstanding) return null;
  const broken = !!b.promise_on && b.promise_on < on, kept = x.promises ? x.kept / x.promises : null;
  const score = Math.min(100, Math.round(Math.min(40, a.daysLate * 0.5) + (x.avgLate == null ? 8 : Math.min(25, x.avgLate * 0.6)) + (kept == null ? 0 : (1 - kept) * 20) + (a.stop ? 15 : 0) + (broken ? 10 : 0)));
  const n = [];
  if (broken) n.push(`Promised ${fmtDay(b.promise_on)} and missed it. Call today and ask for a part payment.`);
  if (a.stop) n.push(a.stop === 'limit' ? 'Over the credit limit: hold the next dispatch until a payment lands.' : `${a.daysLate} days late: hold supply until they pay.`);
  if (a.gstBy) n.push(`Their GST input credit lapses on ${fmtDay(a.gstBy)}. Say so on the call: paying saves them tax too.`);
  if (kept != null && x.promises >= 2 && kept < 0.5) n.push(`Kept ${x.kept} of ${x.promises} promises. Ask for a post-dated cheque or a UPI payment on the call, not another date.`);
  if (x.avgLate > 7 && a.nextDue) n.push(`Usually pays ${x.avgLate} days late. Send the statement before ${fmtDay(a.nextDue)}, not after.`);
  if (!b.contact_email) n.push('No email on file, so automatic reminders skip them. Add one.');
  if (!n.length && x.avgLate === 0 && x.payments >= 2) n.push('Pays on time. A safe customer to offer more credit.');
  return { score, band: score >= 60 ? 'high' : score >= 30 ? 'watch' : 'low', nudges: n };
}

// Morning digest for owners: once a day from 9 am India time, for workspaces with money outstanding.
async function digestTick(db, { now = Date.now(), force = false } = {}) {
  const hour = new Date(now + 5.5 * 3600e3).getUTCHours();
  if (!force && (hour < 9 || hour >= 19)) return 0;
  const on = today(now);
  let sent = 0;
  for (const ws of await db.prepare('SELECT * FROM workspaces WHERE digest_on AND suspended_at IS NULL AND (last_digest_on IS NULL OR last_digest_on < ?)').all(on)) {
    if (!(await db.prepare('UPDATE workspaces SET last_digest_on = ? WHERE id = ? AND (last_digest_on IS NULL OR last_digest_on < ?)').run(on, ws.id, on)).changes) continue;
    const books = await db.prepare('SELECT * FROM books WHERE workspace_id = ? AND archived_at IS NULL').all(ws.id);
    const d = await board(db, books, on);
    if (!d.totals.outstanding) continue;
    const by = new Map(d.rows.map(([b, a]) => [b.id, [b, a]]));
    const replies = await db.prepare("SELECT b.name, a.text FROM activities a JOIN books b ON b.id = a.book_id WHERE b.workspace_id = ? AND a.user_id IS NULL AND a.kind IN ('customer', 'promise') AND a.created_at > ? ORDER BY a.id LIMIT 20").all(ws.id, now - 864e5);
    const promisedToday = d.rows.filter(([b, a]) => b.promise_on === on && a.outstanding);
    const t = d.totals, list = (title, xs) => xs.length ? `\n${title}\n${xs.join('\n')}\n` : '';
    const text = `Good morning. Here is ${ws.name} on ${fmtDay(on)}.\n\n` +
      `Outstanding ${rupees(t.outstanding)}; overdue ${rupees(t.overdue)} across ${t.late} customer${t.late === 1 ? '' : 's'}. Collected this month: ${rupees(t.collected)}.\n` +
      list('Promised to pay today:', promisedToday.map(([b, a]) => `• ${b.name}: ${rupees(a.outstanding)}`)) +
      list('Replies from customers since yesterday:', replies.map(r => `• ${r.name}: ${r.text}`)) +
      list('Call first today:', d.queue.slice(0, 5).map(id => `• ${by.get(id)[0].name}: ${by.get(id)[1].reason}`)) +
      `\nOpen today's list: ${cfg.APP_URL}/#/w/${ws.id}/today\n\nYou get this email because you own this workspace. Turn it off in Settings.`;
    const owners = await db.prepare("SELECT u.email FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? AND m.role = 'owner' AND u.email_verified_at IS NOT NULL").all(ws.id);
    for (const o of owners) { try { await sendMail(o.email, `${ws.name}: ${rupees(t.overdue)} overdue, ${d.queue.length} to call today`, text); sent++; } catch (e) { console.error('digest failed:', e.message); } }
  }
  return sent;
}

module.exports = { today, daysLate, addDays, fmtDay, rupees, board, risk, digestTick, STOP_DAYS, linkUrl, linkToken, bookByToken, openInvoices, statement, upiLink, reminderText, sendReminder, parseDays, remindTick };
