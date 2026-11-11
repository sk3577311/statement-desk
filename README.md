# Statement Desk

Receivables follow-up for Indian businesses. Import unpaid invoices from Tally or Excel, send each customer their statement of account with a UPI pay button, and let polite email reminders go out before and after every due date. Your team logs calls and payment promises, and everyone sees the ageing.

- **A workspace is a company.** It holds **customers** (stored as `books`), each with open invoices, payments, follow-up notes, a promise-to-pay date and assigned staff.
- **Statement links.** Every customer has a private link (`/#/s/<token>`) that shows their unpaid invoices, the total, a UPI QR and button, and the MSMED 45-day / 43B(h) notice if the company added its Udyam number. No sign-in needed; a new link revokes the old one.
- **Reminders.** Off by default. When on (paid plans and the trial), a customer with overdue or soon-due invoices gets one email on each configured day (default `-3,1,7,15,30` days from due), between 9 am and 7 pm India time, at most once a day. Promises and per-customer pauses hold reminders.

**What the server stores:** accounts, roles, customer names and contact details, invoice numbers, dates, amounts, payments and follow-up notes, plus an activity log. The import file itself is read in the browser and never uploaded: only the columns we use (customer, email, invoice number, dates, amount, balance) are sent. Narration and other columns stay on the user's computer.

"Statement Desk" is a placeholder name (`APP_NAME`). Check trademarks and domains before you use it.

---

## Run it locally

You need Node 22 and a Postgres database. The quickest local one is Docker:

```bash
docker run -d --name sd-pg -p 5432:5432 -e POSTGRES_HOST_AUTH_METHOD=trust postgres:16
docker exec sd-pg createdb -U postgres statement_desk
```

```bash
npm install
npm run build          # copies the xlsx library and fonts into web/
npm run dev            # http://localhost:3000 (uses postgres://postgres@127.0.0.1:5432/statement_desk unless DATABASE_URL is set)
```

Tables are created automatically on start (versioned migrations in `server/db.js`).

In development, emails such as confirmation links, invites and reminders are printed in the terminal, and payments run in **test mode**: the Upgrade button simulates a successful payment. `POST /api/dev/tick` runs the reminder job immediately.

## Demo

```bash
npm run seed:demo              # prints three logins with random passwords
npm run seed:demo -- --reset   # recreate the demo and get new passwords
```

This creates "Demo · Rao Distributors" (Business plan, 8 invented customers with invoices in every ageing bucket, part payments, a promise, a paused customer and follow-up notes). It gives you three logins: owner (sees everything), staff (5 assigned customers) and viewer (2 customers, read-only). The seed refuses to run in production unless you pass `--allow-production`, for a dedicated demo server.

## Tests

```bash
npm run test:api       # security/API + demo-seed tests (node:test; needs Postgres, see TEST_DATABASE_ADMIN_URL)
npm run test:e2e       # browser journey (Python Playwright + Chromium + openpyxl)
```

## What is in it

| Area | What it does |
|---|---|
| Receivables board | Outstanding, overdue, promised and collected this month; ageing bar (not due, 1–30, 31–60, 61–90, 90+); customers sorted by overdue with next step and assigned staff |
| Import | Tally "Bills Receivable" / outstanding export or any Excel/CSV with customer, invoice, dates and amount. Preview before saving; re-importing updates balances and closes invoices that are no longer listed |
| Customer page | Invoices, payments (oldest-first or per invoice, undo), follow-up log (note, call, promise), statement link, reminder pause, assignment |
| Reminders | Scheduled emails with the statement link; reply-to set per workspace; logged on the customer |
| Today | Ranked call list: broken promises, promises due today, stop-supply, GST deadlines, then most overdue. Keys 1/2/3 or swipe for Called / Promise / Skip |
| Command bar | Ctrl+K / ⌘K: "pay 30k kiran", "call nova", "promise mehta 20 nov", "wa kiran"; amounts in k, L, cr. Payments can be undone from the toast |
| Bank matching | Excel/CSV bank statement read in the browser; credits matched by name, invoice number and amount, confirmed in one click; references already recorded are flagged |
| Statement replies | On their link the customer can promise a date, report a payment with its UTR, or question an invoice; each lands in the follow-up log |
| Morning digest | 9 am email to owners: money due, promises due today, customer replies, who to call |
| GST and MSME | Invoices 150–179 days old flagged (CGST Rule 37, 180 days). With a Udyam number: interest at 3× the RBI bank rate (`RBI_BANK_RATE`, default 5.5), compounded monthly, and a printable Samadhaan case pack |
| Credit limits | Per customer; over the limit or 60 days late shows "Hold supply" |
| WhatsApp | Opens the user's own WhatsApp with the reminder and statement link typed in, and logs it |
| Forecast | Cash expected over the next 4 weeks from promises and each customer's usual lateness; payment habits (days late, promises kept) |
| Sign-up / sign-in | Email confirmation required; no account enumeration; scrypt password hashing; common and email-based passwords refused |
| Sessions | Server-side, random 256-bit tokens stored hashed; `HttpOnly`, `SameSite=Lax`, `Secure` + `__Host-` prefix on HTTPS; 12 h idle / 7 day max; list and revoke devices |
| Two-step sign-in | TOTP, recovery codes, replay protection; owners can require it for the whole workspace; secrets encrypted at rest (AES-256-GCM) |
| Brute force | Per-IP and per-account rate limits; account lockout after 8 failures; statement links rate limited |
| CSRF | Same-origin check on every state change, plus a per-session token header, plus JSON-only bodies |
| Authorisation | Roles: Owner, Admin, Staff (member), Viewer. Staff and viewers see only customers assigned to them. Every query is scoped to the workspace; other tenants' IDs return 404 |
| Audit | Append-only activity log per workspace (sign-ins, role changes, imports, payments, promises, reminders) |
| Plans | Free (10 customers, 1 seat, manual statements only) / Pro ₹499 (250 customers, 3 seats) / Business ₹2,499 (2,500 customers, 15 seats); limits enforced on the server. **Prices are placeholders.** |
| Billing | Razorpay Subscriptions: checkout signature verified, webhook HMAC verified, duplicate and out-of-order events ignored, cancel at period end |
| Data rights | Download my data, delete account, delete workspace |
| Operator console | For you (`OPERATOR_EMAILS`, two-step sign-in required): MRR, sign-ups, workspaces, suspend/reinstate. Shows no customer data |
| Headers | Strict CSP (no inline scripts), HSTS, frame-ancestors none, nosniff, no third-party fonts or trackers |

## Deploy

**Free launch:** follow [DEPLOY.md](DEPLOY.md) (Render + Neon Postgres + Brevo + GitHub Actions backups, security scans and a wake-up cron, ₹0).

General notes: the app is one Node process on Postgres. Rate limits and the reminder timer live in that process, so run a single instance.

1. **Server.** Render (see DEPLOY.md), or a VPS with Caddy in front for HTTPS (`Caddyfile.example`). The `Dockerfile` builds a production image.
2. **Environment.** Copy `.env.example`. Production refuses to start without an https `APP_URL`, `DATABASE_URL`, `APP_ENCRYPTION_KEY`, and `RESEND_API_KEY`, `BREVO_API_KEY` or `SMTP_URL`. **Back up `APP_ENCRYPTION_KEY`**: losing it breaks every user's two-step sign-in.
3. **Email.** Set up SPF, DKIM and DMARC on your domain, or reminders will land in spam. Brevo's free plan allows about 300 emails a day; upgrade before customers depend on reminders.
4. **Backups.** `.github/workflows/backup.yml` takes a nightly encrypted `pg_dump` once two secrets are set (see DEPLOY.md). Invoice data now lives on the server, so test a restore before launch.
5. **Razorpay.** Create two monthly plans (Pro, Business) and put their IDs in `RAZORPAY_PLAN_PRO` and `RAZORPAY_PLAN_FIRM`. Add a webhook at `https://YOUR_DOMAIN/api/billing/webhook` for the `subscription.*` events, with a secret in `RAZORPAY_WEBHOOK_SECRET`.
6. **You.** Sign up with an email in `OPERATOR_EMAILS`, turn on two-step sign-in, then open the Operator console.

## Before you charge anyone (not built, or not code)

- **Validate demand.** Show the board and a statement link to 10 distributors, wholesalers or agencies who chase payments. Ask what they use today (Tally + WhatsApp + Excel, usually) and whether ₹499 / ₹2,499 is plausible.
- **Legal pages.** Add your legal entity name, a grievance contact for the DPDP Act, and have a lawyer review the privacy policy and terms. You are now a processor of your customers' invoice data.
- **GST.** GST tax invoices are not generated here. Check with a CA.
- **Not built:** automatic WhatsApp (needs a Meta WhatsApp Business account; today's button opens the user's own WhatsApp with the reminder typed in) or SMS reminders, bank feeds (bank statements are matched from a downloaded file), Tally live sync, payment-gateway links per invoice, credit notes, multi-currency, CAPTCHA, passkeys/SSO, plan switching without cancelling, GST invoices, multi-instance scaling, an independent security review.

## Layout

```
server/            Express app: config, Postgres layer + migrations (db.js), auth/crypto, security middleware,
                   collections.js (reminder job, statement text), routes/
web/               App shell (index.html, app.js, app.css); build output goes to vendor/ and fonts/
scripts/           build-web.js, seed-demo.js
tests/             api.test.js, seed.test.js, e2e.py
```
