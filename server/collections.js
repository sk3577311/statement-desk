'use strict';
// Receivables: statements of account, customer links, UPI payment links and reminder emails.
const crypto = require('node:crypto');
const cfg = require('./config');
const { effectivePlan, sendMail } = require('./support');

// India time, as YYYY-MM-DD. Due dates and reminder days are counted in it.
const today = (ms = Date.now()) => new Date(ms + 5.5 * 3600e3).toISOString().slice(0, 10);
const daysLate = (due, on = today()) => Math.round((Date.parse(on) - Date.parse(due)) / 864e5);
const rupees = paise => '₹' + (paise / 100).toLocaleString('en-IN', { minimumFractionDigits: paise % 100 ? 2 : 0, maximumFractionDigits: 2 });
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
function statement(invoices, on = today()) {
  const lines = invoices.map(i => ({ id: i.id, number: i.number, issuedOn: i.issued_on, dueOn: i.due_on, amount: i.amount, paid: i.paid, balance: i.amount - i.paid, daysLate: daysLate(i.due_on, on) }));
  return { lines, total: lines.reduce((s, l) => s + l.balance, 0), overdue: lines.filter(l => l.daysLate > 0).reduce((s, l) => s + l.balance, 0) };
}
// upi:// deep link that opens any UPI app with the payee and amount filled in.
const upiLink = (ws, amount, note) => ws.upi_id ? `upi://pay?${new URLSearchParams({ pa: ws.upi_id, pn: ws.name.slice(0, 50), am: (amount / 100).toFixed(2), cu: 'INR', tn: note.slice(0, 60) })}` : null;

function reminderText(ws, book, st) {
  const late = st.lines.filter(l => l.daysLate > 0);
  const rows = st.lines.map(l => `• ${l.number}  ${rupees(l.balance)}  due ${fmtDay(l.dueOn)}${l.daysLate > 0 ? ` (${l.daysLate} days overdue)` : ''}`).join('\n');
  const subject = late.length ? `Payment reminder from ${ws.name}: ${rupees(st.overdue)} overdue` : `Statement of account from ${ws.name}: ${rupees(st.total)} due`;
  const text = `Dear ${book.name},\n\n` +
    (late.length ? `This is a reminder that ${late.length === 1 ? 'an invoice is' : `${late.length} invoices are`} past due. ` : '') +
    `Here is your statement of account with ${ws.name}.\n\n${rows}\n\nTotal outstanding: ${rupees(st.total)}\n\n` +
    `View the statement${ws.upi_id ? ' and pay by UPI' : ''}: ${linkUrl(book)}\n` +
    (ws.udyam ? `\n${ws.name} is a registered micro or small enterprise (Udyam ${ws.udyam}). Under the MSMED Act, 2006, buyers must pay within 45 days of acceptance; later payments attract compound interest, and the buyer cannot deduct the expense for income tax until it is paid (section 43B(h)).\n` : '') +
    `\nIf you have already paid, please ignore this email or reply with the payment details.\n\nThank you,\n${ws.name}`;
  return { subject, text };
}

// Sends one customer their statement. Returns false when there is nothing to send.
async function sendReminder(db, ws, book, userId = null) {
  const st = statement(await openInvoices(db, book.id));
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

module.exports = { today, daysLate, rupees, linkUrl, linkToken, bookByToken, openInvoices, statement, upiLink, reminderText, sendReminder, parseDays, remindTick };
