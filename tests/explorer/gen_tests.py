"""Generate synthetic bank statements for testing the explorer.
All data is invented. Outputs go to tests/data/, expected values to tests/data/expected.json."""
import csv, json, os, random, datetime as dt
from openpyxl import Workbook
from reportlab.lib.pagesizes import A4
from reportlab.pdfgen import canvas
from reportlab.lib.pdfencrypt import StandardEncryption

OUT = os.path.join(os.path.dirname(__file__), "data")
os.makedirs(OUT, exist_ok=True)
BANDS = [10000, 100000, 1000000, 5000000]  # paise boundaries


def band(p):
    for i, b in enumerate(BANDS):
        if p < b:
            return i
    return 4


def make_txns(seed, start, days, opening_p):
    rnd = random.Random(seed)
    T = []
    def add(d, desc, readable, cr=0, dr=0):
        T.append(dict(date=d, desc=desc, readable=readable, cr=cr, dr=dr))
    merchants = [("SWIGGY", "Swiggy", "swiggy@ybl", "YESB"), ("ZOMATO LTD", "Zomato", "zomato@hdfcbank", "HDFC"),
                 ("BLINKIT", "Blinkit", "blinkit@icici", "ICIC"), ("UBER INDIA", "Uber", "uber@axisbank", "UTIB"),
                 ("STARBUCKS", "Starbucks", "starbucks@ybl", "YESB"), ("DMART READY", "DMart", "dmart@paytm", "PYTM")]
    people = [("RAHUL KUMAR", "rahulk@oksbi", "SBIN"), ("PRIYA S", "priya.s@okaxis", "UTIB")]
    for i in range(days):
        d = start + dt.timedelta(days=i)
        for _ in range(rnd.randint(2, 5)):
            m = rnd.choice(merchants)
            amt = rnd.choice([rnd.randint(30, 99) * 100 + rnd.randint(0, 99), rnd.randint(100, 999) * 100, rnd.randint(1000, 4000) * 100])
            ref = rnd.randint(400000000000, 499999999999)
            add(d, f"UPI/DR/{ref}/{m[0]}/{m[3]}/{m[2]}/Payment", m[1] if rnd.random() > 0.3 else "", dr=amt)
        if i % 6 == 2:
            p = rnd.choice(people)
            ref = rnd.randint(400000000000, 499999999999)
            add(d, f"UPI/DR/{ref}/{p[0]}/{p[2]}/{p[1]}/Sent", "", dr=rnd.randint(200, 3000) * 100)
    # fixed events
    s = start
    add(s + dt.timedelta(days=0), "NEFT-HDFCN52025040112345-ACME TECHNOLOGIES PVT LTD-SALARY", "Acme Salary", cr=18500000)
    add(s + dt.timedelta(days=1), "ATM WDL/ATM ID S1BW000123/MG ROAD BANGALORE", "", dr=500000)
    add(s + dt.timedelta(days=3), "BBPS/HDFC CREDIT CARD BILL PAYMENT/XXXX1234", "HDFC Card Bill", dr=4235050)
    add(s + dt.timedelta(days=4), "UPI/DR/412300011122/PAYTM WALLET ADD MONEY/PYTM/add-money@paytm/Wallet", "", dr=200000)
    add(s + dt.timedelta(days=5), "IMPS/P2A/512345678/TO SELF ICICI SAVINGS/ICIC", "", dr=7500000)
    add(s + dt.timedelta(days=6), "UPI/CR/412399988877/AMAZON REFUND/UTIB/amazon@apl/Refund", "", cr=129900)
    add(s + dt.timedelta(days=7), "SB INT PD 01-04 TO 30-06", "", cr=184321)
    add(s + dt.timedelta(days=8), "SMS ALERT CHARGES QTR", "", dr=1770)
    add(s + dt.timedelta(days=9), "NEFT CR-ICIC0000123-RAHUL KUMAR-SPLIT DINNER", "", cr=145000)
    # exact boundaries
    for p in (9999, 10000, 99999, 100000, 999999, 1000000, 4999999, 5000000):
        add(s + dt.timedelta(days=10), f"POS 412345XXXXXX9876 BOUNDARY STORE {p}", f"Boundary {p}", dr=p)
    T.sort(key=lambda t: t["date"])
    bal = opening_p
    for t in T:
        bal += t["cr"] - t["dr"]
        t["bal"] = bal
    return T


def expected(T, opening_p):
    bands = [dict(count=0, cr=0, dr=0) for _ in range(5)]
    for t in T:
        amt = abs(t["cr"] - t["dr"])
        b = bands[band(amt)]
        b["count"] += 1; b["cr"] += t["cr"]; b["dr"] += t["dr"]
    deb = [t for t in T if t["dr"] > 0]
    debit_bands = [0] * 5
    for t in deb:
        debit_bands[band(t["dr"])] += 1
    return dict(count=len(T), total_cr=sum(t["cr"] for t in T), total_dr=sum(t["dr"] for t in T),
                opening=opening_p, closing=T[-1]["bal"], bands=bands, debit_band_counts=debit_bands,
                debit_count=len(deb), credit_count=sum(1 for t in T if t["cr"] > 0))


def rupees(p):
    return round(p / 100, 2)


# 1. Tracker workbook in the user's own layout, with decoy sheets
T1 = make_txns(1, dt.date(2026, 9, 1), 30, 4523075)
wb = Workbook()
ws0 = wb.active; ws0.title = "Summary"
ws0.append(["Month", "Total spend"]); ws0.append(["Sep 2026", 12345])
ws = wb.create_sheet("Sep 2026 Transactions")
ws.append(["Bank tracker — September 2026"]); ws.append([])
ws.append(["Date", "Particulars", "Readable Name", "Credit (INR)", "Debit (INR)", "Balance (INR)"])
for t in T1:
    ws.append([t["date"], t["desc"], t["readable"] or None, rupees(t["cr"]) or None, rupees(t["dr"]) or None, rupees(t["bal"])])
    ws.cell(row=ws.max_row, column=1).number_format = "DD/MM/YYYY"
wb.create_sheet("Notes").append(["just notes"])
wb.save(os.path.join(OUT, "tracker_sep2026.xlsx"))

# 2. Different bank's CSV: renamed columns, dd/mm/yy text dates, newest first, comma amounts
T2 = make_txns(2, dt.date(2026, 10, 1), 15, 25010000)
with open(os.path.join(OUT, "other_bank_oct2026.csv"), "w", newline="") as f:
    w = csv.writer(f)
    w.writerow(["  TXN DATE ", "Value Date", "Narration", "Chq./Ref.No.", "Withdrawal Amt.", "Deposit Amt.", "Closing Balance"])
    for t in reversed(T2):
        w.writerow([t["date"].strftime("%d/%m/%y"), t["date"].strftime("%d/%m/%y"), t["desc"], "0000" + str(len(t["desc"])),
                    f"{rupees(t['dr']):,.2f}" if t["dr"] else "", f"{rupees(t['cr']):,.2f}" if t["cr"] else "", f"{rupees(t['bal']):,.2f}"])

# 3. Broken tracker: one row removed mid-statement -> chain break + reconciliation mismatch
T3 = [dict(t) for t in T1]
removed = T3.pop(40)
wb = Workbook(); ws = wb.active; ws.title = "Transactions"
ws.append(["date", "PARTICULARS", "readable name", "credit", "debit", "balance"])
for t in T3:
    ws.append([t["date"].strftime("%d-%m-%Y"), t["desc"], t["readable"] or "", rupees(t["cr"]) or 0, rupees(t["dr"]) or 0, rupees(t["bal"])])
wb.save(os.path.join(OUT, "tracker_missing_row.xlsx"))

# 4. Single amount column + Dr/Cr type column
with open(os.path.join(OUT, "amount_type.csv"), "w", newline="") as f:
    w = csv.writer(f)
    w.writerow(["Date", "Description", "Amount", "Dr/Cr", "Balance"])
    for t in T2:
        w.writerow([t["date"].strftime("%d %b %Y"), t["desc"], f"{rupees(t['cr'] or t['dr']):.2f}", "CR" if t["cr"] else "DR", f"{rupees(t['bal']):.2f}"])

# 5. Invalid files
with open(os.path.join(OUT, "not_a_statement.csv"), "w") as f:
    f.write("Name,Email,Phone\nA,a@example.com,123\n")
with open(os.path.join(OUT, "corrupt.xlsx"), "wb") as f:
    f.write(os.urandom(2048))
with open(os.path.join(OUT, "empty.csv"), "w") as f:
    f.write("")
with open(os.path.join(OUT, "notes.txt"), "w") as f:
    f.write("hello")

# 6. PDF statement (HDFC-like layout), 2+ pages, wrapped narrations, plus a password-protected copy
T6 = make_txns(3, dt.date(2026, 8, 1), 12, 20000000)
def draw_pdf(path, enc=None):
    c = canvas.Canvas(path, pagesize=A4, encrypt=enc)
    W, H = A4
    cols = dict(date=30, narr=85, ref=290, vdate=360, wd=470, dep=530, bal=585)  # right edges for amounts
    def header(y):
        c.setFont("Helvetica-Bold", 8)
        c.drawString(cols["date"], y, "Date"); c.drawString(cols["narr"], y, "Narration")
        c.drawString(cols["ref"], y, "Chq./Ref.No."); c.drawString(cols["vdate"], y, "Value Dt")
        c.drawRightString(cols["wd"], y, "Withdrawal Amt."); c.drawRightString(cols["dep"], y, "Deposit Amt.")
        c.drawRightString(cols["bal"], y, "Closing Balance")
    def page_top():
        c.setFont("Helvetica", 9); c.drawString(30, H - 40, "SAMPLE BANK LTD  Statement of account  01/08/2026 to 12/08/2026")
        header(H - 70)
        return H - 88
    y = page_top()
    c.setFont("Helvetica", 7.5)
    c.drawString(cols["narr"], y, "Opening Balance"); c.drawRightString(cols["bal"], y, f"{rupees(20000000):,.2f}")
    y -= 14
    for t in T6:
        if y < 60:
            c.setFont("Helvetica", 7); c.drawString(30, 30, f"Page {c.getPageNumber()}"); c.showPage(); y = page_top()
        c.setFont("Helvetica", 7.5)
        d = t["date"].strftime("%d/%m/%y")
        desc = t["desc"]
        first, rest = desc[:42], desc[42:]
        c.drawString(cols["date"], y, d); c.drawString(cols["narr"], y, first)
        c.drawString(cols["ref"], y, "0000" + str(len(desc))); c.drawString(cols["vdate"], y, d)
        if t["dr"]: c.drawRightString(cols["wd"], y, f"{rupees(t['dr']):,.2f}")
        if t["cr"]: c.drawRightString(cols["dep"], y, f"{rupees(t['cr']):,.2f}")
        c.drawRightString(cols["bal"], y, f"{rupees(t['bal']):,.2f}")
        y -= 10
        while rest:
            c.drawString(cols["narr"], y, rest[:42]); rest = rest[42:]; y -= 10
        y -= 3
    c.setFont("Helvetica", 7); c.drawString(30, 30, f"Page {c.getPageNumber()}")
    c.save()
draw_pdf(os.path.join(OUT, "statement_aug2026.pdf"))
draw_pdf(os.path.join(OUT, "statement_aug2026_locked.pdf"), StandardEncryption("1234", canPrint=1))

# Sample data embedded in the app (clearly labelled as sample)
TS = make_txns(9, dt.date(2026, 7, 1), 20, 16250000)
with open(os.path.join(OUT, "sample.csv"), "w", newline="") as f:
    w = csv.writer(f)
    w.writerow(["Date", "Particulars", "Readable Name", "Credit (INR)", "Debit (INR)", "Balance (INR)"])
    for t in TS:
        w.writerow([t["date"].strftime("%d/%m/%Y"), t["desc"], t["readable"], f"{rupees(t['cr']):.2f}" if t["cr"] else "", f"{rupees(t['dr']):.2f}" if t["dr"] else "", f"{rupees(t['bal']):.2f}"])

exp = dict(tracker=expected(T1, 4523075), other=expected(T2, 25010000), pdf=expected(T6, 20000000),
           missing=dict(expected(T3, 4523075), removed_cr=removed["cr"], removed_dr=removed["dr"]))
with open(os.path.join(OUT, "expected.json"), "w") as f:
    json.dump(exp, f, indent=1)
print({k: (v["count"], v["bands"] and [b["count"] for b in v["bands"]]) for k, v in exp.items()})
