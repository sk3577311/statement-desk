# Statement Desk — notes for Claude

Multi-tenant SaaS for monthly bank-statement review (accounting firms + individuals). Node 22 + Express + Postgres (node-postgres), vanilla JS front end, no framework build. Free hosting: Render + Neon + Brevo (see DEPLOY.md).

## Commands
- `npm install && npm run build` — build copies libraries/fonts into `web/` and writes `dist/bank-explorer.html`. Re-run after editing anything in `explorer-src/`.
- `npm run dev` — http://localhost:3000 (emails print to the terminal; payments are simulated).
- `npm run seed:demo` — demo firm + 3 logins (passwords printed once); `-- --reset` to recreate.
- Tests need Postgres: each run creates and drops its own `sd_test_*` database via `TEST_DATABASE_ADMIN_URL` (default `postgres://postgres@127.0.0.1:5432/postgres`).
- `npm run test:api` — security/API + demo-seed tests (node:test). Must stay green.
- `npm run test:e2e` — browser journey (Python Playwright). Needs `pip install playwright && python -m playwright install chromium`.
- `npm run test:explorer` — offline explorer regression (53 checks). Regenerate fixtures with `python3 tests/explorer/gen_tests.py`.

## Non-negotiable rules
1. **Statement data never reaches the server.** No transaction lines, amounts, balances, descriptions or reference numbers in any request, log or table. Only merchant-name rules, own-account keywords, counts and file types. `PUT /rules` rejects per-entry overrides; `tests/e2e.py` dumps every table and checks for statement text. Keep both.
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
- `server/routes/` auth, me (account/MFA/sessions/data rights), workspace (members, invites, books, months, rules, audit), billing (Razorpay), ops (operator console).
- `explorer-src/app.js` statement parser + dashboard (shared by hosted page and offline file); `explorer-src/host.js` connects it to the API.
- Plans and prices: `PLANS` in `server/support.js` (prices are placeholders).
