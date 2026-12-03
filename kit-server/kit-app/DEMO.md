# ArcRail on App Kit: walkthrough (slices 1 to 5)

A new ArcRail where Circle's App Kit is the engine for every money action. Arc testnet only. Test USDC has no value.

## Start it

From the repo root:

```powershell
npm --prefix kit-app run dev
```

Open http://127.0.0.1:3100. It answers on this machine only. Only one copy can run at a time: a second start fails because the port is taken.

The app has no packages of its own. It uses the desk's `node_modules` one folder up, so there is nothing to install.

## What you can do

Seen working in the browser so far: Home with the live testnet balance, creating a request, the pay page, and pay-out refusals (empty wallet, zero address, amount over the limit). A real pay-out was sent on 30 Nov 2026: 0.01 USDC through `kit.send`, fee estimate shown first, status Sent, hour ledger moved by 0.01 ([proof](https://testnet.arcscan.app/tx/0x1973d1cc8ccc82c0761e82e30a3a565d034220a4684c6612b06d1b5fc2cfbfb5)). The network fee was about 0.009 USDC, more than the desk's 0.002 reserve, so this app now holds back 0.05. A request was also seen turning to **Paid**: a test customer wallet paid the 0.50 USDC request through Arc's Memo contract with its reference ([proof](https://explorer.testnet.arc.io/tx/0x5a8c66cd21d1922045c42582ff4bb57b253152d08d8dfeea62d964927405722b)). The browser-wallet button itself has not been pressed with a real wallet yet.

1. **Home.** One USDC figure with its dollar value, split into "In your Arc wallet", "In your shared balance" and "Euros (EURC)", each with its own dollar value. Euros are never added into the USDC figure. If a lookup fails the figure says "unknown", never 0.
2. **Get paid.** Enter an amount (up to 1 USDC) and what it is for. You get a pay page (it opens on this computer only for now) with the amount, your wallet's QR code and address, and a reference such as `KIT-1qaxfncmbq`.
3. **Pay page.** A customer pays with their own wallet. "Pay with browser wallet" makes one call to Arc's Memo contract that carries the money and the reference together. The page turns to **Paid** within a few seconds and links to the proof on Arc.
   - Right reference, wrong amount: shown as **Wrong amount**, not paid.
   - No reference: the money still arrives and shows on Home under "Money in without a reference".
4. **Pay out.** Enter an address and amount. The app checks it, shows the kit's fee estimate, and asks you to confirm. Then it sends with `kit.send` and shows Sent, Failed or Checking.

## Before the first pay-out

The wallet starts empty. Get test USDC for the wallet address shown on Home from https://faucet.circle.com (choose Arc Testnet). A pay-out is a real testnet transfer.

## The safety rules, and where they live

| Rule | Where |
| --- | --- |
| Only one file may use the kit, a key or a signer | `src/engine/kit.server.ts`, enforced by `src/engine/guard.test.ts` |
| 1 USDC per action, 5 USDC per rolling hour, 0.05 USDC fee reserve | `src/core/payout.ts`; the hour ledger is shared with the desk (`.data/poc-kit-ledger.json`) |
| No double send | Each pay-out has an id saved before sending; the same id is refused a second time (`src/core/state.ts`) |
| Unsure whether it went out | Recorded as "Checking" and never retried automatically |
| Zero address, own address, blocked address | Refused before sending; a failed blocklist or balance check also refuses |
| Reading the chain | `src/chain/read.server.ts`, a public client that cannot sign; payments are read from Arc's system address only |

## Test customer

`scripts/test-customer.ts` is a throwaway testnet wallet that plays the payer. It is not part of the app and its key stays in `.data/`.

```powershell
node kit-app/scripts/test-customer.ts address
```

Send it a little test USDC from Pay out, create a request, then run it with `pay` and the request id (the part after `KIT-`).

## Checks

```powershell
npm --prefix kit-app run check
```

Runs typecheck, lint and the tests. Start the app once first: the dev server writes `src/routeTree.gen.ts`, which typecheck needs.

## Slice 2: swap, prices, shared balance, bridge quotes

Built on 30 Nov 2026. **No money was moved while building it.** Every figure below came from a live estimate on Arc testnet, seen in the browser. The two actions that move money (swap, deposit) are built and tested but have not been run for real yet.

| Screen | What it does | Seen live | Not seen live |
| --- | --- | --- | --- |
| **Home** | Adds a euro (EURC) line, a dollar value from the kit's prices, and "still arriving" money in the shared balance | Yes: 19.877648 USDC, 0.00 EURC, "worth about $19.89" | A non-zero EURC or pending amount |
| **Swap** | USDC to EURC or back. Shows what you pay, what you get, the least you can get, the rate, the 3% price allowance and the fees, then asks you to confirm | The quote: 0.10 USDC gives about 0.1085 EURC, at least 0.1053, network fee about 0.03 to 0.05 USDC | A real swap, the live steps during it, and the retry offer |
| **Shared balance** | One total, a row per chain, money still arriving shown apart. "Put money in" moves USDC from the Arc wallet, with the fee shown first. "Pay from it" shows a fee quote only | Totals (0.00 on 12 chains), the deposit fee quote (about 0.006 USDC), and the refusal to quote a payment from an empty balance | A real deposit, its live steps, and a payment fee quote (it needs money in the shared balance first) |
| **Bridge** | A quote in or out of Arc, with the chain picked from the kit's own list (24 testnet chains). It never moves money | Quotes both ways for 1 USDC with Ethereum Sepolia: in costs about 0.026 USDC plus a tiny ETH fee; out costs about 0.10 USDC | A real bridge (not built) |

**Update, later on 30 Nov 2026: one real swap was run**, with the founder's yes. 0.10 USDC became 0.108692 EURC through `kit.swap` ([proof](https://testnet.arcscan.app/tx/0xe803aa1439b78ce17ba7567b08b03f64d99c49dbad53d126b81ae7caaf47a140)). The wallet went from 19.877648 to 19.748406 USDC, so the fees were about 0.029 USDC. The hour ledger moved from 0.61 to 0.71, Home showed 0.108692 EURC (about $0.11) and the swap under "Swaps and shared-balance moves" as Done. The three steps showed as done at the end; a screenshot taken four seconds in showed "Swapping…" without the step list, so steps appearing during the swap is still not confirmed. The retry offer, a real deposit and a swap back from EURC remain unseen.

**One real deposit was run too**, with the founder's yes. 0.10 USDC moved from the Arc wallet into the shared balance ([proof](https://testnet.arcscan.app/tx/0xdceca386c873223d2226688724a4a35e7b121cd9045731eb4d0e7ad5ec4d1816)), fee about 0.005 USDC, hour ledger 0.71 to 0.81. The live steps were seen during it: "Checked" done, "Moving into your shared balance" working (driven by the kit's own events), then all done. It first showed as 0.10 "still arriving" on Arc Testnet, kept apart from "ready", and within about half a minute became 0.10 ready; Home then showed it in the shared balance. A payment fee quote for 0.02 USDC was then asked for and the kit answered that there is not enough money, most likely because its fees are larger than what 0.10 leaves. So a payment quote is still unseen.

Rules added in this slice, each with a test written first in `src/core`:

| Rule | Where |
| --- | --- |
| A swap counts against the same limits: worth 1 USDC each, 5 USDC per hour. EURC is counted at its dollar value, rounded up, so 1 EURC (about 1.09 USDC) is refused. No known price, no EURC swap | `swap.ts`, `rates.ts` |
| A swap holds back 0.20 USDC for fees (the kit quoted 0.03 to 0.07 for one swap), or twice the quoted fee if that is more | `swap.ts` |
| Price allowance is 3%. After a thin-liquidity failure where it is certain nothing went out, one retry is offered at 10%. You click it and confirm again, it counts against the limits again, and there is no second retry. The screen cannot choose the allowance | `swap.ts`, `activity.ts`, `server/actions.ts` |
| An unclear swap or deposit is "Checking" and is never retried | `swap.ts`, `outcome.ts` |
| Each swap and deposit has an id saved before it starts; the same id is refused twice; one money action runs at a time | `activity.ts` |
| A deposit follows the pay-out rules (limits, 0.05 fee reserve, known balance) | `shared.ts` |
| Pending shared-balance money is never counted as usable or added to the total | `shared.ts` |
| (Superseded on 1 Dec: bridging out can now be done for real, see "Later additions".) At first bridging out of Arc was a quote only: the engine's one bridge call had its destination fixed to Arc. (Paying from the shared balance and bridging in were quotes only at first; see the second part below) | `bridge.ts`, `engine/guard.test.ts` |
| Every engine money function is called only from `server/actions.ts`, right after the hour limit is reserved | `engine/guard.test.ts` |
| An unknown price, balance or fee shows "unknown", never 0 | `rates.ts`, `format.ts`, `bridge.ts` |

Things worth knowing:

- **Live steps.** The kit sends step events (`kit.on`) for shared-balance and bridge actions, and none for swap or send. So a deposit's middle step is driven by the kit's events, and a swap shows the app's own three steps. Neither has been watched during a real action yet.
- **Why bridging out is a quote.** The design says Arc's bridge needs more than about 1.4 USDC, above the 1 USDC limit. The kit did return a normal quote for 1 USDC, so that minimum is unconfirmed. It stays quote-only either way until you decide.
- **Paying from the shared balance is now built** (second part below) but has not been run. The wallet is held by Circle, and whether Circle will sign these payments for it is only known once one is tried.
- **Testnet prices are odd.** The pool gave more EURC per USDC than the real exchange rate would. That is the test pool, not a bug in the app.
- **The swap runs through a swap service** picked by Circle (LiFi at the time of the quote). Its terms apply.

Everything the design lists for slice 2 is now built; see "Later additions" near the end for what has and has not been run.

## Slice 2, second part: pay from the shared balance, bridge in, card top-up

Built later on 30 Nov 2026 after the founder said yes to all three. **No money moved while building this part.**

| Screen | What it does | Seen live | Not seen live |
| --- | --- | --- | --- |
| **Shared balance, "Pay from it"** | Pays USDC out of the shared balance, with the fee shown first and live steps. On Arc your own wallet collects it; on other chains Circle delivers it. Picking Arc and your own address brings money back to your wallet | The quote: 0.05 USDC to your own Arc wallet, fee about 0.004 USDC, with a "Pay now" button | A real payment. Whether Circle will sign it for this wallet is still unproven |
| **Bridge, "Into Arc"** | Bridges up to 1 USDC from another chain into your Arc wallet, with live steps. Out of Arc is still a quote only | The quote for 0.50 USDC from Ethereum Sepolia with a "Bridge it in now" button | A real bridge. Your wallet has no test USDC or ETH on any other chain yet, and Circle may first need the wallet switched on for that chain |
| **Top up** | Opens Circle's sandbox card widget. The money can only go to your own wallet. Whether it arrived is read from Arc, never taken from the widget | Circle's "Add funds" widget opening inside the page | A test card payment. You type the test card yourself; nobody else should |

**Update: one real payment from the shared balance was run**, with the founder's yes. 0.05 USDC went from the shared balance back to the Arc wallet ([proof](https://testnet.arcscan.app/tx/0x495e9fe77eb9245331b4ac8b0878f18f11765ed43f87426167309b7414544753)). Circle signed it for this wallet, so that question is settled. The live steps were seen moving: "Signing" working at 3 seconds, all five done by 8 seconds. The shared balance went from 0.10 to 0.0465 (the 0.05 plus a 0.0035 fee), the Arc wallet went up by 0.047 (the 0.05 less about 0.003 it paid to collect it), and the hour ledger moved from 0.81 to 0.86. So a payment on Arc costs about 0.0065 USDC in all, a little more than the 0.004 quoted. Paying on another chain, a real bridge and a card payment remain unseen.

**Update, 1 Dec 2026: a real bridge in was tried and stopped safely.** The wallet address held 0.2025 test ETH and 20 test USDC on Ethereum Sepolia. A 0.50 USDC bridge was confirmed in the app and Circle refused at the first step (the approval), because the wallet is only switched on for Arc at Circle. No money left Sepolia; the app recorded it as Failed and it counted 0.50 against the hour limit. It also showed a display fault, now fixed with a test: the step list marked "Approving" done and "Sending" failed, when it was the approval that failed. 

**Then it worked.** With the founder's yes, the wallet was switched on for Ethereum Sepolia at Circle (same address, a second wallet record). The same 0.50 USDC bridge then completed in about a minute ([proof on Arc](https://testnet.arcscan.app/tx/0xc8001ee853f94a2470c2944abac6355bcf5bdfa6effd8344e5e52986e5aca285)). The live steps moved one at a time: approving, sending, waiting for Circle, arriving. The Arc wallet went up by 0.476 USDC, so the fees were about 0.024 USDC, well under the 0.149 delivery fee quoted just before. The hour ledger read 1.00 (both attempts counted). Every money action in slice 2 has now been seen live except a card payment and a shared-balance payment on another chain.

Why the earlier payment quote failed: paying through Circle's delivery service costs more in fees than the 0.10 USDC held. Paying on Arc directly costs about 0.004.

Rules added, each with a test written first:

| Rule | Where |
| --- | --- |
| A payment from the shared balance counts against the limits, and the amount plus its fee must be there as confirmed money. The fee is quoted again on the server at confirm time, never taken from the screen. An unknown fee refuses | `shared.ts`, `server/actions.ts` |
| On Arc the recipient is checked against USDC's blocklist; no answer refuses | `shared.ts` |
| Bridging in counts against the limits: 1 USDC each, 5 USDC per hour | `bridge.ts` |
| A bridge is "done" only when the kit says every step succeeded, "failed" only when nothing left the other chain, otherwise "checking". It is never started again | `bridge.ts` |
| The engine has exactly one bridge call and its destination is fixed to Arc, so bridging out is impossible. It has exactly one shared-balance payment call | `engine/guard.test.ts` |
| One browser file may load Circle's kit, only to show the card widget. A test checks it holds no key, no signer and no money call | `engine/onramp.client.ts`, `engine/guard.test.ts` |

Things worth knowing:

- **Card top-up opens only on "localhost".** Circle's sandbox widget refuses to appear at `127.0.0.1`. Use http://localhost:3100/top-up; it is the same app. The page says so and gives the link.
- **The key.** The Circle key already in `.env` was accepted for the sandbox widget, so no new key was needed. If Circle ever refuses it, create a testnet key at https://console.circle.com/app-kits/onramp and add it as `CIRCLE_ONRAMP_API_KEY`.
- **The widget is limited to USDC on Arc**, and it showed "Fund: USDC on Arc". It offered "Bank transfer" as the way to pay. Circle's notes say sandbox bank-transfer test money lands on Ethereum only, so a sandbox bank transfer may never show up in the Arc wallet; that has not been tried.
- **A bridge that fails with nothing to look at is "Checking", not "Failed".** Only a failure at the approval step, or a refusal before anything was sent, counts as certain.
- **The wallet is a plain Circle-held wallet on Arc testnet only.** For bridging in, the same address must hold the test money on the other chain.

## Slice 3: earn and borrow

Built on 1 Dec 2026. **No money moved while building it.** Everything below was seen as a live quote on Arc testnet; no vault deposit and no loan has been made.

| Screen | What it does | Seen live | Not seen live |
| --- | --- | --- | --- |
| **Earn** | Lists Circle's vaults with their yearly rate and what you hold in each. Put USDC in or take it out, with the fees shown first and live steps | Three vaults (4.20%, 3.50%, 0.00%), 0.00 held, and a preview of 0.10 USDC into the 4.20% vault (fees about 0.016 USDC) | A real deposit, a real withdrawal, a non-zero holding |
| **Borrow** | Borrow USDC against test Bitcoin (cirBTC). Shows the Bitcoin Circle would lock, how safe the loan starts, the price at which it would be sold off, and the fees. Lists open loans with their health; repay part or pay it all and close | The market (0.03% a year, sold off past 86%), and a quote for 0.50 USDC: 0.00000959 cirBTC locked, health "Safe (1.24)", sold off if Bitcoin falls to about 60,625 USDC, fees about 0.10 USDC. It was then refused because the wallet holds no cirBTC | A real loan, repayment or close. These need test cirBTC, and I do not know a faucet for it |

**Update, 1 Dec 2026: one real vault deposit was run**, with the founder's yes. 0.10 USDC went into the 4.20% vault ([proof](https://testnet.arcscan.app/tx/0xcf980e71095e639bff16688e8be57f4143964418fdd112b3c358fac7f32676bc)). The live steps moved one at a time: approving, moving the money, finished. The Earn screen then showed 0.099999 USDC held (the vault rounds down by a hair), Home showed "Plus 0.099999 USDC in vaults, not counted above", and the hour ledger moved from 1.00 to 1.10. The wallet fell by 0.1425 USDC, so the fees were about 0.0425 USDC, more than the 0.025 quoted just before. 

**One real withdrawal was run too**, with the founder's yes. 0.05 USDC came out of the vault ([proof](https://testnet.arcscan.app/tx/0x81015e56f5f01c68748a8e56a1e64a542c9332c79baf419e707efe12548d297e)). The steps moved live, the vault holding fell to 0.049999, and the hour ledger stayed at 1.10 because money coming back is not counted. The wallet fell by 0.1266 USDC even though 0.05 came in, so the withdrawal cost about 0.177 USDC in fees, against a quote of 0.089. The reason was read from Arc: the withdrawal did the same amount of work as the deposit, but the network's price per unit of work was 411 at that moment, against 95 for the deposit and 25 a little later. So vault fees swing with how busy the network is, a quote can be well off, and a fee can be more than the amount moved. The check cards now say so.

**Later on 1 Dec, the remaining unproven items were worked through:**

| Item | Result |
| --- | --- |
| Paying from the shared balance on another chain | **Proven.** After putting 0.50 USDC into the shared balance, 0.05 USDC was paid to the wallet's own address on Base Sepolia, delivered by Circle ([proof](https://sepolia.basescan.org/tx/0xdd1cb0661db55717e525f85521a0e3b9e7a4c725ccb46bf84537dd712fed015b)). Quoted fees were about 0.055 USDC. All five live steps moved |
| Getting test Bitcoin | **Proven.** Swap now also offers USDC to cirBTC (buying only). 1 USDC bought 0.00000378 cirBTC ([proof](https://testnet.arcscan.app/tx/0x637ce5f33769f0298529dfd4136d9f5e325b5d7efb71b1cfb833b304a2b5239b)). The test pool's price is far from the lending market's, so it buys little |
| Opening a loan | **Cannot be done with this wallet.** A 0.15 USDC loan passed every rule, then Circle's kit refused at the approval step with `INPUT_UNSUPPORTED_ACTION` (code 1008). Nothing was sent. The wallet is held by Circle, and that wallet type cannot do the combined step a loan needs. The app now refuses up front and says why. (Corrected later: a key wallet was tried and refused too. Borrowing needs a smart-contract wallet at Circle; see the loans section near the end.) |
| Repay and close | Still unseen, because no loan can exist. The browser prompt was replaced by a check card that shows the fees first |
| A card payment | Still unseen. Only the founder may type payment details into Circle's widget |

Everything else on Borrow remains unseen for the reason above.

Rules added, each with a test written first:

| Rule | Where |
| --- | --- |
| A vault deposit counts against the limits (1 USDC each, 5 an hour) and holds back 0.50 USDC for fees, or twice the quoted fee if more. Circle's first fee estimate was 0.22 USDC | `earn.ts` |
| Taking money out of a vault does not count against the limits, but needs a known holding, an amount within it, and fee money | `earn.ts` |
| The vault and the lending market must be on Circle's current list, checked on the server at quote and at confirm | `earn.ts`, `borrow.ts`, `server/actions.ts` |
| "Nothing in this vault" is believed only when Circle says exactly that; any other failure shows as unknown | `earn.ts` |
| A loan is at most 1 USDC and may lock at most 0.00003 cirBTC (a 1 USDC loan needs about 0.00002). All open loans together may lock at most 0.00006. Both cirBTC figures are this app's own choice; at the quoted price 0.00003 is a little over 2 USDC of Bitcoin | `borrow.ts` |
| Circle picks how much Bitcoin to lock, so a loan is refused unless Circle itself calls it Safe and every number in the quote is present | `borrow.ts` |
| Borrowed money coming in is not counted against the hour limit. Repaying and closing are outgoing, so they are; closing is refused above 1 USDC | `borrow.ts` |
| A loan action is "done" only when Circle confirmed it; "submitted" is "Checking" | `borrow.ts` |
| Each loan action carries a fixed key made from its id, so the same confirmed action sent twice should count once at Circle. A fresh quote gets a fresh key, and Circle accepting the key is unproven | `server/actions.ts` |
| The engine may make only the earn and borrow calls listed by name; money coming back is the only kind that skips the hour limit, and each such function is named | `engine/guard.test.ts` |

Things worth knowing:

- **Fees come in different shapes.** Earn and borrow quotes give fees as whole numbers of the smallest unit; bridge quotes gave decimal text. The app reads each its own way and a fee it cannot read shows as unknown.
- **Fee estimates swing.** The same vault deposit was estimated at 0.22 USDC once and 0.016 the next time.
- **Home shows vault money on its own line**, "Plus X USDC in vaults, not counted above", and only when it is not zero. It reads "unknown" if a vault cannot be read.
- **Opening loans is not rate-limited by the hour ledger**, because borrowed money comes in. The two cirBTC limits are what bound it.
- **Loan alerts are not built.** The Borrow screen shows health when you open it; nothing watches a loan for you.
- **Repay and close use a check card** with the fees shown first, like the other screens. Neither has been run.

Not built in slice 3, though the design lists them: add collateral, borrow more, withdraw collateral, claim rewards (earn and borrow), depositing into a vault from another chain, and the kit's own resume of a half-done action.

## Later additions: the "More" screen, bridge out, loan warning

Built on 1 Dec 2026 after the founder asked for everything that had been listed as not built.

**Two earlier rules were reversed on the founder's instruction.** Bridging out of Arc was a quote only; it can now be done for real. Delegates and the recovery withdrawal were forbidden in the engine; they are now built. Each is fenced as described below.

| Feature | Where | Result |
| --- | --- | --- |
| Sell cirBTC for USDC | More | **Proven.** 0.0000018 cirBTC sold for about 0.62 USDC ([proof](https://testnet.arcscan.app/tx/0x00f992981c38fc8fe1b525ce361db257a27e031b488a92f71eeae34d4cf6e6a9)). Selling all 0.00000378 was correctly refused as worth more than 1 USDC |
| Bridge out of Arc | Bridge | **Proven.** 0.30 USDC went to the wallet's own address on Ethereum Sepolia ([proof](https://sepolia.etherscan.io/tx/0x2709b9b78741126f31f416dc72a863cba439d5065595545fbdcf32643832a551)). The step labels read as if bridging in during that run; fixed afterwards |
| Fill the shared balance from another chain (fast) | More | **Proven.** 0.30 USDC from Ethereum Sepolia ([proof](https://testnet.arcscan.app/tx/0x98bb799123c3efff33a95a9ebd3268c2f523e45fb704984c41e6aa534d2b78e9)). Circle's delivery fee was quoted at about 0.03 USDC |
| Put money in a vault from another chain | More | **Started, not confirmed.** 0.30 USDC from Ethereum Sepolia was accepted by Circle (reference 3aaaaefa-4865-4da0-890b-924bb381faac, "PENDING") and is recorded as "Checking". It had not shown up in the vault a few minutes later. There is no button yet to check its status |
| Collect vault rewards | More | Seen: "Nothing yet". No rewards exist to collect |
| Put money in someone else's shared balance | More | **Not run.** The check card worked for 0.05 USDC to the test customer; the send was stopped by the assistant's own safety check because it pays an address that is not the founder's |
| Delegates (let another address spend the shared balance) | More | Built; status read live as "none". **Not run for real**: it needs an address the founder names |
| Recovery withdrawal (start, then collect 7 days later) | More | Built. **Not run**: starting it locks the amount for 7 days |
| ArcRail fee on swaps | More shows on or off | Built and switched off. It turns on only when `ARCRAIL_FEE_ADDRESS` and `ARCRAIL_SWAP_FEE_BPS` (1 to 100) are both set in `.env`. Never run with a fee |
| Loan warning | Home | Built: a notice for any loan that is not "Safe" or whose health is unknown. Checked when Home loads; nothing is pushed. Never seen, because no loan exists |

Rules added, each with a test first (`src/core/more.ts`):

- **Selling cirBTC** counts the larger of its price value and the USDC quoted back, at most 1 USDC; refused when neither is known.
- **Bridging out** is at most 1 USDC, counts against the hour limit, and only goes to this wallet's own address on a chain where Circle has the wallet. The engine guard checks that every bridge has Arc at one end and this wallet at the other, with no recipient passed in.
- **Money from another chain** follows the same 1 and 5 USDC limits.
- **Depositing for another account** is a pay-out, with the pay-out checks.
- **A delegate** must be a real, different address. The screen warns that a delegate spends outside this app's limits.
- **A recovery withdrawal** can only ask for confirmed money that is there. It is not counted against the hour limit because the money comes back to the wallet.
- **No swap fee field is sent** unless both settings are present and valid.

Still not built: resuming a half-done bridge or vault move, and a status button for a vault deposit from another chain. The loan extras were built afterwards; see the loans section below.

Where test money now sits outside the Arc wallet: about 0.74 USDC in the shared balance, 0.05 in a vault, about 19.2 USDC and 0.2 ETH at the same address on Ethereum Sepolia, and 0.05 USDC at the same address on Base Sepolia. The Base Sepolia amount cannot be moved by the app, because Circle does not have the wallet switched on there.

## Loans: the loan wallet, the loan extras, and why no loan can be opened yet

Built on 1 Dec 2026 after the founder said yes to the app holding a test key for loans, and asked for the remaining loan features.

**What was learned, and a correction.** An earlier note here said borrowing "needs a wallet the app holds the key for". That was wrong. With the founder's yes the app created a loan wallet with its own key (`0x295D38B0c8b2cd02DD8A4F9E4b00dC5c6B72d7F0`; the key is in `.data/kit-app-loan-wallet.json`, never committed and never shown), put 1 USDC in it, bought 0.00000188 cirBTC with it, and tried a 0.06 USDC loan. Circle's kit refused that wallet too, with the same code. Its own words: borrowing "requires a wallet that can settle an atomic batch", and the fix is "a Circle Wallets ERC-6900 smart-contract account, or an EIP-5792 wallet". Both of this app's wallets are plain wallets. So a loan needs a **smart-contract wallet at Circle**, which means creating a new Circle wallet. That has not been done and needs the founder's yes.

| Feature | Result |
| --- | --- |
| Loan wallet: put USDC in from the main wallet | **Proven.** 1 USDC moved, capped and counted against the hour limit |
| Loan wallet: buy the Bitcoin to lock | **Proven.** 0.50 USDC bought 0.00000188 cirBTC. A 0.75 USDC attempt was first refused by the hour limit, as it should be |
| Loan wallet: send USDC back to the main wallet | Built, not run |
| Open a loan | Refused by Circle for both wallets, before anything was sent. The app now refuses up front and says why |
| Borrow more, lock more Bitcoin, take Bitcoin back | Built with rules and tests. Cannot be run: no loan can exist yet |
| Pick a half-done loan action up again | Built for loan actions only: by hand, once, and only when Circle's kit says the failure can be resumed. Never seen. Bridges and vault moves cannot be resumed yet |

Rules added, each with a test first:

- **Borrowing more** keeps the whole loan at 1 USDC or less, must stay "Safe", and stays within the cirBTC limits.
- **Locking more Bitcoin** is bound by both cirBTC limits and by what is in the wallet.
- **Taking Bitcoin back** must leave the loan "Safe". Any repayment Circle bundles in counts against the limits.
- **Resuming** is allowed once per action, only from "Checking", never for a swap or a pay-out, and reserves nothing new. Only one named engine function may ask the kit to retry.
- **A refusal the kit wrote about the input is now shown in Circle's own words**, which is how the real reason above was found. Other errors still show only a name and code.

The key wallet still holds about 0.48 USDC and 0.00000188 cirBTC. The cirBTC cannot be sold from that wallet yet; only its USDC can be sent back, from the Borrow screen.

**Then loans worked.** With the founder's yes, a smart-contract wallet was created at Circle in the same wallet set as the main wallet (`0x9d30f7d858b8dfafa56f485e85442a369f64a8a6`, type SCA; script `scripts/loan-sca.ts`). It is now the loan wallet, signed for through Circle like the main one, and every step below was run from the Borrow screen on 1 Dec 2026:

| Step | Result |
| --- | --- |
| Put 1 USDC in the loan wallet | Done. The first try was refused by the hour limit and went through a few minutes later |
| Buy the Bitcoin to lock | Done: 0.50 USDC bought 0.00000189 cirBTC. The fee was quoted at 0.19 USDC; a smart-contract wallet costs more to use |
| Open a loan | **Done.** 0.05 USDC borrowed against 0.00000097 cirBTC, health "Safe (1.25)". The live steps ran through approving and sending |
| Lock more Bitcoin | Done: 0.0000003 cirBTC added, health quoted to rise to 1.64 |
| Borrow more | Done: 0.01 USDC more, health quoted at 1.37 |
| Take Bitcoin back | Done: 0.0000001 cirBTC, no repayment needed, health quoted at 1.26 |
| Repay part | Done: 0.01 USDC, with the fee shown first on the new check card |
| Pay it all and close | Done: 0.053048 USDC repaid, "No open loans" afterwards, and the loan wallet's cirBTC back at 0.00000189 |

Still unseen on loans: the Home warning for a loan that is not "Safe" (the loan never left "Safe"), and picking a half-done loan action up again (nothing failed part-way).

## Slice 4: books, bills, reports (1 Dec)

Three screens: **Books** (invoices, bills, people), **Reports** (wallet check, profit, what you have, who owes) and the pay buttons on bills. The books are the desk's tested ledger, reused. They were opened on 1 Dec with exactly what the wallet held, so every report covers what happened since then.

What was seen for real on testnet:

| What | Result |
| --- | --- |
| Invoice INV-0001 for 0.05, pay link, test customer paid it | Turned to Paid on its own; sales 0.05 |
| Bill BILL-0001 for 0.04 paid from the Bills list | Done; bill turned to Paid |
| Bills BILL-0002 and BILL-0003 paid together (0.05) | Done (this first run sent them one after another) |
| Bills BILL-0004 and BILL-0005 paid together (0.03) | Done in ONE Arc transaction through Arc's batch contract |
| Wallet check after all of the above | "Yes, exactly": wallet on Arc and books agree to the last digit |
| "Record this check" | Saved and listed as Matched |
| Profit, What you have, trial balance | Shown; debits equal credits |

Faults were found by running it for real and fixed, each with a test: a batch's second network fee was not booked, and hidden approval steps (which the kit does not report) were not booked. Network fees are now read from Arc's public explorer for every transaction the wallet sent, so nothing is missed. A difference between wallet and books is always shown, never adjusted away. One thing to know: money that comes back from a pocket filled before the books were opened (for example the 0.40 from the spare key wallet) is booked as the owner's own money, since the books never saw it go in.

Also built in this slice:

- **Refunds.** A paid invoice has a Refund button. The money goes back to the wallet that paid, which is read from the payment and cannot be typed in. Never more than was paid. Checked on screen (0.02 of INV-0001 offered, 0.2 refused). **Not sent for real**: the payer is the test customer's wallet, and sending to a wallet the app does not own needs your yes.
- **Screening before a pay-out.** A wallet saved on a supplier or customer, or paid before, passes. A new wallet, or more than 0.5 USDC, shows "Take a second look" and the Send button stays off until the box is ticked. A blocklisted wallet is refused. Screenings done at the moment of sending are recorded in the books. It covers every place money can leave for someone else: Pay out, bills, batches (every payee must pass outright), refunds, payments from the shared balance, and deposits into someone else's shared balance. Seen on screen on Pay out; the same box is used on the other screens but was not triggered there.
- **A bill cannot be paid twice by accident.** A bill is put on hold the moment its payment starts. If the result is unclear, the bill shows a warning and no Pay button until you check the wallet and press "I checked: it was not paid". Tested; not seen live because no payment came back unclear.
- **Who owes** was showing a paid invoice as still owed (found by looking at the screen). Fixed with a test; it now shows nothing owed either way, which is correct.

## Slice 5: more on Arc (1 Dec)

- **Pay several bills in one transaction.** Uses Arc's own batch contract (Multicall3From). All bills are paid or none. This is the one place the app calls a contract directly rather than through the kit; the contract address is fixed, the call can only contain USDC transfers, and a trial run is done before anything is signed. A guard test enforces all three. Seen live (above).
- **More on Arc screen.** Lists six ready-made Arc contracts with a live check that each exists (all six found), and what the app does with each. It also holds your agent, its jobs and your own contracts (see the section further down).
- **Look up an AI agent.** Reads Arc's agent identity register: who owns an agent and where its description lives. Seen live for agents 1 and 2. Read only.
- **Network screen.** Shows the four Arc operators and whether they answer. New: the owner can add their own node's https address to the settings file as `KIT_ARC_NODE` and the app reads from it first.
- **Pick up a half-done action.** Bridges and vault moves that stop part-way now appear on More under "Stopped part-way" with a Pick up button (once per action), the same as loans. Not seen live, because nothing has stopped part-way.

Smaller things closed on 1 Dec, each seen live: a delegate added then removed (status went none, ready, none); a recovery withdrawal of 0.01 started (it can be collected from 8 Dec); 0.01 put into the app's second wallet's shared balance; the spare key wallet's 0.40 USDC sent back to the main wallet.

## After your "yes to everything still open" (1 Dec, later)

**Your AI agent and its jobs** (More on Arc screen). All seen live:

| What | Result |
| --- | --- |
| Register the agent | Done: agent number 898340 on Arc's identity register, owned by your wallet |
| Create a job ("Chase three unpaid invoices") | Done: job 193174 on Arc's jobs contract |
| The agent names its price (0.05) | Done |
| Try to accept before the work is handed in | Refused: "This job is not waiting for that step" |
| You lock the pay (0.05, counted against your limits) | Done: job shows Pay locked |
| The agent hands in its work | Done |
| You accept and pay | Done: job shows Accepted and paid |

In this test build the app's second wallet plays the agent, so every step could be run. A real agent would use its own wallet for its two steps. The pay is booked as locked when funded and as a cost when you accept.

**Your own contracts** (More on Arc screen). Four ready-made contracts, written in `contracts/ArcRail.sol`. Each was put on Arc and run for real:

| Contract | What was seen live |
| --- | --- |
| Split pay-out (60/40) | Put on Arc; 0.02 sent in with Pay out; shared out; holds 0 afterwards |
| Escrow for an order | Put on Arc; 0.02 sent in; released to the seller; holds 0 afterwards |
| Subscription (0.01 a minute) | Put on Arc; subscriber allowed 0.02; one payment collected; a second collect inside the same minute was refused |
| Yes/no market | Put on Arc; 0.02 put on yes; answering before it closed was refused; after closing, answered yes; winnings of 0.02 collected |

Things to know about these contracts:

- They are simple, cannot be changed once on Arc, and have **not been independently checked**. Testnet only. There are no automated tests of the Solidity itself (no local test chain is installed); they were proven by the live runs above.
- The market is ArcRail's own small pooled market, not Arc's sample market.
- The app can only put these four on Arc, and only take the named steps on contracts it made itself. Guard tests enforce this.
- The Solidity compiler (`solc`) was installed inside `kit-app` only, as a build tool. Arc Foundry was not installed: it was not needed.

**A books fault found and fixed:** money the app moved between its own wallets was counted a second time once it was seen arriving. Fixed with a test; the wallet check is back to "Yes, exactly".

**A real refund was not sent.** The app's own safety check stopped me sending to the test customer's wallet. The Refund button on INV-0001 is ready for you to press yourself.

## FX screen (1 Dec, last)

A new **FX** tab changes US dollars (USDC) to euros (EURC) and back. You ask for a quote and see the rate, what you get, the least you can get, the fees and a 30-second countdown. When the countdown ends the Convert button is replaced by "Get a new quote", and the server refuses the old quote too: it can never be used late, and never twice.

- Every quote is labelled **"Priced by App Kit swap"**. It is the same swap as the Swap screen underneath, so the same limits, hour ledger and "checking" rule apply.
- **Circle StableFX is not switched on and is not imitated.** It is a separate Circle product for vetted institutions. The screen says so, and the code behind it only answers "Needs a Circle StableFX key (Circle Hub sandbox)". It makes no call to Circle for it and reads no key.
- **ArcRail FX fee: none on the test network.** It uses the kit's own swap fee, which stays off until the owner sets a fee wallet and a rate. A test covers this.

Seen live: a real quote for 0.10 USDC (1 USDC = 1.077370 EURC, about 0.107737 EURC, at the least 0.104505) with the countdown; the quote running out on screen; and the server refusing a late confirm, a repeated confirm and an unknown quote. A quote the other way (0.05 EURC) also came back. Testnet prices are not real-world prices.

**Seen live on 3 Dec, with your yes: a real conversion.** 0.10 USDC to euros at 1 USDC = 1.061000 EURC; received 0.106098 EURC (at the least was 0.102917), tx `0xa7427b9d8bd74d83632543958238bf9194816ada16242fe16bd763c8d211bfc2`. It was run through the same two server steps the screen uses (quote, then confirm), not by clicking, because the browser pane was held by the faucet pop-ups. The wallet check is back to "Yes, exactly" afterwards.

Running it showed one books fault, now fixed with tests: when the explorer did not answer, the app read fees one by one and also booked three fees that the app's second wallet had paid (0.0124 USDC). Fees are now booked only for transactions the main wallet sent, and those three were taken back. Separately, 0.01 USDC the cloud wallet sent here on 3 Dec had simply not been read yet; it is now booked as money in to be explained.

Earlier note: The swap underneath was run for real earlier, from the Swap screen. Also note the network fee estimate on that quote was high (0.76 USDC) because the network was busy at that moment.

## The cloud copy (3 Dec)

The cloud copy at `arcrail-kit-test.onrender.com` signs from kit-app's own wallet `0xf41ded4bc7612277deae2784f7ea516786efc0b4`, never the desk's. With your yes on 3 Dec:

| What | Result in the cloud |
| --- | --- |
| Loan wallet created at Circle | Done: `0x211097a5ef80ed378c119759a6754ba3c2c3a3e5`, a smart-contract wallet in the cloud wallet's own wallet set |
| Cloud wallet switched on for Base Sepolia | Done: same address on Base Sepolia |
| Bridge 0.2 USDC out of Arc to Base Sepolia | Done: `0x27ce291d5d5d6b65dc275f5abf4f1f32abc4776c68005645834ef54f02cde993` (see it on sepolia.basescan.org) |
| Bridge 0.1 USDC back into Arc | Done: `0x19cb0cf24ebe7e98317353e7411837e1e2999255e3c46c74b62c355229492367` (see it on testnet.arcscan.app) |
| A customer payment detected and matched | Done: request `tpgub288ll` for 0.01 turned to Paid after the test customer paid it, tx `0xf4c488d09db1a9e7d26dde0bb7421c1aeef1e8c1e4170b627e078e844b78a7c8` |
| Loan wallet funded with 1 USDC | Done: tx `0xe2160c55f769a82595598d03de93a206db7fef27343e9794c130aacca51ed5bf` |
| Loan wallet bought cirBTC with 0.6 USDC | Done: got 0.00000221 cirBTC, tx `0x93c328145c196cc47cba2c0e4904841b8bbc3d011a7eb8cc3100497fcfe4db9b` |
| A real loan of 0.1 USDC | Done: 0.00000193 cirBTC locked, health Safe, tx `0x7ac08364a409eeeda0970538935e635665199f2e9aff826254ec60c5f16358c1` |
| Loan repaid in full and closed | Done: "No open loans", all 0.00000221 cirBTC back in the loan wallet, tx `0x3ff5f7a079d5b62ddf46cff5e576b9e1d821a641e93cc094824b605a7cf66fe0` |

Getting the bridge back to work needed a little test ETH on Base Sepolia for that chain's fee. Faucet ETH sent straight to the wallet was on the network but Circle did not list it, and would not sign. Once a plain wallet-to-wallet payment of test ETH arrived (from the test customer), Circle listed all of it and the bridge went through. Use a plain payment, not a faucet, to give a Circle wallet gas on another chain.

The cloud copy forgets its saved files each time it sleeps, so it now finds its loan wallet again by asking Circle (read only). No setting is needed; `KIT_LOAN_SCA` can still name the wallet if you prefer.

## Circle StableFX prices (3 Dec)

With your StableFX sandbox key, the FX screen has a second choice, **Circle StableFX (price only)**. It asks Circle's StableFX test service for a price and shows it labelled "Priced by Circle StableFX (sandbox)". Nothing is committed or signed: it is a price-only quote.

Seen live: 5 USDC would get 4.511413 EURC (no StableFX fee), 3 EURC would get 3.347399 USDC, and 1 USDC was refused by the app before asking Circle, because StableFX prices only from 2.00. App Kit swap at the same moment gave 1 USDC = 1.0605 EURC; testnet prices are not real-world prices.

**StableFX trading is not switched on.** Its sandbox minimum is 2 USDC (Circle's documents say trades under 10 USDC fail), and this app's limit is 1 USDC per payment. Trading would also need new signing steps (approving Circle's Permit2 contract and signing the trade and funding messages through the wallet at Circle), which are not built.

The key lives in the git-ignored file `.env.stablefx` (or the setting CIRCLE_STABLEFX_API_KEY). Only a test key is accepted, only the engine file reads it, and it is only ever sent to Circle's sandbox for prices; a guard test checks all three. Not yet seen on screen: the browser pane was held by the faucet pop-ups, so this was checked through the app's own server steps.

## Still open, and why

| What | Why it is open |
| --- | --- |
| Sell to AI agents | Needs a public web address; the app runs on this computer only |
| Private payments | Arc has not shipped them |
| Prices from oracles | Arc's own page lists providers (Chainlink, Pyth, Stork and others) but gives no feed addresses; the providers' own pages were not checked. Every price shown comes from Circle's rates |
| A real refund | The app's safety check stops me sending to a wallet the app does not own. Press Refund on INV-0001 yourself |
| Card top-up payment | Only you can type card details, at `http://localhost:3100/top-up` |
| Collect the recovery withdrawal | Arc makes it wait 7 days: from 8 Dec |
| Books saved to the Neon database | Needs you to connect Neon; books are saved in a file on this computer for now |
| Swap fee switched on | Needs a fee wallet address from you |

See `docs/superpowers/specs/2026-11-30-arcrail-kit-design.md` for the full design.
