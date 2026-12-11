# ArcRail: status of the two proofs of concept

As at 10 December 2026. Both run on Arc **testnet** (chain 5042002) with valueless test USDC.
"Proven" means it was run on the cloud copy and the transaction was confirmed on chain.

- **Desk (merchant app):** https://arcrail-desk-test.onrender.com (key-gated)
- **kit-app (built on Circle App Kit):** https://arcrail-kit-test.onrender.com (key-gated)

## 1. Desk (merchant app)

### Working, proven in the cloud

| Process | What was tested | Proof |
|---|---|---|
| Capped transfer with proof | 0.01 USDC desk → receiver, 8 checks, 4 of 4 Arc operators agree | tx `0x768a4434…b602`, block 75090705; evidence file in `docs/proof/` verifies offline |
| Get paid | Payment request created, paid on chain, matched to the request automatically | tx `0x620b17ed…9ba1` |
| Settlement to the merchant | Payout net of the 1.5% fee, sent in a batch ("Pay batches now") | tx `0x01138f9b…48e6` |
| Daily close | Books against the chain: difference 0 | close_00168 |
| Wallet sync | Catches up with the chain (32,000 blocks per run) | sync complete |
| Books in the cloud database | Loads the real books from Neon (11 invoices, 6 bills, journal intact) | checked live |
| Public customer pay link | Opens with its secret and no key; wrong or missing secret refused; merchant app stays locked | tested with no cookie |
| Key gate and rate limit | Everything else needs the tester key; 120 public requests a minute per visitor | tested |
| One sender only | The cloud copy is the only copy allowed to send; others refuse | database row checked |

### Working, tested locally or by automated tests only (not re-run in the cloud)

- Invoices, quotes, credit notes, bills, approvals, items, repeating invoices
- Bank rules, recode, reconcile exceptions, risk holds, refunds of duplicate payouts
- Reports: profit and loss, balance sheet, trial balance, aged receivables and payables, VAT201, general ledger
- Insights, budgets, tracking categories, cash-flow forecast
- Memo payments, instant payout, bill payment from the operating wallet
- Treasury panel (swap, bridge, shared balance through the desk's kit wallet): status loads live in the cloud; no action was run there
- Merchant API (v1) with API keys, and signed webhooks: covered by tests, never called by a real outside system
- Database backup and restore; several merchants kept apart

573 automated tests pass.

### Dormant or simulated

| Item | State |
|---|---|
| Rand pay-in and payout (EFT, card, bank transfer) | **Simulation**, labelled on screen. No bank is connected |
| Login and 2FA | Not built (set aside on purpose). The tester key stands in for it |
| Contacts and Settings pages | Greyed out, "soon" |
| Sanctions screening | A small fixed list, not a live feed |
| Mainnet | Refused by design |
| Fly.io hosting files | Unused (no card); Render is the host |
| Legal approval | None claimed. `docs/COMPLIANCE.md` is a map for a lawyer |

## 2. kit-app (Circle App Kit)

### Working, proven in the cloud

| Process | What was tested | Proof |
|---|---|---|
| Pay out | 0.01 and 0.05 USDC to outside wallets | tx `0xff7f0537…a1f0`; demo wallet `0xc295…A8cd` holds 0.05 |
| Swap | 0.50 USDC → 0.532282 EURC; 0.50 USDC → 0.00000185 cirBTC | final on Arc |
| FX screen | Price first, then convert, on App Kit swap | live quote shown |
| Shared balance (Circle Gateway) | 0.50 in, 0.20 paid out | confirmed by Circle |
| Earn | 0.30 into a vault, 0.10 back out | final on Arc |
| Borrow | 0.1 USDC loan against cirBTC opened and repaid, from kit-app's own loan wallet | tx `0x7ac08364…58c1`, `0x3ff5f7a0…6fe0` |
| Bridge | 0.2 USDC out to Base Sepolia, 0.1 back into Arc | tx `0x27ce291d…e993` (Base), `0x19cb0cf2…2367` (Arc) |
| Get paid | A test customer paid a request; it turned Paid by itself | tx `0xf4c488d0…a7c8` |
| Public customer pay link | Opens with its secret and no key; wrong code shows nothing | tested |
| Spending limits | 1 USDC each, 5 an hour, counted from the chain so a restart cannot reset them | refused correctly when the chain could not be read |

199 automated tests pass.

### Loaded but not exercised by this review

Books, Reports, More, More on Arc (agents and contracts) and Network pages open without errors. Their actions were not run in this round.

### Dormant or limited

| Item | State |
|---|---|
| Circle StableFX (16 currencies incl. rand ZARU) | **Not connected.** Needs a StableFX sandbox key from Circle sales |
| Card top-up | Circle's **sandbox** widget: no real money moves |
| ArcRail's own fee on swaps | Built, switched off |
| Bridge chains | Only Base Sepolia is switched on for the wallet; other chains quote only |
| Private transfers | Not live on Arc; the app says so |
| Login | None; the tester key stands in for it |

## 3. Known limits of the current hosting

- Render free tier: each app sleeps after 15 quiet minutes and takes about a minute to wake.
- No auto-deploy: each release needs a Manual Deploy click on Render.
- The disk is wiped on every sleep. Books and the payment journal live in the database and on chain, so nothing is lost.
