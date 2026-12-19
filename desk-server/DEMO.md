# ArcRail merchant PoC: demo walkthrough

ArcRail works like Yoco on Arc testnet (chain 5042002). A customer pays the merchant's invoice in USDC into ArcRail's collection wallet. The books reconcile themselves from the chain, with no bank statement to upload. ArcRail then pays the merchant straight away, minus a fee.

Testnet only. Testnet USDC has no value. Every transfer goes through the desk's engine, which allows at most **1 USDC per transfer** and **5 USDC per rolling hour**, and refuses anything else with a plain reason.

## Before you start

1. Fund the desk wallet at https://faucet.circle.com (Arc Testnet, USDC). The desk header shows its balance.
2. Run `npm run dev` and open http://127.0.0.1:8080. The desk home has a **Merchant app (PoC)** link to `/app`.
3. The demo books are seeded on first load. To start again, POST `{"type":"reset"}` to `/api/poc/action`. That clears the books, not the chain.
4. Every payment button has a **testnet notice checkbox**. Nothing is signed until you tick it.

Live sends spend from the hourly room. A full run of this walkthrough uses about 1.5 USDC.

## 1. QR payment (exact amount)

1. **Sales**: find the café invoice ("Walk-in café customer", flat white + croissant, 0.23 USDC incl. VAT, reference "Live testnet demo: pay me by QR").
2. Click **Pay link / QR**. `/pay/<id>` opens:
   - the merchant name
   - the amount to send, whose last four digits are the **reference tag**
   - the expiry
   - a QR code (an EIP-681 link for native USDC on chain 5042002) with the copyable address and amount
3. Tick the notice and click **Pay exact · …**. The desk pays as if it were the customer.
4. The page shows **Paid. Thank you.**, the reconciliation result **matched / exact match**, and the transaction link. The invoice turns **paid**.
5. Under it: gross, the **1.50% fee (demo rate, not a price)**, net to merchant, and the **Settlement** transaction. ArcRail has already paid the merchant.

Checked live: tx `0xd92929a2…9d99987c` (0.233293 USDC; tag 3293).

## 2. Pay with memo (Arc Memo contract)

1. Create an invoice under 1 USDC (**Sales → New invoice**, or use the **Items**: Flat white, Croissant), approve it, and open its pay link.
2. Click **Pay with memo**. One transaction does both jobs: it pays and labels the invoice on chain. It is Arc's Memo contract wrapping a USDC transfer, with the payment request id as `memoId`.
3. The result shows a **by memo** badge, with the rule `memo pi_… ; exact match`. A memo matches on its id, not the amount's digits.

The desk allows this one contract call only, approved by the operator on 27 Nov 2026. Everything else is still refused: any other contract or function, a recipient that isn't the desk's own, a non-zero value, a memo inside a memo, or an amount over the cap.

## 3. An invoice paid in parts

1. Make a new invoice (for example 0.80 USDC) and open its pay link.
2. Click **Pay half**. Reconcile matches it as **underpaid: intent stays partly paid**. The invoice shows **partly paid** with what's still outstanding, and that half is settled to the merchant.
3. Click **Pay the rest · …**. The invoice turns **paid**, with the second half matched to the same request. "Pay the rest" sends exactly what is left; reconcile matches it to the same request by that exact remaining amount, so there is no credit and the invoice ends exactly paid.
4. Invoices over 1 USDC show a **pay in parts** plan automatically (each part ≤ 1 USDC).

Also on the pay page:
- **Overpay** keeps the excess as a customer credit (account 2200).
- **Pay without reference** lands in suspense as an exception, with suggested matches.

## 4. A bill paid in USDC

Bills are paid from the merchant's **operating wallet** (account 1020), where instant payouts land: the merchant's own money. They never come from the collection wallet that customers pay into and ArcRail settles from. The dashboard shows both wallets side by side.

1. **Purchases**: the bill "Testnet data feed (live demo bill)" from Cloud Host Co is 0.046 USDC (0.04 plus 15% VAT).
2. Tick the notice and click **Pay (testnet)**. You can also select several bills and click **Pay in USDC (testnet)** to pay them in one batch.
3. The bill turns **paid** with its transaction. The books show Dr 2000 Accounts payable / Cr 1020 Operating wallet, and the gas under **6100 Network fees**.
4. A bill can spend only what the operating wallet holds. Otherwise it's refused: "Not enough in the merchant's operating wallet: X available, Y needed".
5. Try **Pay (testnet)** on a large bill (for example Sizwe Legal's 2 760). It's refused per bill with **AMOUNT_CAP**: above the 1 USDC per-transfer cap, nothing signed. The other bills in a batch still pay. A draft or already-paid bill is refused too.

On testnet the engine may only send between the desk's two own wallets, so a bill's transfer lands in the collection wallet, never the supplier. The page says so. Chain sync matches that arrival to the bill by its transaction: it is not a customer receipt, so there's no fee, payout or exception. The daily close leaves it out of the merchant's collection balance, like ArcRail's retained fees.

Checked live: BILL-0006 `0xa883c3ee…d1b2f442` (0.046 from the operating wallet; tracker "Paid and confirmed on chain"; daily close ok).

## 5. A risk hold and release

1. Pay an amount above the **review threshold (0.5 USDC)**, for example **Pay half** on a 1.6 USDC invoice, which pays 0.8.
2. The receipt doesn't match. It's **held for risk review** (account 2160) with its reasons, shown under **Reconcile → Risk holds** and on the dashboard.
3. Click **Approve and release**. It goes through normal matching and settlement.
4. Every decision is in **Reconcile → Risk decisions (audit log)**, with its score and reasons, and whether the local blocklist or Circle screening decided.
5. A receipt from a blocklisted wallet, or one above the 1 USDC block limit, is **blocked**. Those can't be triggered from the desk's own wallets on testnet; the unit tests cover them.

## 6. Reconcile

**Reconcile** is the whole three-way picture:
- **Wallet transactions**: every transfer in and out, with the rule that matched it. Amounts are shown in full.
- **Exceptions**: unmatched receipts, with suggested matches, **Match** or **Keep in suspense**.
- **Bank rules**: for example "from wallet X, 0.01 to 0.05 → 4100 Other income". **Create rule**, then **Apply to suspense**.
- **Settlements: payouts to the merchant**, a Yoco-style payout statement: gross, fee, net, status and payout transaction. Payouts that waited for the hourly cap can be paid with **Settle queued now**.
- **Mark as duplicate payout / Refund duplicate payout**: for a payout that went out twice.
  - Checked live: the duplicate `0x0115fbf5…0d89` was refunded by `0xbb605b92…c4eccd76`.
- **Sync now** pulls new chain activity on demand. Pages also sync when they load.

## 7. Reports

**Reports**:
- profit and loss
- balance sheet
- trial balance
- aged receivables and payables
- cash summary
- general ledger
- VAT201
- executive summary

Things to try:
- **Compare with** the previous period or the same period last year. You get both columns and the change.
- Click any account row to **drill down** to its general ledger for that period.
- **Export CSV** on every report.
- **Accounting → Find and recode** moves posted lines to another account through a reversing journal. It never edits history.

## 8. Daily close

1. **Reconcile**, then **Run daily close**.
2. It syncs, reconciles, then compares the ledger's collection-wallet balance with the **on-chain balance minus retained fees**. The fees physically stay in that wallet.
3. **ok** means a zero difference. Any difference is listed for review.

## 9. Rand payments (SIMULATION)

No real rand moves: no bank, card network or EFT provider is called. Every rand screen says so, and the rate and fees are demo values. The simulator sits behind one interface (`src/lib/poc/fiat/provider.ts`), so a payment partner can replace it.

1. **Sales → New invoice**, **Currency: Rand (ZAR, simulated)**. Prices are typed in rand; the demo rate is frozen on the invoice. **Settle the merchant in** picks USDC or rand for this invoice; the default is set on **Reconcile → Rand payments and payouts**.
2. Approve it, open its **Pay link / QR**. Under **Pay in rand · SIMULATION**, choose instant EFT, card or bank transfer.
   - Instant EFT and card are paid at once.
   - A bank transfer shows a reference (e.g. `ARC-INV0008-1`) and waits. **Demo: the bank receives it** (or **Simulate deposit** on Reconcile) matches the deposit by reference. A deposit with an unknown reference goes to suspense (2150), listed under unmatched deposits.
3. Rand settlement: the fee goes to 6300, the net waits in rand clearing (1030) and posts to the simulated merchant bank (1040) on the next business day (weekends and South African public holidays skipped). The live tracker shows the value date.
4. Rand in, USDC out uses the **on-ramp float** (1060): real testnet USDC kept in the collection wallet. **Reconcile → Top up float** sends one live transfer from the operating wallet. A rand payment draws its USDC from the float, then the merchant is paid in USDC exactly like a USDC receipt (instant or batched). A rand payment larger than the float is refused until it is topped up. USDC in, rand out (off-ramp) keeps the USDC in the collection wallet, and one EFT per business day pays the merchant. The daily close is: chain = ledger + ArcRail's fees + float + USDC held for rand.

## Also in the app

- **Repeating invoices**: Lumen Studio's retainer and the Karoo coffee subscription are monthly. **Sales → Repeating tab → Generate due** creates the missing drafts. Running it again creates nothing more.
- **Online invoice**: **Share online invoice** gives a printable `/i/<token>` page. The token can't be guessed, and the page shows a pay link if one is open.
- **Products and services** (`/app/items`) fill invoice and bill lines.
- **Treasury** (Accounting tab), Circle App Kit on Arc testnet:
  - unified balance
  - swap USDC↔EURC, with estimates
  - bridge to Base, Ethereum or Arbitrum Sepolia
  - Gateway deposit

  Kit actions sign with a Circle wallet once configured (`docs/CIRCLE_TREASURY.md`).

## What is not verified yet

- **Circle wallets as the desk signer** (`docs/CIRCLE_WALLETS.md`) and Circle-signed kit actions have not run with real Circle keys. The desk header shows which signer is active. Until all six settings are set, the desk uses its local keys.
- **Circle Compliance Engine** does not list Arc as a chain, and access needs Circle's approval. Screening falls back to the local blocklist.
- **Real swap, bridge or deposit** has not run: only estimates. The smallest routable swap may sit above the 1 USDC cap.
- **The ZAR rate** is a fixed demo rate (18.10), and **the fee** is a demo rate (1.50%), not a price.
- **Rand payments are simulated end to end.** No payment partner (Ozow, Peach, Stitch, a bank) is connected.
- **The hourly cap** is counted from the desk's on-disk journal. A second process with its own journal would get its own allowance; run everything through one desk.
- **The `/api/poc` routes have no merchant login yet.** Cross-origin requests are refused, and the public view-only copy refuses every write.
