"""Browser end-to-end test of the hosted product. Run: python3 tests/e2e.py  (needs: pip install playwright openpyxl; a Chromium)."""
import hmac, hashlib, base64, struct, time, json, os, re, signal, socket, subprocess, sys, tempfile, urllib.request, datetime
from playwright.sync_api import sync_playwright
import openpyxl

R = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(R, '..')
SHOTS = os.path.join(R, 'shots'); os.makedirs(SHOTS, exist_ok=True)
s = socket.socket(); s.bind(('127.0.0.1', 0)); PORT = s.getsockname()[1]; s.close()
BASE = f'http://127.0.0.1:{PORT}'
DBURL = subprocess.check_output(['node', os.path.join(R, 'pg-test-db.js'), 'create']).decode().strip()
env = {**os.environ, 'NODE_ENV': 'test', 'PORT': str(PORT), 'APP_URL': BASE, 'DATABASE_URL': DBURL, 'SCRYPT_N': '16384', 'IP_LIMIT_SCALE': '50', 'OPERATOR_EMAILS': 'owner@rao.example', 'TRIAL_DAYS': '0'}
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

# A Tally-style Bills Receivable export: a title row, bills grouped under the party, a narration column and a total row.
today = (datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(hours=5.5)).date()
D = lambda n: today + datetime.timedelta(days=n)
NARRATION = 'SECRET-NARRATION-7731'
TMP = tempfile.mkdtemp()
XLSX = os.path.join(TMP, 'bills_receivable.xlsx')
wb = openpyxl.Workbook(); ws = wb.active
for row in [['Rao Traders'], ['Bills Receivable'], [],
            ['Date', 'Ref. No.', "Party's Name", 'Email', 'Opening Amount', 'Pending Amount', 'Due on', 'Narration'],
            [D(-45), 'INV-1041', 'Sharma Traders', 'accounts@sharma.example', 118000, 118000, D(-15), NARRATION],
            [D(-25), 'INV-1077', '', '', 54000, 24000, D(5), ''],
            [D(-20), 'INV-1102', 'Nova Retail LLP', '', 86500, 86500, D(10), ''],
            [D(-33), 'INV-1090', 'Kapoor & Sons', 'ap@kapoor.example', 42000, 42000, D(-3), ''],
            ['Grand Total', '', '', '', 300500, 270500, '', '']]:
    ws.append(row)
wb.save(XLSX)

PW = 'my company password 2026'
errors = []
def watch(page):
    page.on('console', lambda m: errors.append(m.text) if 'Content Security Policy' in m.text else None)
    page.on('pageerror', lambda e: errors.append('pageerror: ' + str(e)))
try:
    with sync_playwright() as p:
        b = p.chromium.launch()
        ctx = b.new_context(viewport={'width': 1280, 'height': 860})
        pg = ctx.new_page(); watch(pg)

        pg.goto(BASE + '/'); pg.wait_for_selector('h1:has-text("Get paid on time")')
        check('landing page describes collections', 'Tally' in pg.inner_text('main'))
        pg.goto(BASE + '/#/security'); pg.wait_for_selector('text=Customer statement links')
        check('security page explains what is stored', 'Invoices: number, dates, amount' in pg.inner_text('main'))

        # Sign up, confirm, sign in
        pg.goto(BASE + '/#/signup')
        pg.fill('#name', 'Asha Rao'); pg.fill('#email', 'owner@rao.example'); pg.fill('#password', PW); pg.fill('#wsname', 'Rao Traders')
        pg.click('button[type=submit]')
        pg.wait_for_selector('text=Check your email')
        pg.goto(link('owner@rao.example', 'verify')); pg.wait_for_selector('text=Email confirmed')
        pg.click('a:has-text("Sign in")')
        pg.fill('#email', 'owner@rao.example'); pg.fill('#password', PW); pg.click('button[type=submit]')
        pg.wait_for_selector('h1:has-text("Secure your account")')
        check('new account is sent to two-step setup before the app', pg.is_visible('img.qr'))
        secret = pg.inner_text('code').replace(' ', '')
        pg.fill('#code', totp(secret)); pg.click('button[type=submit]')
        pg.wait_for_selector('text=You are protected')
        check('two-step sign-in enabled, recovery codes shown once', len(pg.query_selector_all('.codes span')) == 10)
        pg.click('button:has-text("I saved them")')
        pg.wait_for_selector('h1:has-text("Receivables")')
        check('owner lands on an empty receivables list', pg.is_visible('text=Bring in your unpaid invoices'))
        wid = pg.url.split('/w/')[1].split('/')[0]

        # Import the Tally file
        pg.click('.page-head button:has-text("Import invoices")')
        pg.set_input_files('#imp-file', XLSX)
        pg.wait_for_selector('.dialog .okmsg, .dialog .err:not([hidden])')
        msg = pg.inner_text('.dialog .okmsg')
        check('import preview reads the Tally layout', '4 invoices for 3 customers (3 new)' in msg and '2,70,500' in msg, msg)
        pg.get_by_role('button', name='Import', exact=True).click()
        pg.wait_for_selector('#toast:has-text("Imported: 4 new invoices")')
        pg.wait_for_selector('td.name a:has-text("Sharma Traders")')
        names = pg.eval_on_selector_all('td.name a', 'els => els.map(e => e.textContent)')
        check('latest payer listed first', names == ['Sharma Traders', 'Kapoor & Sons', 'Nova Retail LLP'], str(names))
        check('missing email flagged', pg.is_visible('.pill:has-text("No email")'))
        check('reminders-off tip shown', pg.is_visible('text=Automatic reminders are off'))
        pg.screenshot(path=os.path.join(SHOTS, 'board_desktop.png'))

        # Customer page: record a payment, log a promise
        pg.click('td.name a:has-text("Sharma Traders")'); pg.wait_for_selector('h1:has-text("Sharma Traders")')
        bid = pg.url.split('/books/')[1]
        pg.click('button:has-text("Record payment")'); pg.fill('#pay-amt', '50,000'); pg.fill('#pay-note', 'UTR 99812')
        pg.get_by_role('button', name='Record', exact=True).click()
        pg.wait_for_selector('#toast:has-text("Payment recorded")')
        pg.wait_for_selector('h2:has-text("Payments")')
        bal = pg.inner_text('tr:has-text("INV-1041")')
        check('payment applied to the oldest invoice', '68,000' in bal, bal)
        pg.click('.seg button:has-text("Promise to pay")'); pg.fill('#fu-text', 'Cheque after month end'); pg.click('button:has-text("Add to log")')
        pg.wait_for_selector('.pill:has-text("Promised by")')
        check('promise logged and shown', 'Cheque after month end' in pg.inner_text('ul.log'))
        pg.screenshot(path=os.path.join(SHOTS, 'customer.png'), full_page=True)

        # Settings: UPI, reply-to, Udyam
        pg.goto(BASE + f'/#/w/{wid}/settings'); pg.wait_for_selector('#rem-upi')
        pg.fill('#rem-upi', 'raotraders@okbank'); pg.fill('#rem-reply', 'accounts@rao.example'); pg.fill('#rem-udyam', 'UDYAM-KA-03-0012345')
        pg.click('section:has(#rem-upi) button:has-text("Save")'); pg.wait_for_selector('#toast:has-text("Saved")')
        check('free plan told that automatic reminders need Pro', pg.is_visible('text=Automatic reminders need Pro or Business'))

        # The customer's statement link works signed out and shows only their invoices
        pg.goto(BASE + f'/#/w/{wid}/books/{bid}'); pg.wait_for_selector('#st-link')
        url = pg.input_value('#st-link')
        pub = b.new_context(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True).new_page(); watch(pub)
        pub.goto(url); pub.wait_for_selector('h1:has-text("Rao Traders")')
        txt = pub.inner_text('body')
        check('statement shows open invoices and total', 'INV-1041' in txt and 'INV-1077' in txt and '92,000' in txt, txt[:200])
        check('statement hides other customers', 'INV-1102' not in txt and 'Nova' not in txt)
        check('statement has UPI pay button and QR', pub.get_attribute('a:has-text("Pay with UPI app")', 'href').startswith('upi://pay?pa=raotraders%40okbank') and pub.is_visible('img.qr'))
        check('statement mentions MSME protection', '43B(h)' in txt)
        check('statement fits a phone screen', pub.evaluate('document.documentElement.scrollWidth - innerWidth') <= 0)
        pub.screenshot(path=os.path.join(SHOTS, 'statement_mobile.png'), full_page=True)

        # The customer replies on the statement: a payment already made, with its UTR
        pub.click('.seg button:has-text("I have paid")'); pub.fill('#rp-utr', 'UTR998877'); pub.click('section:has(#rp-utr) button:has-text("Send")')
        pub.wait_for_selector('.okmsg:has-text("will check the payment")')
        pg.reload(); pg.wait_for_selector('ul.log')
        check('customer reply lands in the follow-up log', 'reference UTR998877' in pg.inner_text('ul.log'))

        # Bank statement: credits matched by name and amount, read in the browser
        BANK = os.path.join(TMP, 'bank.csv')
        with open(BANK, 'w') as f:
            f.write('Date,Narration,Chq./Ref.No.,Withdrawal Amt.,Credit\n')
            f.write(f'{D(0):%d-%m-%Y},NEFT CR-SHARMA TRADERS-BANKNOTE-7781,N123456789012,,"24,000.00"\n')
            f.write(f'{D(0):%d-%m-%Y},INTEREST CREDIT,,,120.00\n')
        pg.goto(BASE + f'/#/w/{wid}'); pg.click('button:has-text("Match bank statement")')
        pg.set_input_files('#bank-file', BANK); pg.wait_for_selector('.dialog .okmsg, .dialog .err:not([hidden])')
        msg = pg.inner_text('.dialog')
        check('bank credits matched to customers', '2 credits in the file; 1 matched' in msg and 'Matched on name, amount' in msg, msg[:300])
        pg.click('.dialog button:has-text("Record 1 payment")'); pg.wait_for_selector('#toast:has-text("Recorded 1 payment")')
        pg.goto(BASE + f'/#/w/{wid}/books/{bid}'); pg.wait_for_selector('h2:has-text("Payments")')
        check('bank payment recorded with its reference, on the right invoice', 'Bank N123456789012' in pg.inner_text('section:has(h2:has-text("Payments"))') and 'Paid' in pg.inner_text('tr:has-text("INV-1077")'))

        # Today: the ranked list; key 1 logs a call and moves on
        pg.goto(BASE + f'/#/w/{wid}/today'); pg.wait_for_selector('.q-card')
        check('today lists the overdue customer with a reason', 'Kapoor & Sons' in pg.inner_text('.q-card') and 'overdue' in pg.inner_text('.q-card'))
        pg.wait_for_timeout(900); pg.screenshot(path=os.path.join(SHOTS, 'today.png'))
        pg.keyboard.press('1'); pg.wait_for_selector('#toast:has-text("Call with Kapoor & Sons logged")')
        pg.wait_for_selector('.q-card:has-text("All done for today")')
        check('key 1 logs the call and clears the list', True)

        # Command bar: type an action, undo it from the toast
        pg.goto(BASE + f'/#/w/{wid}'); pg.wait_for_selector('td.name a')
        pg.keyboard.press('Control+k'); pg.fill('.pal-input', 'pay 2k kapoor')
        pg.wait_for_selector('.pal-item.on:has-text("Record ₹2,000 from Kapoor & Sons")'); pg.keyboard.press('Enter')
        pg.wait_for_selector('#toast:has-text("₹2,000 from Kapoor & Sons recorded")')
        pg.wait_for_selector('td.name:has-text("Kapoor") + td:has-text("40,000")')
        pg.click('#toast .toast-act'); pg.wait_for_selector('#toast:has-text("Payment removed")')
        pg.wait_for_selector('td.name:has-text("Kapoor") + td:has-text("42,000")')
        check('command bar records a payment and Undo removes it', True)
        pg.wait_for_timeout(900); pg.screenshot(path=os.path.join(SHOTS, 'board_desktop.png'))
        pg.goto(BASE + f'/#/w/{wid}/books/{bid}'); pg.wait_for_selector('button:has-text("Email statement now")')
        pg.goto(BASE + f'/#/w/{wid}/insights'); pg.wait_for_selector('.fc'); pg.wait_for_timeout(900); pg.screenshot(path=os.path.join(SHOTS, 'forecast.png'), full_page=True)
        pg.goto(BASE + f'/#/w/{wid}/books/{bid}/case'); pg.wait_for_selector('h1:has-text("v. Sharma Traders")')
        check('case pack shows principal, MSME interest and the follow-up record', 'Interest to date' in pg.inner_text('body') and 'reference UTR998877' in pg.inner_text('body'))
        pg.screenshot(path=os.path.join(SHOTS, 'case_pack.png'), full_page=True)
        pg.goto(BASE + f'/#/w/{wid}/books/{bid}'); pg.wait_for_selector('button:has-text("Email statement now")')

        # Send the statement by email
        pg.click('button:has-text("Email statement now")'); pg.wait_for_selector('#toast:has-text("Statement sent to accounts@sharma.example")')
        m = [x for x in outbox() if x['to'] == 'accounts@sharma.example'][-1]
        check('reminder email has the statement link and reply-to', url in m['text'] and m['replyTo'] == 'accounts@rao.example')

        # Privacy: the uploaded file is not stored, only the columns we need
        raw = subprocess.check_output(['node', os.path.join(R, 'pg-test-db.js'), 'dump', DBURL])
        check('columns not needed (narration) never reach the server', NARRATION.encode() not in raw)
        check('bank statement narration never reaches the server', b'BANKNOTE-7781' not in raw)

        # Upgrade in test mode so a teammate can join
        pg.goto(BASE + f'/#/w/{wid}/billing'); pg.wait_for_selector('text=Test mode')
        pg.click('button:has-text("Upgrade to Business")'); pg.click('button:has-text("Simulate successful payment")')
        pg.wait_for_selector('text=You are on Business')
        check('test-mode upgrade to Business', True)

        # Team: invite a staff member; they only see assigned customers
        pg.goto(BASE + f'/#/w/{wid}/team'); pg.wait_for_selector('#inv-email')
        pg.fill('#inv-email', 'staff@rao.example'); pg.select_option('#inv-role', 'member'); pg.click('button:has-text("Send invitation")')
        pg.wait_for_selector('td:has-text("staff@rao.example")')
        staff_ctx = b.new_context(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True)
        sp = staff_ctx.new_page(); watch(sp)
        sp.goto(link('staff@rao.example', 'invite')); sp.wait_for_selector('text=You have been invited')
        sp.click('a:has-text("Create an account")')
        sp.fill('#name', 'Vikram'); sp.fill('#email', 'staff@rao.example'); sp.fill('#password', 'collections team 2026'); sp.click('button[type=submit]')
        sp.wait_for_selector('h1:has-text("Secure your account")')
        sp.fill('#code', totp(sp.inner_text('code').replace(' ', ''))); sp.click('button[type=submit]')
        sp.wait_for_selector('text=You are protected'); sp.click('button:has-text("I saved them")')
        sp.wait_for_selector('h1:has-text("Receivables")', timeout=8000)
        check('staff sees no customers until assigned', sp.is_visible('text=No customers assigned to you yet'))
        check('staff has no billing or activity menu', not sp.is_visible('a:has-text("Billing")') and not sp.is_visible('a:has-text("Activity")'))
        pg.goto(BASE + f'/#/w/{wid}/books/{bid}'); pg.wait_for_selector('text=Who follows up')
        pg.check('label:has-text("Vikram") input'); pg.click('button:has-text("Save assignment")'); pg.wait_for_selector('#toast:has-text("Assignment saved")')
        sp.reload(); sp.wait_for_selector('td.name a:has-text("Sharma Traders")')
        check('staff sees the assigned customer only', not sp.is_visible('text=Nova Retail'))
        ow = sp.evaluate('document.documentElement.scrollWidth - innerWidth')
        check('list fits a phone screen (table scrolls inside its box)', ow <= 0, f'{ow}px')
        sp.screenshot(path=os.path.join(SHOTS, 'board_mobile_staff.png'), full_page=True)
        r = sp.evaluate(f"async () => (await fetch('/api/w/{wid}/billing')).status")
        check('staff blocked from billing API', r == 403)

        # Activity log
        pg.goto(BASE + f'/#/w/{wid}/activity'); pg.wait_for_selector('td:has-text("Imported invoices")')
        txt = pg.inner_text('table')
        check('activity log records imports, payments and emails', all(t in txt for t in ['4 new, 0 updated', 'Recorded a payment', 'Emailed a statement', 'Logged a payment promise']))

        # Sign out and back in: the code is now required
        pg.click('.dk.me'); pg.click('.sheet button:has-text("Sign out")'); pg.wait_for_selector('h1:has-text("Sign in")')
        pg.fill('#email', 'owner@rao.example'); pg.fill('#password', PW); pg.click('button[type=submit]')
        pg.wait_for_selector('h1:has-text("Two-step sign-in")')
        pg.fill('#code', totp(secret, time.time() + 30)); pg.click('button[type=submit]')
        pg.wait_for_selector('h1:has-text("Receivables")')
        check('sign-in now needs the authenticator code', True)

        # Operator console (owner email is listed as operator and now has MFA)
        pg.goto(BASE + '/#/ops'); pg.wait_for_selector('h1:has-text("Operator console")')
        check('operator console shows MRR and workspaces', 'Rao Traders' in pg.inner_text('table') and '₹2,499' in pg.inner_text('.main'))
        check('operator view has no customer names', 'Sharma Traders' not in pg.inner_text('.main'))

        check('no Content Security Policy violations or page errors', not errors, '; '.join(errors[:3]))
        b.close()
finally:
    srv.send_signal(signal.SIGTERM); srv.wait(5)
    subprocess.run(['node', os.path.join(R, 'pg-test-db.js'), 'drop', DBURL])
    err = srv.stderr.read().decode()
    if err.strip(): print('server stderr:', err[-2000:])

fails = [r for r in results if not r[1]]
print(f'\n{len(results) - len(fails)}/{len(results)} passed')
sys.exit(1 if fails else 0)
