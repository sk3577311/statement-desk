"""End-to-end acceptance tests in headless Chromium against dist/bank-explorer.html (or a path given as argv[1])."""
import csv, io, json, os, sys
from openpyxl import load_workbook
from playwright.sync_api import sync_playwright

R = os.path.dirname(os.path.abspath(__file__))
D = os.path.join(R, 'data')
APP = sys.argv[1] if len(sys.argv) > 1 else os.path.join(R, '..', '..', 'dist', 'bank-explorer.html')
SHOTS = os.path.join(R, 'shots'); os.makedirs(SHOTS, exist_ok=True)
EXP = json.load(open(os.path.join(D, 'expected.json')))
results = []

def check(name, cond, detail=''):
    results.append((name, bool(cond), detail))
    print(('PASS ' if cond else 'FAIL ') + name + (f'  [{detail}]' if detail else ''))

def state(page, expr):
    return page.evaluate(f"() => {{ const S = window.__bte.S, charts = window.__bte.charts; return {expr}; }}")

def upload(page, fn, expect_ok=True):
    page.set_input_files('#file', os.path.join(D, fn))
    page.click('#process')
    page.wait_for_selector('#status.ok, #status.err', timeout=20000)
    return page.inner_text('#status')

def band_table_counts(page):
    return [int(x) for x in page.eval_on_selector_all('#band-tbl tbody tr td:nth-child(2)', 'els => els.map(e => e.textContent)')]

def click_bar(page, i):
    page.eval_on_selector('#band-chart', 'e => e.scrollIntoView({block: "center"})'); page.wait_for_timeout(150)
    pt = page.evaluate("""i => { const c = window.__bte.charts.band; const m = c.getDatasetMeta(0).data[i];
        const r = c.canvas.getBoundingClientRect(); return {x: r.left + m.x, y: r.top + Math.min(m.y + 4, m.base - 2)}; }""", i)
    page.mouse.click(pt['x'], pt['y'])

with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width': 1280, 'height': 900}, accept_downloads=True)
    page = ctx.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto('file://' + os.path.abspath(APP))
    page.wait_for_function('window.__bte && window.__bte.S.ds')
    check('opens with clearly-labelled sample data', page.is_visible('#sample-banner') and state(page, 'S.sample'))
    check('process button disabled before a file is chosen', page.is_disabled('#process'))

    # 1 + 2: upload the tracker; selecting alone must not process
    page.set_input_files('#file', os.path.join(D, 'tracker_sep2026.xlsx'))
    page.wait_for_timeout(300)
    check('selecting a file does not process it', state(page, 'S.ds.fileName') == 'sample.csv' and page.is_enabled('#process'),
          page.inner_text('#file-name'))
    page.click('#process')
    page.wait_for_selector('#status.ok, #status.err', timeout=20000)
    st = page.inner_text('#status')
    e = EXP['tracker']
    check('1/2 tracker imports via Upload & Process button', state(page, 'S.ds.txns.length') == e['count'] and 'Imported 127' in st, st)
    check('transaction sheet picked from 3 worksheets', state(page, 'S.ds.sheet') == 'Sep 2026 Transactions' and page.is_visible('#sheet-field'))
    check('sample banner removed after real upload', not page.is_visible('#sample-banner'))
    tot = state(page, '[S.ds.txns.reduce((s,t)=>s+t.crP,0), S.ds.txns.reduce((s,t)=>s+t.drP,0), S.ds.opening, S.ds.closing]')
    check('6 totals match source (paise exact)', tot == [e['total_cr'], e['total_dr'], e['opening'], e['closing']], f'{tot}')
    counts = band_table_counts(page)
    check('6 band counts match and are exhaustive', counts == [x['count'] for x in e['bands']] and sum(counts) == e['count'], f'{counts}')
    bt = state(page, '[...document.querySelectorAll("#band-tbl tbody tr")].map(r=>[...r.children].slice(2).map(c=>c.textContent))')
    check('7 reconciliation shown as OK', 'Balances reconcile' in page.inner_text('#alerts'))
    # boundary values: exactly ₹100 in band 1, ₹99.99 in band 0, etc.
    bnd = page.evaluate("() => window.__bte.S.ds.txns.filter(t => /Boundary/.test(t.name)).map(t => [t.amtP, t.band])")
    exp_b = {9999: 0, 10000: 1, 99999: 1, 100000: 2, 999999: 2, 1000000: 3, 4999999: 3, 5000000: 4}
    check('band boundaries (₹100 → ₹100–999.99 etc.)', all(exp_b[a] == bnd_ for a, bnd_ in bnd) and len(bnd) == 8, f'{bnd}')

    # 3: click a bar
    click_bar(page, 2)
    page.wait_for_timeout(250)
    tc = state(page, 'S.band')
    rows = page.evaluate("() => { const S = window.__bte.S, charts = window.__bte.charts; return S.ds.txns.filter(t => t.band === 2).length; }")
    shown = page.inner_text('#tx-totals')
    amts = page.eval_on_selector_all('#tx-tbl tbody tr td:nth-child(7)', 'els => els.map(e => parseFloat(e.textContent.replace(/,/g,"")))')
    check('3 clicking bar filters table to that band', tc == 2 and str(e['bands'][2]['count']) in shown and all(1000 <= a < 10000 for a in amts) and len(amts) == min(50, e['bands'][2]['count']), shown.split('\n')[0])
    check('3 selection chip shows band and count', 'under ₹10,000' in page.inner_text('#sel-chip-slot') and str(e['bands'][2]['count']) in page.inner_text('#sel-chip-slot'))
    page.screenshot(path=os.path.join(SHOTS, 'desktop_band_selected.png'), full_page=True)
    click_bar(page, 2)
    page.wait_for_timeout(200)
    check('3 clicking the same bar again clears it', state(page, 'S.band') is None)
    page.click('#band-tbl tbody tr[data-band="4"]')
    check('summary row click filters like the chart', state(page, 'S.band') == 4 and state(page, 'tableSetLen = document.querySelectorAll("#tx-tbl tbody tr").length') == e['bands'][4]['count'])
    page.click('#band-tbl tbody tr[data-band="4"]')

    # 10: export respects filters (band 1 + debits only)
    page.click('#dir button[data-v="D"]')
    page.wait_for_timeout(150)
    counts = band_table_counts(page)
    check('4 debits-only updates band chart + table', counts == e['debit_band_counts'] and state(page, 'charts.band.data.datasets[0].data.join()') == ','.join(map(str, e['debit_band_counts'])), f'{counts}')
    check('4 debits-only table has no credits', page.eval_on_selector_all('#tx-tbl tbody td:nth-child(5)', 'els => els.every(e => !e.textContent.trim())'))
    click_bar(page, 1)
    page.wait_for_timeout(150)
    want = e['debit_band_counts'][1]
    with page.expect_download() as dl:
        page.click('#exp-csv')
    path = dl.value.path(); data = list(csv.reader(io.StringIO(open(path, encoding='utf-8-sig').read())))
    ok = len(data) - 1 == want and all(r[5] and 100 <= float(r[5]) < 1000 for r in data[1:])
    check('10 CSV export = active filters only', ok, f'{len(data)-1} rows, expected {want}, file {dl.value.suggested_filename}')
    with page.expect_download() as dl:
        page.click('#exp-xlsx')
    xp = os.path.join(SHOTS, dl.value.suggested_filename); dl.value.save_as(xp); wb = load_workbook(xp); ws = wb['Transactions']
    check('10 Excel export = active filters only', ws.max_row - 1 == want and 'Debits only' in str(wb['Export info']['B2'].value), f'{ws.max_row-1} rows; {wb["Export info"]["B2"].value}')
    page.click('#dir button[data-v="C"]')
    page.wait_for_timeout(150)
    check('4 credits-only shows only credits', state(page, 'S.ds.txns.filter(t=>t.dir==="C").length') == sum(band_table_counts(page)) and page.eval_on_selector_all('#tx-tbl tbody td:nth-child(6)', 'els => els.every(e => !e.textContent.trim())'))
    page.click('[data-act="clear-all"]'); page.wait_for_timeout(150)
    check('clear all filters resets band + direction', state(page, '[S.band, S.dir]') == [None, 'all'])

    # search
    page.fill('#q', 'swiggy'); page.wait_for_timeout(300)
    n = state(page, 'S.ds.txns.filter(t => t.search.includes("swiggy")).length')
    check('search by merchant', n > 0 and f'{n}' in page.inner_text('#tx-totals'))
    page.fill('#q', '05/09/2026'); page.wait_for_timeout(300)
    check('search by date', state(page, 'S.ds.txns.filter(t=>t.date.iso==="2026-09-05").length') == int(page.inner_text('#tx-totals').split()[0]))
    page.fill('#q', ''); page.wait_for_timeout(300)

    # sorting by amount
    page.click('#tx-tbl th button[data-sort="amt"]'); page.wait_for_timeout(100)
    a = page.eval_on_selector_all('#tx-tbl tbody tr td:nth-child(7)', 'els => els.map(e => parseFloat(e.textContent.replace(/,/g,"")))')
    check('sort by amount', a == sorted(a, reverse=True) or a == sorted(a))
    page.click('#tx-tbl th button[data-sort="date"]')

    # classification
    cats = page.evaluate("() => Object.fromEntries(window.__bte.S.ds.txns.filter(t => /SALARY|ATM WDL|CREDIT CARD|WALLET|TO SELF|REFUND|SB INT|SMS ALERT/.test(t.desc)).map(t => [t.desc.slice(0,22), t.cat]))")
    check('classification of fixed events', sorted(cats.values()) == sorted(['income', 'atm', 'ccbill', 'wallet', 'transfer', 'refund', 'interest', 'fees']), json.dumps(cats))
    tx = page.evaluate("""() => { const T = window.__bte.S.ds.txns, { xml, count } = window.__bte.tallyXml(T, 'Bank & Co');
      const doc = new DOMParser().parseFromString(xml, 'application/xml'), v = [...doc.querySelectorAll('VOUCHER')];
      return { ok: !doc.querySelector('parsererror'), count, want: T.filter(t => t.drP > 0).length + T.filter(t => t.crP > 0).length,
        balanced: v.every(x => Math.abs([...x.children].filter(c => c.tagName === 'ALLLEDGERENTRIES.LIST').reduce((s, c) => s + +[...c.children].find(k => k.tagName === 'AMOUNT').textContent, 0)) < 0.005),
        bank: v.every(x => [...x.querySelectorAll('LEDGERNAME')].some(l => l.textContent === 'Bank & Co')) }; }""")
    check('Tally XML: well-formed, one balanced voucher per entry', tx['ok'] and tx['count'] == tx['want'] and tx['balanced'] and tx['bank'], json.dumps(tx))
    tx = page.evaluate("""() => { const B = window.__bte, T = B.S.ds.txns, saved = B.store.tally;
      const ids = xml => [...new DOMParser().parseFromString(xml, 'application/xml').querySelectorAll('VOUCHER')].map(x => x.getAttribute('REMOTEID'));
      const a = B.tallyXml(T, 'Bank & Co').xml, first = ids(a), again = ids(B.tallyXml(T, 'Bank & Co').xml);
      const doc = new DOMParser().parseFromString(a, 'application/xml'), v = [...doc.querySelectorAll('VOUCHER')];
      const allocOk = v.every(x => { const al = x.querySelectorAll('BANKALLOCATIONS\\\\.LIST'); if (al.length !== 1) return false;
        const line = al[0].parentNode; return line.querySelector('LEDGERNAME').textContent === 'Bank & Co' && [...al[0].children].find(k => k.tagName === 'AMOUNT').textContent === [...line.children].find(k => k.tagName === 'AMOUNT').textContent && x.querySelector('GUID').textContent === x.getAttribute('REMOTEID'); });
      const upi = T.find(t => /UPI/.test(t.desc)), utr = upi && v[T.slice(0, T.indexOf(upi)).reduce((n, t) => n + (t.drP > 0) + (t.crP > 0), 0)].querySelector('INSTRUMENTNUMBER')?.textContent;
      B.store.tally = { bank: 'Bank & Co', ledgers: {}, parties: { [upi.name.toLowerCase()]: 'Party X' } };
      const party = [...new DOMParser().parseFromString(B.tallyXml([upi], 'Bank & Co').xml, 'application/xml').querySelectorAll('LEDGERNAME')].map(l => l.textContent);
      B.store.tally = saved;
      return { unique: new Set(first).size === first.length, stable: JSON.stringify(first) === JSON.stringify(again), allocOk, utr, desc: upi?.desc, party }; }""")
    check('Tally: stable unique voucher IDs, bank allocation with UTR, merchant ledger wins', tx['unique'] and tx['stable'] and tx['allocOk'] and tx['utr'] and tx['utr'] in tx['desc'] and 'Party X' in tx['party'], json.dumps(tx))
    names = page.evaluate("() => window.__bte.S.ds.txns.filter(t => !t.nameCol).slice(0, 400).map(t => t.name)")
    check('derived names drop UPI refs/handles/IFSC', all('@' not in x and not any(ch.isdigit() for ch in x[:12]) for x in names if x != 'ATM withdrawal'), ', '.join(sorted(set(names))[:12]))
    # manual correction + remember rule
    rid = page.evaluate("() => window.__bte.S.ds.txns.find(t => t.name === 'Rahul Kumar' && t.dir === 'D')?.id")
    if rid is not None:
        page.fill('#q', 'rahul kumar'); page.wait_for_timeout(300)
        page.select_option(f'select.cat-sel[data-id="{rid}"]', 'transfer')
        page.wait_for_selector('#toast:not([hidden]) button')
        page.click('#toast button')
        n_tr = state(page, 'S.ds.txns.filter(t => t.name === "Rahul Kumar" && t.cat === "transfer").length')
        n_all = state(page, 'S.ds.txns.filter(t => t.name === "Rahul Kumar").length')
        check('manual type change + remember rule applies to all same-name rows', n_tr == n_all and n_all > 1, f'{n_tr}/{n_all}')
        page.fill('#q', ''); page.wait_for_timeout(300)

    # 5: second file replaces
    st = upload(page, 'other_bank_oct2026.csv')
    e2 = EXP['other']
    v = state(page, '[S.ds.txns.length, S.ds.opening, S.ds.closing, S.ds.reversed, S.band, S.dir]')
    check('5 second upload replaces (not mixes) data', v[0] == e2['count'] and v[0] != e['count'] + e2['count'], f'{v[0]} rows')
    check('5 newest-first CSV reordered; opening/closing correct', v[1] == e2['opening'] and v[2] == e2['closing'] and v[3], f'{v}')
    check('5 dd/mm/yy dates and renamed columns parsed', state(page, 'S.ds.txns[0].date.iso') == '2026-10-01' and band_table_counts(page) == [x['count'] for x in e2['bands']])
    check('rule remembered across statements', state(page, 'S.ds.txns.filter(t => t.name === "Rahul Kumar").every(t => t.cat === "transfer")'))
    check('charts rebuilt for new statement', state(page, 'charts.band.data.datasets[0].data.join()') == ','.join(str(x['count']) for x in e2['bands']))

    # 7: broken balance chain
    upload(page, 'tracker_missing_row.xlsx')
    al = page.inner_text('#alerts')
    em = EXP['missing']
    diff = state(page, 'S.ds.closing - (S.ds.opening + S.ds.txns.reduce((s,t)=>s+t.crP-t.drP,0))')
    check('7 missing row → reconciliation warning, not adjusted', 'do not reconcile' in al and diff == em['removed_cr'] - em['removed_dr'], f'diff paise {diff}')
    check('7 chain break located', 'Balance chain breaks at 1' in al)
    page.click('[data-act="show-issues"]'); page.wait_for_timeout(200)
    check('7 "show those rows" filters to flagged rows', len(page.query_selector_all('#tx-tbl tbody tr.flagged')) == 1)

    # amount + Dr/Cr column format
    upload(page, 'amount_type.csv')
    check('single Amount + Dr/Cr column format', state(page, 'S.ds.txns.length') == e2['count'] and 'Balances reconcile' in page.inner_text('#alerts'))

    # 8: invalid files
    before = state(page, 'S.ds.fileName')
    for fn, needle in [('corrupt.xlsx', 'not a valid Excel file'), ('not_a_statement.csv', 'No transaction table'), ('empty.csv', 'empty'), ('notes.txt', 'No transaction table')]:
        st = upload(page, fn)
        check(f'8 invalid file {fn} → clear error', page.is_visible('#status.err') and needle in st, st.replace('\n', ' ')[:140])
    check('8 failed upload keeps previous statement', state(page, 'S.ds.fileName') == before)

    st = upload(page, 'bank_export_html.xls')
    check('HTML-disguised .xls export (common bank format) reads', page.is_visible('#status.ok') and state(page, 'S.ds.txns.length') == 3, st[:100])

    # PDF
    st = upload(page, 'statement_aug2026.pdf')
    ep = EXP['pdf']
    v = state(page, '[S.ds.txns.length, S.ds.opening, S.ds.closing, S.ds.breaks]')
    check('PDF statement extracted + reconciles', v == [ep['count'], ep['opening'], ep['closing'], 0] and 'Balances reconcile' in page.inner_text('#alerts'), f'{v} exp {ep["count"]},{ep["opening"]},{ep["closing"]}')
    check('PDF wrapped narrations rejoined', state(page, 'S.ds.txns.filter(t => /\\/Payment$|\\/Sent$|\\/Refund$/.test(t.desc)).length') > 40,
          state(page, 'S.ds.txns.slice(0,2).map(t=>t.desc).join(" || ")'))
    st = upload(page, 'statement_aug2026_locked.pdf')
    check('locked PDF asks for password', page.is_visible('#pw-field') and 'password' in st.lower(), st[:120])
    page.fill('#pdf-pw', '1234'); page.click('#process')
    page.wait_for_selector('#status.ok', timeout=20000)
    check('locked PDF opens with password', state(page, 'S.ds.txns.length') == ep['count'])

    # Reset
    page.click('#reset')
    check('Reset clears data and selection', page.is_hidden('#dash') and page.is_disabled('#process') and state(page, 'S.ds') is None)
    upload(page, 'tracker_sep2026.xlsx')
    check('loads again after reset', state(page, 'S.ds.txns.length') == e['count'])
    page.screenshot(path=os.path.join(SHOTS, 'desktop_light.png'), full_page=True)
    check('no uncaught page errors', not errors, '; '.join(errors[:3]))

    # 9: mobile + dark
    for scheme in ('light', 'dark'):
        mctx = b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True, color_scheme=scheme)
        m = mctx.new_page(); m.goto('file://' + os.path.abspath(APP)); m.wait_for_function('window.__bte && window.__bte.S.ds')
        m.set_input_files('#file', os.path.join(D, 'tracker_sep2026.xlsx')); m.click('#process'); m.wait_for_selector('#status.ok')
        ow = m.evaluate('document.documentElement.scrollWidth - window.innerWidth')
        check(f'9 mobile ({scheme}) no horizontal page scroll', ow <= 0, f'overflow {ow}px')
        m.tap('#band-tbl tbody tr[data-band="1"]')
        check(f'9 mobile ({scheme}) tap filters', m.evaluate('window.__bte.S.band') == 1)
        m.screenshot(path=os.path.join(SHOTS, f'mobile_{scheme}.png'), full_page=True)
        mctx.close()
    dctx = b.new_context(viewport={'width': 1280, 'height': 900}, color_scheme='dark')
    d = dctx.new_page(); d.goto('file://' + os.path.abspath(APP)); d.wait_for_function('window.__bte && window.__bte.S.ds')
    d.screenshot(path=os.path.join(SHOTS, 'desktop_dark_sample.png'), full_page=False)
    b.close()

fails = [r for r in results if not r[1]]
print(f'\n{len(results) - len(fails)}/{len(results)} passed')
sys.exit(1 if fails else 0)
