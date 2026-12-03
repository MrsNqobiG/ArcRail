# Audit: the merchant app's books (everything that does not move money)

Date: 27 Nov 2026. Scope: sales, purchases, items, ledger integrity, reports, accounting, bank rules, and page buttons and states.
Live payments, settlement, refunds and the pay page are out of scope. A separate session audits those.

## Method

- The app ran on its own dev server (port 8123) with freshly seeded demo books in the worktree's own `.data`. Nothing was signed or sent.
- Each feature was clicked in the browser, or called through the same `/api/poc/action` the page uses.
- Every result was then checked with an independent script, which:
  - fetches the raw books
  - recomputes the following from the entries and documents, without the app's report code:
    - each transaction's sum
    - the trial balance
    - AR, AP and VAT against the documents
    - every report
- Each defect has a test in `src/lib/poc/audit.test.ts` that failed before the fix and passes after it.

Verdicts:

- **OK**: works as intended.
- **fixed**: commit named.
- **still wrong**: with the reason.

## 1. Sales

| Item | Should do | Did | Verdict |
|---|---|---|---|
| Create invoice (form, items) | Lines fill from items, and totals use bigint VAT | 3 × Flat white + Brand refresh = 6,500.36 + VAT 975.054 = 7,475.414. Saved with the same totals | OK |
| Quantity 1.5 / 0 / −1 | Refused with a clear message | 1.5 showed "Amounts must be numbers with at most 6 decimal places". −1 saved a **negative invoice** | **fixed**: `poc: fix credit notes and document lines` |
| Line account, contact, VAT, due date | Must be an income account for a customer, and a VAT of 0% or 15% | The API took any account (even 1000), any contact, any VAT rate and an empty due date | **fixed**: same commit |
| Approve | Dr AR 7,475.414 / Cr 4000 6,500.36 / Cr 2100 975.054 | Exactly that. The trial balance balances | OK |
| Void an approved invoice | Full reversal | Exact reversal. The books balance | OK. The reversal is now dated on the invoice's own date (`poc: fix void`) |
| Void a credited invoice | Refused until the credit note is removed | It reversed the full total while the credit note stayed applied, so **AR was 230 short** (Lumen INV-0002, from the UI) | **fixed**: `poc: fix void`. The Void button is also hidden when a credit note is applied |
| Void twice, void a credit note, void a quote | Refused | They posted a second reversal (AR −4,830), an invoice-signed reversal of a credit note, and a journal for a quote | **fixed**: `poc: fix void` |
| Quote → invoice | One invoice, and only from an approved quote | Converting the same quote twice made two invoices | **fixed**: `poc: fix quote and purchase order convert` |
| Credit note applied to an invoice | Reduces that invoice's outstanding, and updates its status | The form had **no way to choose the invoice**, so every credit note made in the UI credited AR and reduced no invoice. The API also applied credit notes to drafts, to other customers' invoices, or beyond what was owed | **fixed**: `poc: fix credit notes and document lines`. Checked in the browser: CN-0003 applied 115 to INV-0005, and AR still ties to the documents |
| Overdue status | Overdue only once past the due date | Every invoice's status matched an independent recomputation, and one due today is not overdue | OK |
| Generate due (repeating) | One draft per missed month, with dates from the original issue date and the same terms | INV-0003 (issued 24 Sep, 14 days) made 24 Oct / due 7 Nov and 24 Nov / due 8 Dec. A second run made nothing | OK |
| Share online invoice, `/i/<token>` | Public read-only page for the token. Wrong token, draft or sequential id refused | It opened with its lines and totals. `wrongtoken` and the invoice id both returned 404 with "This invoice is not available". Sharing a draft was refused. Print: the button is `print:hidden`, and the card loses its border and shadow in print | OK |
| Save form on a refused save | Form stays open with the error | It closed and lost the input | **fixed**: (DocForm, in the credit note commit) |

## 2. Purchases

| Item | Should do | Did | Verdict |
|---|---|---|---|
| Create and approve a bill | 2 × 300 at 15% + 640 zero-rated = 1,330 (VAT 90). Dr expense, Dr 1300, Cr 2000 | Exactly that | OK |
| PO → bill | Only from an approved purchase order, and once | 1,080 + 162 = 1,242 bill. But `purchase.convert` on a **bill** marked it "billed", which dropped it from aged payables while AP still held it | **fixed**: `poc: fix quote and purchase order convert` |
| Mark paid (demo) | Pays an approved bill from 1010 | Also "paid" a draft bill (AP went −736) and accepted purchase orders | **fixed**: `poc: fix "Mark paid (demo)"` |
| Pay a bill over 1 USDC | Refused with a clear message, and nothing signed | The API refused it with AMOUNT_CAP and "…Nothing was signed." On the page (Sizwe Legal, 2,760), the reason showed under the bill, but the status bar said **"Pay BILL-0003: done"**. Every action's error message also **vanished within 5 s**, because the background refresh cleared it | **fixed**: `poc: fix a refused bill payment showing "done"` (now "Pay BILL-0003 failed. Nothing was paid.") and `poc: fix action error messages vanishing` (still shown after 12 s, cleared by Try again). No transfer was ever attempted: the cap check runs before any send |

## 3. Items

| Item | Should do | Did | Verdict |
|---|---|---|---|
| Create / delete | Unique code (ignoring case). A sales item needs an income account. VAT 0% or 15% | TONER (I buy this, 95.50) was created and then deleted from the page. `latte` was refused as a duplicate of LATTE. Account 6000 on a sales item was refused | OK |
| Use on an invoice or bill | Price, VAT and account carried onto the line | **Invoice:** Flat white 0.12 / 15% / 4000 and Brand refresh 6,500 were carried over, and qty kept. **Bill:** TONER was carried over at 95.50 / 15% / 6000, total 109.825 | OK |
| Empty price | Should a blank price save? | It saves the item at 0.00. That is harmless, but likely unintended | still open (minor) |

## 4. Ledger integrity

The checker ran after every action above. Throughout:

- every transaction summed to zero
- the trial balance balanced
- AR, AP and VAT tied to the documents

The exceptions were the defects listed above, each now fixed. Manual journals could post to 1100 receivables, which made AR disagree with the invoices; see section 6.

## 5. Reports (each recomputed from the entries)

| Report | Verdict |
|---|---|
| P&L (Nov, compared with Oct) | Income 3,915.20, expenses 4,188.04, net −272.84. October net was 18,850.00. Every figure matches the recomputation. **OK** |
| Balance sheet | Assets = liabilities + equity (with current earnings) at every date checked. **OK** |
| Trial balance | Debits = credits. **OK** |
| Aged receivables / payables | Bucket edges: due today = Current, 30 days = 1–30, 31 = 31–60. These were right. But a **past "As at" date** still listed invoices issued later and ignored payments made later: 1 Oct showed 19,872 owed instead of 4,002. **fixed**: `poc: fix aged receivables and payables as at a past date`. The aged total now equals AR/AP on the balance sheet for any date |
| VAT201 | Output equals the movement on 2100, and input the movement on 1300, for the period. These tie to the documents. **OK** |
| Cash summary | A settlement payout from 1000 to the merchant's own settlement wallet 1020 counted as **cash out**, and 1020 was ignored. **fixed**: `poc: fix cash summary` |
| General ledger | Opening + movements = closing for every account. But rows ran in posting order, so a recode back-dated to 9 Nov showed after 27 Nov lines with the wrong running balance. **fixed**: `poc: fix general ledger row order` |
| Executive summary | Built from the reports above. **OK** |
| Comparison periods | Previous period (Nov → Oct 1–31) and last year use the right ranges, and both columns match the recomputation. **OK** |
| Drill-down | P&L row "6200" opened the general ledger for 6200, 1–30 Nov. As-at reports drill from the beginning. **OK** |
| Export CSV | P&L compare CSV has the same rows and figures as the screen (exact to 6 places, where the screen shows 2). **OK** |

## 6. Accounting

| Item | Should do | Did | Verdict |
|---|---|---|---|
| Manual journal | Balanced only, never on wallet or control accounts | Unbalanced was refused. But it posted to **1100** (AR then disagreed with the invoices by 10), to 2000, and to the on-chain wallet 1000 (which breaks the daily close) | **fixed**: `poc: fix manual journals, recode and bank rules`. The form no longer lists them |
| Find and recode | Reverse and repost on the original date, history untouched, refusals | Recoding BILL-0003's 6000 line to 6200 reposted on 9 Nov (its date), with the original line untouched. Recoding the same line twice, or an unknown id, was refused. **1020** (merchant settlement wallet) was accepted as a target | **fixed**: same commit |
| ZAR column | USDC × 18.10, in cents, with sign | −0.001 USDC showed **"R 0.01"** (the minus sign was lost under R 1) | **fixed**: `poc: fix ZAR amounts` |

## 7. Bank rules

| Item | Should do | Did | Verdict |
|---|---|---|---|
| Create / delete | Saved and listed. Refusals are clear | **On the page:** an empty rule was refused ("A bank rule needs a wallet or an amount range"). "Market stall 0.01–0.05 → 4100" was created and then deleted, and the empty state came back. **API only:** min above max was refused ("The minimum is above the maximum") | OK |
| Apply to suspense | Codes unreferenced receipts already in suspense | Unit tests only (`xero.test.ts`). This was **not exercised live**: it needs a real unreferenced receipt, and this audit sent nothing | OK (unit tests only) |
| Never override a payment reference or risk hold | Reference first, then risk, then rules | `reconcile` picks the intent first. `applyBankRules` skips receipts with an intent. Test: "bank rule: never overrides a payment reference match or a risk hold" | OK |
| Ordering | First matching rule wins, in creation order | As documented ("Checked in order"). There is no way to reorder rules except delete and re-create | OK (limitation) |
| Code to 1020 | Refused (a wallet) | Was accepted | **fixed**: `poc: fix manual journals, recode and bank rules` |

## 8. Buttons, links and states

Clicked in the browser:

- **Sales:**
  - New invoice: items, qty, save
  - Approve and Void
  - Credit note with "Applies to invoice"
  - Repeating → Generate due, which made INV-0009/0010 on the first run and nothing on the second
  - "online invoice": it opens `/i/<token>`
- **Purchases:**
  - New bill with an item
  - Pay (testnet) on the 2,760 bill: refused
- **Items:** Save item, Delete.
- **Accounting:**
  - Manual journal: posted 12.50 Dr 6000 / Cr 3000. The account lists leave out 1000, 1020, 1100 and 2000
  - Find and recode: ticked one line and recoded it 6000 → 6200 on 9 Nov. The move-to list leaves out 1020
- **Reports:**
  - P&L compared with the previous period
  - Balance sheet compared with the same date last year: 78,081.94 = 7,339.78 + 70,742.16
  - Trial balance: 81,682.48 = 81,682.48
  - Aged receivables as at 1 Oct: 4,002.00
  - Cash summary
  - General ledger in date order
  - Drill-down from a P&L row
  - CSV for P&L compare, aged and GL
- **Dashboard:** every card tied to the documents. AR 19,872.23 (4,600.23 awaiting + 15,272.00 overdue), drafts 21,286.50, bills awaiting 630.25 / overdue 2,760.00, and the ageing buckets.
- **States:**
  - **Server stopped:** the page shows an alert with Try again. The wording "Failed to fetch" is raw but present.
  - **Empty states:** the empty bank rules list shows its next step.
  - **Reports:** the "Nothing in this report" state never appears, because every report always has its total rows. That is harmless.
- **Not rendered:** the print layout was judged from its CSS (`print:hidden`, `print:bg-white`), not a printed page.

## Behaviour changes to be aware of

- **Voiding now back-dates the reversal** to the invoice's own date, like Xero. A void therefore changes the earlier period's P&L and VAT201, which had previously been reported with the sale.
- **A credit note must now name its invoice.** Saved books made before this fix may hold unallocated credit notes:
  - Approved ones keep crediting AR, so aged receivables will differ from AR by their total.
  - Draft ones can no longer be approved; void them, or re-create them with "Applies to invoice".

## Still wrong / handed over (not fixed here)

- **A voided invoice keeps its open pay link.** A late payment to it would still be applied to the void invoice. Payments are the other session's scope.
- **"Pay (testnet)" (`purchase.pay`) does not itself check that the bill is approved.** The page only offers it on approved bills.
- **`sales.payLink` does not check the invoice status.** Through the API, a draft or void invoice can get a pay link.
- ~~**Void, approve and recode have no confirmation dialog.**~~ **Fixed** by `poc: fix irreversible actions running on one click`. Void, Approve, Recode, Delete rule or item, and Mark paid (demo) now ask first, in an accessible modal that names the document and its effect. Cancel and Esc do nothing.
- ~~**Fractional quantities** (e.g. 1.5 hours) are not supported.~~ **Fixed** by `poc: fix fractional quantities`. Quantities may have up to 4 decimal places, held as qty × 10^4 integers, and older books are migrated on load.
  - Checked in the browser: 1.5 × 6,500 = 9,750 + VAT 1,462.50.
  - Checked live: 18 old-format lines migrated, with every total, entry and report unchanged.
- **The dashboard wallet cards do not show 1020**, the merchant settlement wallet.

## Re-check after the fixes

After the fixes, the demo books were reset and every defect above was tried again through the API. Each was refused:

| Defect tried again | Refusal |
|---|---|
| Void a credited invoice | "INV-0002 has a credit note applied: it cannot be voided" |
| Second quote conversion | "QU-0001 is already invoiced" |
| Mark paid (demo) on a draft bill | "Approve BILL-0004 before paying it (it is draft)" |
| Convert a bill | "Not a purchase order" |
| Void a credit note | "Only invoices can be voided" |
| Journal to 1100 | "1100 cannot take a manual journal: …" |
| Credit note with no invoice | "Choose the invoice this credit note applies to" |
| Quantity −1 | "Line 1: the quantity must be a whole number of 1 or more" |

The independent checker found no problems as at 1 Oct, 10 Nov and 27 Nov. Aged receivables as at 1 Oct is now 4,002.00, which matches AR on the balance sheet.

Tests: 293 before, 306 after the audit. After merging `poc/xero-parity` and the two follow-ups: 342 tests, 341 passing.

The one failure is flaky and comes from the live-money audit: `audit-live.test.ts` "a request closes once its invoice is fully paid…". It fails in about 1 run in 3–7, because the intent's random tag sometimes makes the 0.06 receipt fall short.
