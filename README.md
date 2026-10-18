# Statement Desk

Monthly bank-statement review as a product, for two kinds of customer on one data model:

- **Accounting firms (CAs, bookkeepers, tax practitioners).** A workspace holds many **clients**. Each client has a monthly status (awaiting statement → received → in review → done), assigned staff, contact details, notes and saved merchant rules.
- **Individuals.** A workspace with one **account**, which is the Free plan.

**Privacy model:** statements are read in the user's browser and never uploaded. The server stores accounts, roles, client names and contact details, monthly statuses, merchant-name rules ("Rahul Kumar → transfer") and an activity log. It never stores statement lines, amounts, balances or reference numbers. An end-to-end test scans the database file to prove this.

"Statement Desk" is a placeholder name (`APP_NAME`). Check trademarks and domains before you use it.

---

## Run it locally

```bash
npm install
npm run build          # copies libraries and fonts into web/, builds dist/bank-explorer.html
npm run dev            # http://localhost:3000
```

In development, emails such as confirmation links and invites are printed in the terminal, and payments run in **test mode**: the Upgrade button simulates a successful payment.

## Demo

```bash
npm run seed:demo              # prints three logins with random passwords
npm run seed:demo -- --reset   # recreate the demo and get new passwords
```

This creates "Demo · Rao & Associates" (Firm plan, 8 invented clients across all four statuses, assigned staff, merchant rules and activity) and a personal Free workspace. It gives you three logins: owner (sees everything), staff (5 assigned clients) and viewer (2 clients, read-only). Load the invented statements in `demo/statements/` into the explorer. The seed refuses to run in production unless you pass `--allow-production`, for a dedicated demo server.

## Tests

```bash
npm run test:api       # 17 security/API tests (node:test)
npm run test:e2e       # 26 browser checks (Python Playwright + Chromium)
```

## What is in it

| Area | What it does |
|---|---|
| Sign-up / sign-in | Email confirmation required; no account enumeration on sign-up, sign-in or reset; scrypt password hashing (OWASP parameters); common and email-based passwords refused |
| Sessions | Server-side, random 256-bit tokens stored hashed; `HttpOnly`, `SameSite=Lax`, `Secure` + `__Host-` prefix on HTTPS; 12 h idle / 7 day max; list and revoke devices; password change signs out other devices |
| Two-step sign-in | TOTP (any authenticator app), QR setup, replay protection, 10 single-use recovery codes, wrong-code limit; secrets encrypted at rest (AES-256-GCM) |
| Brute force | Per-IP and per-account rate limits; account lockout after 8 failures |
| CSRF | Same-origin check on every state change, plus a per-session token header, plus JSON-only bodies |
| Authorisation | Roles: Owner, Admin, Staff (member), Viewer. Staff and viewers see only clients assigned to them. Every query is scoped to the workspace; other tenants' IDs return 404 |
| Audit | Append-only activity log per workspace (sign-ins, role changes, invites, status changes, rule edits, statement opens with row counts only) |
| Plans | Free (1 book, 1 seat) / Pro ₹499 (15 books, 3 seats) / Firm ₹2,499 (150 books, 15 seats); limits enforced on the server. **Prices are placeholders.** |
| Billing | Razorpay Subscriptions: checkout signature verified, webhook HMAC verified, duplicate and out-of-order events ignored, cancel at period end |
| Data rights | Download my data, delete account, delete workspace |
| Operator console | For you (`OPERATOR_EMAILS`, two-step sign-in required): MRR, sign-ups, workspaces, suspend/reinstate. Shows no client data |
| Headers | Strict CSP (no inline scripts), HSTS, frame-ancestors none, nosniff, no third-party fonts or trackers |
| Free tool | `dist/bank-explorer.html`: the single-file offline explorer. Give it away as a lead magnet |

## Deploy

The app is a single Node process with SQLite, so run **one instance** with a persistent disk. Rate limits are in memory, so a second instance would need Redis and Postgres first.

1. **Server.** A small VPS in an Indian region, or any host with a persistent volume (Render/Railway/Fly). Put Caddy in front for HTTPS (`Caddyfile.example`), or use the platform's TLS. The `Dockerfile` builds a production image; mount `/data`.
2. **Environment.** Copy `.env.example`. Production refuses to start without `APP_URL` on https, `APP_ENCRYPTION_KEY` and `SMTP_URL`. **Back up `APP_ENCRYPTION_KEY`**: losing it breaks every user's two-step sign-in.
3. **Email.** Amazon SES (ap-south-1) or similar. Set up SPF, DKIM and DMARC on your domain, or confirmation emails will land in spam.
4. **Backups.** Stream the SQLite file to S3 with Litestream, or snapshot `/data` nightly. Test a restore before launch.
5. **Razorpay.**
   - Complete account activation.
   - In the Dashboard, create two monthly plans (Pro, Firm) and put their IDs in `RAZORPAY_PLAN_PRO` and `RAZORPAY_PLAN_FIRM`.
   - Add a webhook at `https://YOUR_DOMAIN/api/billing/webhook` for the `subscription.*` events, with a secret in `RAZORPAY_WEBHOOK_SECRET`.
   - Test with test-mode keys first.
6. **You.** Sign up with an email in `OPERATOR_EMAILS`, turn on two-step sign-in, then open the Operator console.

## Before you charge anyone (not built, or not code)

- **Validate demand first.** Show the free offline explorer and the client board to 10 CAs or bookkeepers. Ask what they pay for today, and whether ₹499 / ₹2,499 is plausible. Change prices in `server/support.js`.
- **Legal pages:**
  - Privacy policy, terms, and a refund/cancellation policy.
  - A grievance contact for the DPDP Act.
  - Razorpay will review your website during activation. Have a CA or lawyer review the pages.
- **GST.** Razorpay sends payment receipts, but **GST tax invoices are not generated** here. Check with a CA whether you need to register and invoice.
- **Your employment contract.** Check its IP and moonlighting clauses before launch.
- **Not built:**
  - CAPTCHA on sign-up
  - breached-password checks
  - passkeys or SSO
  - plan switching without cancelling first
  - GST invoices
  - onboarding or lifecycle emails
  - a marketing site
  - multi-instance scaling
  - an independent security review (get one before you have paying firms)
- **PDF parsing.** It has been tested on one synthetic layout only. Collect real (redacted) statements from your first customers and fix layouts one bank at a time. The balance-chain check tells the user when parsing went wrong.

## Layout

```
server/            Express app: config, db schema, auth/crypto, security middleware, routes/
web/               App shell (index.html, app.js, app.css); build output goes to vendor/, explorer/
explorer-src/      Statement explorer source (shared by the hosted page and the offline file)
scripts/           build-web.js
tests/             api.test.js, e2e.py, sample statements (synthetic)
dist/              bank-explorer.html (offline single file)
```
