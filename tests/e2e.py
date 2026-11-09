"""Browser end-to-end test of the hosted product. Run: python3 tests/e2e.py  (needs: pip install playwright; a Chromium)."""
import hmac, hashlib, base64, struct, time, json, os, re, signal, socket, subprocess, sys, tempfile, urllib.request
from playwright.sync_api import sync_playwright

R = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(R, '..')
SHOTS = os.path.join(R, 'shots'); os.makedirs(SHOTS, exist_ok=True)
s = socket.socket(); s.bind(('127.0.0.1', 0)); PORT = s.getsockname()[1]; s.close()
BASE = f'http://127.0.0.1:{PORT}'
DBURL = subprocess.check_output(['node', os.path.join(R, 'pg-test-db.js'), 'create']).decode().strip()
env = {**os.environ, 'NODE_ENV': 'test', 'PORT': str(PORT), 'APP_URL': BASE, 'DATABASE_URL': DBURL, 'SCRYPT_N': '16384', 'IP_LIMIT_SCALE': '50', 'OPERATOR_EMAILS': 'owner@firm.example', 'TRIAL_DAYS': '0'}
srv = subprocess.Popen(['node', os.path.join(ROOT, 'server', 'index.js')], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
for _ in range(100):
    try: urllib.request.urlopen(BASE + '/healthz'); break
    except Exception: time.sleep(0.1)

results = []
def check(name, cond, detail=''):
    results.append((name, bool(cond))); print(('PASS ' if cond else 'FAIL ') + name + (f'  [{detail}]' if detail else ''))
def outbox():
    return json.load(urllib.request.urlopen(BASE + '/api/dev/outbox'))['mail']
def link(to, kind):
    m = [x for x in outbox() if x['to'] == to and f'/#/{kind}/' in x['text']][-1]
    return re.search(r'(http\S+/#/' + kind + r'/[A-Za-z0-9_-]+)', m['text']).group(1)
def totp(secret, t=None):
    key = base64.b32decode(secret + '=' * (-len(secret) % 8))
    c = int((t or time.time()) // 30); d = hmac.new(key, struct.pack('>Q', c), hashlib.sha1).digest(); o = d[-1] & 15
    return str((struct.unpack('>I', d[o:o + 4])[0] & 0x7fffffff) % 1000000).zfill(6)

PW = 'my firm password 2026'
csp_errors = []
try:
    with sync_playwright() as p:
        b = p.chromium.launch()
        ctx = b.new_context(viewport={'width': 1280, 'height': 860})
        pg = ctx.new_page()
        pg.on('console', lambda m: csp_errors.append(m.text) if 'Content Security Policy' in m.text else None)
        pg.on('pageerror', lambda e: csp_errors.append('pageerror: ' + str(e)))

        # Sign up as a firm owner
        pg.goto(BASE + '/#/signup')
        pg.fill('#name', 'Asha Rao'); pg.fill('#email', 'owner@firm.example'); pg.fill('#password', PW); pg.fill('#wsname', 'Rao & Associates')
        pg.click('button[type=submit]')
        pg.wait_for_selector('text=Check your email')
        check('signup asks to confirm email', True)
        pg.goto(link('owner@firm.example', 'verify')); pg.wait_for_selector('text=Email confirmed')
        pg.click('a:has-text("Sign in")')
        pg.fill('#email', 'owner@firm.example'); pg.fill('#password', PW); pg.click('button[type=submit]')
        pg.wait_for_selector('h1:has-text("Clients for")')
        check('owner lands on the client board', pg.is_visible('text=Add your first client'))
        check('admin is nudged to turn on two-step sign-in', pg.is_visible('text=Turn on two-step sign-in'))
        pg.screenshot(path=os.path.join(SHOTS, 'board_empty.png'))

        # Free plan allows one client; add it, then hit the limit
        pg.click('button:has-text("Add client")')
        pg.fill('#b-name', 'Kiran Textiles'); pg.fill('#b-email', 'accounts@kiran.example')
        pg.click('.dialog button:has-text("Add")')
        pg.wait_for_selector('h1:has-text("Kiran Textiles")')
        wid = pg.url.split('/w/')[1].split('/')[0]; bid = pg.url.split('/books/')[1]
        pg.goto(BASE + f'/#/w/{wid}'); pg.wait_for_selector('td.name a:has-text("Kiran Textiles")')
        pg.click('button:has-text("Add client")'); pg.fill('#b-name', 'Second Client'); pg.click('.dialog button:has-text("Add")')
        pg.wait_for_selector('.dialog .err')
        check('plan limit shown when adding beyond Free', 'Free plan includes 1 client' in pg.inner_text('.dialog .err'), pg.inner_text('.dialog .err'))
        pg.click('.dialog button:has-text("Cancel")')

        # Upgrade in test mode
        pg.goto(BASE + f'/#/w/{wid}/billing'); pg.wait_for_selector('text=Test mode')
        pg.click('button:has-text("Upgrade to Firm")'); pg.click('button:has-text("Simulate successful payment")')
        pg.wait_for_selector('text=You are on Firm')
        check('test-mode upgrade to Firm', True)
        pg.goto(BASE + f'/#/w/{wid}'); pg.wait_for_selector('h1:has-text("Clients for")')
        pg.click('button:has-text("Add client")'); pg.fill('#b-name', 'Mehta Foods'); pg.click('.dialog button:has-text("Add")')
        pg.wait_for_selector('h1:has-text("Mehta Foods")')
        check('second client allowed after upgrade', True)

        # Status on the board
        pg.goto(BASE + f'/#/w/{wid}'); pg.wait_for_selector('select.status-sel')
        pg.select_option('select[aria-label="Status for Kiran Textiles"]', 'received'); pg.wait_for_timeout(500)
        pg.wait_for_selector('.statbar')
        check('monthly status saved', '1' in pg.inner_text('.statbar button:nth-child(2) .v'))

        # Explorer for Kiran Textiles: load a statement in the browser, save a merchant rule
        pg.goto(BASE + f'/explorer.html?w={wid}&b={bid}')
        pg.wait_for_selector('.hostbar a:has-text("Back to Kiran Textiles")')
        check('explorer opens inside the book with no sample data', not pg.is_visible('#sample-banner') and pg.is_hidden('#dash'))
        pg.set_input_files('#file', os.path.join(R, 'tracker_sep2026.xlsx')); pg.click('#process')
        pg.wait_for_selector('#status.ok')
        check('statement processed in browser', 'Imported 127' in pg.inner_text('#status'))
        pg.fill('#q', 'rahul kumar'); pg.wait_for_timeout(400)
        sel = pg.query_selector('select.cat-sel'); sel.select_option('transfer')
        pg.wait_for_selector('#toast:not([hidden]) button'); pg.click('#toast button')
        pg.wait_for_selector('.hostbar-status:has-text("Rules saved to this book")', timeout=5000)
        check('merchant rule saved to the server', True)
        pg.click('#exp-csv') if False else None
        pg.screenshot(path=os.path.join(SHOTS, 'explorer_hosted.png'))
        # PDF reading under the strict CSP (pdf.js loaded from same origin)
        pg.set_input_files('#file', os.path.join(R, 'statement_aug2026.pdf')); pg.click('#process')
        pg.wait_for_selector('#status.ok, #status.err', timeout=20000)
        check('PDF statement reads under strict CSP', 'Imported 67' in pg.inner_text('#status'), pg.inner_text('#status')[:100])

        # Reload: the rule comes back from the server and applies to a different month's statement
        pg.reload(); pg.wait_for_selector('.hostbar')
        pg.set_input_files('#file', os.path.join(R, 'other_bank_oct2026.csv')); pg.click('#process'); pg.wait_for_selector('#status.ok')
        cats = pg.evaluate("() => window.__bte.S.ds.txns.filter(t => t.name === 'Rahul Kumar').map(t => t.cat)")
        check('saved rule applies to next month after reload', cats and all(c == 'transfer' for c in cats), str(cats[:3]))

        # Privacy: no statement content in the database
        raw = subprocess.check_output(['node', os.path.join(R, 'pg-test-db.js'), 'dump', DBURL])  # every row of every table
        leaks = [w for w in [b'UPI/DR', b'swiggy@ybl', b'ACME TECHNOLOGIES', b'MG ROAD', b'1,85,000', b'185000', b'Boundary'] if w in raw]
        check('server database holds no statement lines, amounts or references', not leaks, str(leaks))
        check('only the merchant name rule is stored', b'rahul kumar' in raw)

        # Team: invite a staff member; they only see assigned clients
        pg.goto(BASE + f'/#/w/{wid}/team'); pg.wait_for_selector('#inv-email')
        pg.fill('#inv-email', 'staff@firm.example'); pg.select_option('#inv-role', 'member'); pg.click('button:has-text("Send invitation")')
        pg.wait_for_selector('td:has-text("staff@firm.example")')
        staff_ctx = b.new_context(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True)
        sp = staff_ctx.new_page()
        sp.on('console', lambda m: csp_errors.append(m.text) if 'Content Security Policy' in m.text else None)
        sp.goto(link('staff@firm.example', 'invite')); sp.wait_for_selector('text=You have been invited')
        sp.click('a:has-text("Create an account")')
        sp.fill('#name', 'Vikram'); sp.fill('#email', 'staff@firm.example'); sp.fill('#password', 'ledger review 2026'); sp.click('button[type=submit]')
        try: sp.wait_for_selector('h1:has-text("Clients for")', timeout=8000)
        except Exception:
            sp.screenshot(path=os.path.join(SHOTS, 'debug_staff.png')); print('DEBUG url', sp.url, '\n', sp.inner_text('body')[:600]); raise
        check('invited staff joins without a separate email check', 'Rao & Associates' in sp.text_content('.dock'))
        check('staff sees no clients until assigned', sp.is_visible('text=No clients assigned to you yet'))
        check('staff has no billing or activity menu', not sp.is_visible('a:has-text("Billing")') and not sp.is_visible('a:has-text("Activity")'))
        pg.goto(BASE + f'/#/w/{wid}/books/{bid}'); pg.wait_for_selector('text=Assigned staff')
        pg.check('label:has-text("Vikram") input'); pg.click('button:has-text("Save assignment")'); pg.wait_for_selector('#toast:has-text("Assignment saved")')
        sp.reload(); sp.wait_for_selector('td.name a:has-text("Kiran Textiles")')
        check('staff sees the assigned client only', not sp.is_visible('text=Mehta Foods'))
        ow = sp.evaluate('document.documentElement.scrollWidth - innerWidth')
        check('board fits a phone screen (table scrolls inside its box)', ow <= 0, f'{ow}px')
        sp.screenshot(path=os.path.join(SHOTS, 'board_mobile_staff.png'), full_page=True)
        r = sp.evaluate(f"async () => (await fetch('/api/w/{wid}/billing')).status")
        check('staff blocked from billing API', r == 403)

        # Activity log
        pg.goto(BASE + f'/#/w/{wid}/activity'); pg.wait_for_selector('td:has-text("Opened a statement")')
        txt = pg.inner_text('table')
        check('activity log records statement opens with counts only', 'Opened a statement' in txt and '127 rows, xlsx' in txt and 'Updated merchant rules' in txt)

        # Two-step sign-in via the UI
        pg.goto(BASE + '/#/account'); pg.click('button:has-text("Set up two-step sign-in")')
        pg.wait_for_selector('img.qr')
        secret = pg.inner_text('code').replace(' ', '')
        pg.fill('#mfa-code', totp(secret)); pg.click('button:has-text("Turn on")')
        pg.wait_for_selector('text=Save your recovery codes')
        check('two-step sign-in enabled, recovery codes shown once', len(pg.query_selector_all('.codes span')) == 10)
        pg.click('button:has-text("I saved them")')
        pg.click('.dk.me'); pg.click('.sheet button:has-text("Sign out")'); pg.wait_for_selector('h1:has-text("Sign in")')
        pg.fill('#email', 'owner@firm.example'); pg.fill('#password', PW); pg.click('button[type=submit]')
        pg.wait_for_selector('h1:has-text("Two-step sign-in")')
        pg.fill('#code', totp(secret, time.time() + 30)); pg.click('button[type=submit]')
        pg.wait_for_selector('h1:has-text("Clients for")')
        check('sign-in now needs the authenticator code', True)
        pg.screenshot(path=os.path.join(SHOTS, 'board_desktop.png'))

        # Operator console (owner email is listed as operator and now has MFA)
        pg.goto(BASE + '/#/ops'); pg.wait_for_selector('h1:has-text("Operator console")')
        check('operator console shows MRR and workspaces', 'Rao & Associates' in pg.inner_text('table') and '₹2,499' in pg.inner_text('.main'))
        check('operator view has no client names', 'Kiran Textiles' not in pg.inner_text('.main'))

        check('no Content Security Policy violations or page errors', not csp_errors, '; '.join(csp_errors[:3]))
        b.close()
finally:
    srv.send_signal(signal.SIGTERM); srv.wait(5)
    subprocess.run(['node', os.path.join(R, 'pg-test-db.js'), 'drop', DBURL])
    err = srv.stderr.read().decode()
    if err.strip(): print('server stderr:', err[-2000:])

fails = [r for r in results if not r[1]]
print(f'\n{len(results) - len(fails)}/{len(results)} passed')
sys.exit(1 if fails else 0)
