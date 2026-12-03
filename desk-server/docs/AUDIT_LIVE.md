# Live money-flow audit: 27 Nov 2026

DEMO.md sections 1–6 and 8, plus overpay, pay without reference, Settle queued now and the live tracker. Every flow ran live on Arc testnet (chain 5042002) through the app's own API calls, the same calls the pages make, with the testnet notice ticked.

Each result was checked three ways:
- **On chain:** receipt status, from, to and value. For memo payments, the Transfer log.
- **In the books:** ledger balances, invoice and request status, and settlement.
- **On the tracker:** the row's stages and status (`/api/poc/pipeline`).

| | |
|---|---|
| Wallets | desk / merchant settlement wallet `0x5c75…2fd8`; collection wallet `0x4d22…fcd4` |
| Budget | 0.975 USDC sent by customers (the desk wallet acting as the customer). Peak hourly spend, chain-counted, was 1.66 of 5. |
| Commits | ten fixes, each tests first: `e666228` … `aaed676` (list below) |
| Tests | 314 / 314 |

## Flows

| # | Flow | Expected | Actual (tx) | Verdict |
|---|---|---|---|---|
| 1 | QR exact pay (INV-0009, 0.046) | The tagged amount is paid and matched **exact**. Invoice paid. Fee 1.5%, net paid out. Tracker reaches Settled. | Pay `0xdf4b088c…edffac`: success, desk → collection, 0.048975. Matched exact; invoice paid. Fee 0.000734 (6300), payout `0x0280aaaf…187a51` 0.048241 collection → desk. The 1020 ledger rose by the net and 1000 is unchanged. Tracker reached Settled after sync. | OK |
| 2 | Pay with memo (INV-0010, 0.046) | One Memo-contract transaction matched **by memo**. Invoice paid. | `0xaaf9d45a…97c474c`: success, to the Memo contract `0x5294…e505`, value 0, 292 bytes of calldata. Its logs carry a Transfer desk → collection of 0.045949 and the Memo event. Rule "memo pi_00181; exact match"; payout `0x5bededb3…9de17716f`. **But the invoice stayed partly paid: 0.045949 was paid on a 0.046 invoice.** | **Fixed** (`52c8bbf`, `39eabd7`): the pay link asked for less than the invoice |
| 3 | Pay half, then the rest (INV-0012, 0.115) | Half: underpaid, request partly paid, half paid out. Rest: invoice paid. | Half `0x75ad2395…ac0754d`, 0.069766, underpaid. Its payout first queued with "Couldn't confirm this hour's spending on chain", then with raw viem 429 text. After the fixes, "Settle queued now" paid `0xde726693…71cdbe7` (0.06872). Rest `0x90fd765a…c36094b4` 0.069766: invoice **paid**; payout `0x516e2ab7…211d166c`. | **Fixed** (`96164ca`, `0aac5b5`, `83aae93`, `980ebb5`). The rest overpays by the tag; see the known limitation. |
| 3a | INV-0011 (paid half before the pay-link fix) | — | Half `0xc65b1463…f9e104b4`; payout `0x26407a78…9e02c707`. Its request asks 0.112549 on a 0.115 invoice. | Left half paid; see open items |
| — | Overpay (INV-0013, 0.0345) | The excess is held as customer credit (2200). Invoice paid. | `0x7c00f490…05ed2f3f`, 0.092918: rule "overpaid: excess held as customer credit", 2200 +0.05, invoice paid, payout `0x4fa3b8ae…1a79a6f95`. Pay link 0.042918, under a cent over the invoice. | OK |
| — | Pay without reference, then Match (INV-0014, 0.0575) | A suspense exception with suggestions, then Match pays the invoice. | First try refused before signing (QuickNode 429 on the balance read). Retry `0x17a09cc1…669cd3a7c` 0.06: exception with suggestions [INV-0011's request, **INV-0014's**, …]. Match → invoice paid; payout `0x66c59ff0…2cecb8` after "Settle queued now". **The request stayed "partly paid".** | **Fixed** (`83aae93`; `1fa76e6`, `ad2d807`, `aaed676`) |
| 4 | Bill paid in USDC; over-cap bill refused | BILL-0005 paid with its tx, gas under 6100. Sizwe Legal's bill refused with AMOUNT_CAP and the other still pays. | Batch [BILL-0003 2,760, BILL-0005 0.046]: BILL-0003 refused with AMOUNT_CAP, nothing signed. BILL-0005 first refused for funds (0.028538 in the collection wallet). Paid later `0x5e997000…f7fde70e` 0.046: success, collection → desk, bill paid, outbound "payment of BILL-0005 (gas recorded)". **That bill spent money owed to a held receipt's payout.** | **Fixed** (`64dd43e`). See open items for the design question. |
| 5 | Risk hold (> 0.5) and Approve and release (INV-0015, 0.506) | Held in 2160 with its reasons, then on release matched and paid out. | `0x43f73f32…4f896c0`, 0.515133: **held** ("Amount is above the review threshold"), 2160 −0.515133. The tracker said "Received, held for risk review". Release → matched exact, invoice paid, 2160 back to 0. Payout first refused for funds (the bill above had used 0.046), then paid `0x3e12c351…2c0359` 0.507407. | OK once fixed (`64dd43e`) |
| 6 | Reconcile: exceptions, bank rule on a stray receipt, settlements, Sync now | The stray lands in suspense; the rule codes it to 4100 and closes the exception; settlements list; sync adds nothing twice. | Stray `0xc3dbaaf4…e4932f` 0.02 → exception → rule "Market stall cash-ups" (from the desk wallet, 0.02–0.02 → 4100) applied 1, exception closed, tracker "Done: by bank rule". I deleted the rule afterwards. Every "Sync now" added 0 duplicates. | OK. A bank-rule receipt is never paid out; see open items. |
| — | INV-0006 missed payout (user: "Yes, pay it out") | Backfill once, pay once, tracker Settled. | Backfill (`e666228`) queued gross 0.233293, fee 0.003499, net 0.229794. Paid `0xf2854048…23fbe7eb`: success, collection → desk. Tracker: Settled. | **Fixed** |
| — | Settle queued now after a refusal | A queued payout keeps a plain reason, and "Settle queued now" pays it once. | I didn't force the hourly cap. Payouts queued naturally on network and funds refusals; each was paid by one "Settle queued now" once possible. The journal shows one transaction per `settle-…` request id. | OK |
| 8 | Daily close | Ledger 1000 equals on-chain balance minus retained fees; difference 0. | `close_00354`: difference **0**, ok. Trial balance sums to 0; no open exceptions; no queued payouts. The 1000 balance is −0.01188; see open items. | OK |

Tracker at the end:
- INV-0006, INV-0009, INV-0010, INV-0012, INV-0013, INV-0014 and INV-0015: Settled.
- INV-0011: "Partly paid: 0.052549 of 0.112549".
- BILL-0005: "Paid and confirmed on chain".
- The stray receipt: "Done: by bank rule".

## Defects found and fixed

Each fix was tests first, one commit each, with a GUARD line naming its test.

1. `e666228` **Receipts matched before instant settlement were never paid out.** Added `settle.backfill` and a "Queue missed payout" button on the tracker row. It queues once per receipt and posts the fee once.
2. `52c8bbf` **Pay links asked for less than the invoice.** The base was floored to whole cents. RPC refusals were also stored as raw viem text.
3. `96164ca` **Payouts queued with "Couldn't confirm this hour's spending".** The four operators were read one after another inside one 15 s budget. The first takes about 10 s even when healthy; the next, dRPC, needs over 60 s for an hour of logs.
4. `39eabd7` **Pay links overcharged by up to 0.02** after fix 2 (rounding up). Now the tag is drawn first, then the smallest whole-cent base that covers the invoice. The amount is always at or above the invoice and less than a cent over.
5. `980ebb5` **Raw RPC error text at any stage.** A 429 at the dry run came back as SIMULATION_FAILED with viem text. Any transport failure now reads "Arc network busy… Nothing was sent."
6. `0aac5b5` **Racing operators wasted RPC quota.** Fix 3 raced all four, and the losers kept reading, adding to the 429s. The read is now hedged (next operator after 2.5 s or on failure), and the others stop once one has the full hour.
7. `83aae93` **One rate-limited operator refused a send.** The engine read chain id, balance and the dry run from one cached operator; a 429 there stopped the send. These reads come before any signature, so they now move to the next healthy operator on a transport failure. Reverts aren't retried, and broadcast already went to every operator.
8. `1fa76e6`, `ad2d807` **A request stayed "partly paid" after its invoice was paid.** A round receipt matched by hand (or a memo for the invoice total) left the request open, so it kept its tag for the next pay link. One old test asserted that behaviour and was updated.
9. `64dd43e` **Bills spent money owed to merchant payouts.** A bill may now spend only the collection wallet's balance less payouts queued or in flight, receipts held for review and retained fees. Otherwise it is refused with FUNDS_OWED.
10. `aaed676` **Requests matched before fix 8 stayed partly paid.** A sweep on every sync closes them; INV-0014 healed live.

Later additions:
- `32af24b` and `d19eb57` **The network-failure pattern matched "5dd" instead of a 5xx status.** A 503 from an operator showed as raw engine text.
- `aca1ced` **A voided invoice kept its open pay link** (from the books audit). Voiding now expires the link, the pay page offers no payment, and a late payment goes to suspense as "Paid to a voided invoice", not to AR, with no payout.
- `aed6c3a` **`purchase.pay` didn't check approval itself** (from the books audit). It now refuses anything but an approved bill awaiting payment, before any send.
- Note: `83aae93` (failover in `rpc.ts`) is superseded on poc/integration by the desk session's failover inside `healthyRpc()` (6328c00).

Tests: 314 / 314 after these.

## Leftovers cleaned up (user: "clean up the smaller leftovers too")

- `369c6f0` **Paying in parts now sums to exactly the amount due.** Every part but the last carries the tag; the last is the exact rest, matched by a unique exact remaining amount. No more 2200 credit.
- `b13cadb` **Two new actions on Sales:**
  - **Write off** a balance of 0.01 or less: Dr 6000 / Cr 1100, and the invoice turns paid.
  - **Replace pay link:** expires the request with reason "superseded" so a fresh link can be issued.
- `c19882a` and `ab42d04` **Transfer to the collection wallet.** It's the merchant's own money, moved operating → collection, saved before sending and booked Dr 1000 / Cr 1020 with its gas. Sync matches its arrival as that transfer.

Applied live, each approved by the user and sent once:

| What | Result |
|---|---|
| Restore the fees BILL-0005 used ("Yes, send both") | `0xd8e070db10b0942c776f291ef9cf0c7af0fbd7126ca0148b2cd3dffecc5b6776`: 0.01188, operating → collection, success. Matched on sync. Gas 0.00042 booked from 1020. |
| INV-0011 ("Yes, send both") | Old request pi_00201 expired as superseded. New link pi_00395 (0.066266 for 0.062451 owed). Pay exact `0x06c47a6247f5b2251bae334d7c5ebc441f8764ec07fd81d2307477d786acf4d5` was matched exact; payout `0x48fc746d18f9a9c94859d43f0dd1013c77014bbb27a920a915081f52f419eea1`. Invoice paid; tracker "Settled". |
| INV-0010 ("Yes, write it off") | 0.000051 written off (Dr 6000 / Cr 1100). Invoice paid; tracker "Settled". |
| Daily close | `close_00411`: difference 0, ok. No open exceptions. |

**Ledger 1000 is now −0.00084** (it was −0.0123 before the restore, which brought it back by 0.01188). This drift is systemic, not BILL-0005's. Each payout's gas is paid by the collection wallet and booked to the merchant (Dr 6100 / Cr 1000). Physically it comes out of ArcRail's retained fees, so 1000 slowly goes negative while the close still balances. Options, nothing built:
1. **ArcRail bears payout gas (bookkeeping only).** Don't book payout gas on the merchant's ledger; count it against retained fees in the close (retained = fees − payout gas). 1000 stays at zero, and the merchant's 6100 no longer carries ArcRail's costs.
2. **The merchant bears it, deducted from the payout.** Net = gross − fee − the dry run's gas. 1000 stays at zero, and the merchant sees the gas on each payout line. This needs the gas known before sending, which the engine's dry run gives.
3. **Periodic top-up.** Leave the booking as is and move the accumulated gas back from the operating wallet now and then, like today's restore. One send per top-up, no code change.

For the −0.01188 shortfall itself, the options were:
- **A send back:** done, as approved. Dr 1000 / Cr 1020, the merchant's own money returned.
- **A bookkeeping-only reclass:** Dr 1000 / Cr a receivable from the merchant, or a write-off to ArcRail's expense. No transfer, but on chain the fees stay short.

## Still open (for the user)

1. **Bills vs instant settlement (design).** Bills pay from the collection wallet, but instant settlement moves the merchant's money out of it as soon as it arrives. After fix 9, a bill pays only from free funds: in practice the bank-rule income and the rounding left there. In the Yoco model, bills would come from the merchant's own wallet. On testnet that wallet can only send back to the collection wallet, so this needs a product decision.
2. **Receipts coded by a bank rule (or matched to an account) are never paid out.** Settlement and backfill follow payment requests only. Here, 0.02 of merchant income sits unsettled in the collection wallet.
3. **Collection-wallet ledger (1000) is −0.011880.** BILL-0005 and its gas were paid before fix 9, partly from ArcRail's retained fees. The merchant owes ArcRail 0.01188, unless the user writes it off.
4. **INV-0010 has 0.000051 outstanding.** It was paid through a pay link created before fix 2. A new pay link now asks for under a cent.
5. **INV-0011 is half paid through a request made before the fix.** That request asks 0.112549 on a 0.115 invoice, so paying "the rest" through it would leave 0.002451 owed. "Get pay link" reuses the open request. The fix is to expire or void that request, then issue a new link.
6. **Known limitation: paying by tag in parts overpays.** Each extra part ends in the tag, so the last part overpays by under a cent, held as customer credit (2200). INV-0012's rest overpaid 0.009766. Paying by memo avoids it.
7. **Match suggestions rank by amount closeness.** INV-0014's receipt suggested INV-0011's request first, whose remaining 0.06 equals it exactly.
8. **The public Arc RPCs rate-limit under load.** Fixes 3, 6 and 7 make the engine ride it out. A send can still stop, safely, with "Arc network busy" if every operator refuses.
9. **The hourly cap wasn't hit live.** It was read before every send, and its message is covered by tests. It wasn't forced, per the brief.
10. **DEMO.md (Arc Redo's file):**
   - The data-feed bill is 0.046 (0.04 plus VAT), not 0.04.
   - The pay page button is "Pay exact · …", not "Send exactly …".
