# Launch for free

Everything here costs ₹0. The one optional cost is your own domain name. Until you have one, the app runs at `https://<name>.onrender.com`.

| Piece | Service (free plan) | Limits that matter |
|---|---|---|
| App server | Render web service, Singapore | Sleeps after 15 min without visitors; the first request then takes about a minute. 750 instance hours a month (enough for one always-on service). 0.1 CPU, 512 MB. No disk, which is why the database is elsewhere. Outgoing SMTP ports are blocked, which is why email uses an HTTP API |
| Database | Neon Postgres, Singapore (`aws-ap-southeast-1`) | 1 GB storage, 100 compute-hours a month, sleeps after 5 min idle, 6-hour point-in-time restore |
| Email | Brevo or Resend HTTP API | Brevo free: about 300 emails a day; Resend free: about 100 a day. Reminders count against this, so upgrade before customers rely on them |
| Backups | GitHub Actions (this repo) | Nightly encrypted dump, kept 30 days |
| Security checks | GitHub Actions + Dependabot | Tests, dependency audit, secret scan, static analysis on every push. Render only deploys when they all pass |

Data is stored in Singapore (no Indian region is offered on either free plan). Say so in your privacy policy.

---

## 1. Lock down your accounts first

Turn on two-step sign-in on **GitHub, Render, Neon, Resend** and, later, **Razorpay**. Use a personal email, not your work one, for every account and for the app's operator login.

## 2. Database: Neon
1. Sign up at neon.com. Create a project named `statement-desk`, region **Asia Pacific (Singapore)**, Postgres 17.
2. On **Connect**, copy two connection strings:
   - **Pooled** (host contains `-pooler`) → this is `DATABASE_URL` for the app.
   - **Direct** (no `-pooler`) → this is `BACKUP_DATABASE_URL` for backups.
3. The app creates its tables on first start; you run nothing by hand.

## 3. Email: Resend (or Brevo)
1. Sign up at resend.com and create an API key (**API Keys**, sending access). Keep it for step 4.
2. Without your own domain, Resend only lets you send from `onboarding@resend.dev`, and only to your own Resend account email. That is enough for the operator login and testing. Before real customers, add your domain under **Domains** and publish the DKIM/SPF records it shows.
3. Brevo also works: set `BREVO_API_KEY` instead of `RESEND_API_KEY` (verify a sender under **Senders, domains & dedicated IPs**, key under **SMTP & API**).

## 4. App: Render
1. Sign up at render.com with GitHub and give it access to `statement-desk` only.
2. Click **New → Blueprint** and pick the repo. Render reads `render.yaml` and asks for these values:
   - `APP_URL`: `https://statement-desk.onrender.com`. If Render says the name is taken, use the URL it gives you, exactly, with no trailing slash.
   - `DATABASE_URL`: the Neon **pooled** string
   - `RESEND_API_KEY`: from step 3
   - `MAIL_FROM`: `Statement Desk <onboarding@resend.dev>` for now, later an address on your verified domain
   - `OPERATOR_EMAILS`: your personal email
   - Razorpay fields: leave empty for now. Payments stay switched off in production until you fill them.
   - Optional `RBI_BANK_RATE`: the RBI bank rate in percent (default 5.5). MSME interest is three times this; update it when the RBI changes the rate.
3. Click **Apply**. The first deploy waits for GitHub CI to pass.
4. Open **Environment** for the service. Copy `APP_ENCRYPTION_KEY` (generated for you) into your password manager. If it is lost, every user's two-step sign-in stops working.

## 5. Check it works
- `https://<your-app>/livez` returns `{"ok":true}`, and `/healthz` returns `{"ok":true,"db":true}`.
- Sign up with your operator email, confirm the email, sign in, turn on two-step sign-in, then open **Operator console**.
- Paste your URL into Mozilla Observatory (observatory.mozilla.org) and SSL Labs (ssllabs.com/ssltest). Both are free, and both should show the strict headers and HTTPS.

## 6. Backups (5 minutes, do not skip)
In GitHub, open the repo's **Settings → Secrets and variables → Actions** and add two secrets:
- `BACKUP_DATABASE_URL`: the Neon **direct** string
- `BACKUP_PASSPHRASE`: a long random passphrase, saved in your password manager

Then go to **Actions → Backup → Run workflow** once and check that an artifact appears. Do one test restore into a spare Neon branch before your first customer:
```bash
gpg --batch --passphrase "$BACKUP_PASSPHRASE" -d backup.sql.gz.gpg | gunzip | psql "$RESTORE_DATABASE_URL"
```

## 7. Reminders and cold starts
Reminders are sent by a timer inside the app, so the app must be awake during the day. `.github/workflows/wake.yml` requests `/healthz` four times a day between 9 am and 6 pm India time, which wakes Render and runs the reminder job. For no cold starts at all:
Create a free job at cron-job.org that requests `https://<your-app>/livez` every 10 minutes. `/livez` never touches the database, so Neon still sleeps and keeps its compute hours. This uses about 744 of Render's 750 free hours, so it only works for one service.

## 8. Optional: your own domain (paid, a few hundred rupees a year)
1. Buy the domain and put its DNS on Cloudflare (free).
2. Add it under the service's **Custom Domains** on Render, and create the DNS record Render shows.
3. Change `APP_URL` to the new address.
4. Verify the domain in Resend (add its DKIM/SPF records).

## When to start paying
- **First paying customer:** move Render to its smallest paid plan. A one-minute cold start is not acceptable to someone paying you.
- **Neon storage near 1 GB, or compute hours running out:** move to Neon's paid plan.
- **More than 300 emails a day:** Brevo or Resend paid, or Amazon SES. Reminders hit this sooner than sign-up emails did.

## Taking payments (when you have pilots)
1. Activate Razorpay; it will review your website, so publish privacy, terms and refund pages first.
2. Create two monthly plans (Pro, Business) and put their IDs in `RAZORPAY_PLAN_PRO` and `RAZORPAY_PLAN_FIRM`.
3. Add a webhook to `https://<your-app>/api/billing/webhook` for `subscription.*` events, with a secret in `RAZORPAY_WEBHOOK_SECRET`.
4. Test end to end with test-mode keys before switching to live keys.

## What the free security setup covers, and what it does not
**Covered:**
- Every push runs the security test suite.
- `npm audit` fails the build on high or critical issues in production dependencies.
- gitleaks blocks committed secrets.
- Semgrep community rules check for known-dangerous code patterns.
- Dependabot opens update pull requests weekly.
- Render deploys only when all of these pass.

**Not covered:** a human penetration test. GitHub's own code scanning and secret scanning are paid for private repositories, which is why the open-source tools above are used instead. Before your first paying customer, run OWASP ZAP (free) against the live site, and get an independent review when revenue allows.


## Email that reaches the inbox

Reminders go to your customers' customers' inboxes, so authentication matters more than for sign-up emails.

1. Send from your own domain: `MAIL_FROM=Statement Desk <no-reply@yourdomain.in>`, with that domain verified in Resend (or Brevo).
2. Publish the DKIM, SPF and MX records the provider shows, plus a DMARC record such as `v=DMARC1; p=none; rua=mailto:you@yourdomain.in`.
3. Run `npm run check:mail -- yourdomain.in`. It reports SPF, DKIM and DMARC and exits non-zero if any is missing. DNS changes can take a while to show up, and some resolvers cache a "not found" answer, so re-run before assuming a record is wrong.
4. Send a test reminder to a Gmail and an Outlook address. In Gmail, "Show original" should read `SPF: PASS`, `DKIM: PASS`, `DMARC: PASS`.
5. After a few clean weeks, tighten DMARC to `p=quarantine`.
6. Reminders carry a `List-Unsubscribe` header that points at the business's reply-to address, so customers who ask to stop can do it from their mail app. Honour those replies by pausing reminders for that customer.
