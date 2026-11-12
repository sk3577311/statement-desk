# Statement Desk — notes for Claude

Multi-tenant SaaS for receivables follow-up (Indian SMEs): import unpaid invoices from Tally/Excel, statement-of-account links with UPI, scheduled email reminders, promises, ageing. A customer is stored as a `book`; amounts are integer paise; dates are 'YYYY-MM-DD' in India time. Node 22 + Express + Postgres (node-postgres), vanilla JS front end, no framework build. Free hosting: Render + Neon + Brevo (see DEPLOY.md).

## Commands
- `npm install && npm run build` — build copies the xlsx library and fonts into `web/`.
- `npm run dev` — http://localhost:3000 (emails print to the terminal; payments are simulated; `POST /api/dev/tick` runs the reminder job).
- `npm run seed:demo` — demo firm + 3 logins (passwords printed once); `-- --reset` to recreate.
- Tests need Postgres: each run creates and drops its own `sd_test_*` database via `TEST_DATABASE_ADMIN_URL` (default `postgres://postgres@127.0.0.1:5432/postgres`).
- `npm run test:api` — security/API + demo-seed tests (node:test). Must stay green.
- `npm run test:e2e` — browser journey (Python Playwright). Needs `pip install playwright openpyxl && python -m playwright install chromium`.

## Non-negotiable rules
1. **Store only what collections needs.** Invoice number, dates, amount, paid, payments and follow-up notes are stored; the import file is parsed in the browser and never uploaded, and other columns (narration, items, GSTIN of third parties) must not be sent. `tests/e2e.py` imports a file with a narration column and dumps every table to prove it never lands. Invoice data never goes into logs or audit `meta` (counts only). Public statement links show only that one customer's open invoices.
2. **Every workspace query is tenant-scoped.** Load via `loadWorkspace` + `bookFor`; return 404 (not 403) for other tenants' IDs. Add a cross-tenant test for every new route.
3. **Permissions live in `PERMS` (`server/support.js`).** Check with `need()` on the route; enforce plan limits on the server, never only in the UI.
4. **Every state-changing route** goes through the CSRF/origin middleware, validates input with zod, and writes an `audit()` entry.
5. **No inline scripts** (CSP is `script-src 'self'`). User text is rendered with `textContent` via `h()` in `web/app.js`; never `innerHTML` with user data.
6. **No third-party requests** except Razorpay Checkout. Fonts and libraries are self-hosted.
7. **Schema changes are new entries in `MIGRATIONS` (`server/db.js`).** Never edit a shipped migration. Database calls are async: `await db.prepare(sql).get/all/run(...)`, `await db.tx(async db => ...)`.
8. **Keep CI green.** Render deploys only when the `test` and `security` jobs pass (`render.yaml` → `autoDeployTrigger: checksPass`).

## Map
- `server/config.js` env; production refuses to start without https `APP_URL`, `DATABASE_URL`, `APP_ENCRYPTION_KEY`, and `RESEND_API_KEY`, `BREVO_API_KEY` or `SMTP_URL`.
- `server/db.js` pool, `?`→`$n` placeholder conversion, transactions, versioned migrations.
- `server/security.js` headers, sessions, CSRF, rate limits. `server/crypto.js` scrypt, AES-GCM, TOTP.
- `server/routes/` auth, me (account/MFA/sessions/data rights), workspace (members, invites, customers, invoices, payments, activities, import, statement links, audit), billing (Razorpay), ops (operator console).
- `server/collections.js` reminder job (`remindTick`), 9 am owner digest (`digestTick`), `board()` (per-customer totals, stop-supply, GST 180-day line, today's ranked queue), `statement()` (MSME interest at 3× `RBI_BANK_RATE`, compounded monthly), statement email text. Public statement GET and customer reply POST are in `server/app.js`.
- `web/app.js` front end: command bar (`parseCommand`/`doAction`), Today queue, bank-statement matching (`parseBank`/`bankMatch`, in the browser), forecast, Samadhaan case pack (`pageCase`).
- Plans and prices: `PLANS` in `server/support.js` (the landing page reads them from `/api/me`; the Razorpay plan amounts must match).
