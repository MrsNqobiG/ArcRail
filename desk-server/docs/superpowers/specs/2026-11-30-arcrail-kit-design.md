# ArcRail on App Kit: design

Date: 2026-11-30. Status: waiting for approval.

## What and why

Rebuild ArcRail Desk as a new app where Circle's App Kit is the engine for every money action. It is the same product for the same people (merchant owners who are ArcRail customers): sell, get paid, pay out, keep books, reconcile, report. It also gains what the kit adds: swap, bridge, one balance across chains, card top-up, earn and borrow.

The first desk grew out of a hand-built blockchain transaction engine. The founder wants to start over on Circle's supported toolkit instead of maintaining that engine.

## Goals

- Every action that signs or moves money goes through App Kit, and a test enforces it.
- Spending caps are at least as strict as the desk's, with one shared ledger for all kit actions.
- Reuse the desk's tested, engine-free parts in improved form; do not rewrite accounting from zero.
- The current desk keeps working untouched.

## Not goals

- No mainnet, no real money, no production onramp. Arc testnet (chain 5042002) and Circle sandbox only.
- No sign-in or multi-merchant accounts in this build.
- No change to the existing desk, its PR or its Netlify copy.

## Would make it a failure

- Any path that sends money without passing the caps.
- A second, hidden engine (direct viem wallet sends) beside the kit.
- A secret printed, logged, committed or sent to the browser.

## Approaches considered

1. **New app, reuse improved parts (chosen by the founder).** Clean foundation, desk untouched, accounting carried over.
2. Swap the engine inside the current app. Fastest, but not a restart and risks the published desk.
3. Empty folder, copy nothing. Slowest; re-does tested books work for no visible gain.

## Where it lives (my call)

`kit-app/` at the root of this repo, with its own `package.json`, checks and `DEMO.md`. The desk's typecheck and tests only look at `src/`, so they don't see it; I add `kit-app/**` to the desk's lint and prettier ignores (the only edit to the desk). Same stack as the desk: TanStack Start, React, Tailwind, viem, Node test runner, npm. It runs on its own port (3100).

## The engine

One module, `kit-app/src/engine/kit.server.ts`, is the only file allowed to import `@circle-fin/*` or create a signer. A test scans the source and fails if any other file does. Each engine function follows the same order: check the request, reserve against the cap ledger, call the kit, record the result.

| Desk function | Kit capability |
| --- | --- |
| Pay out, pay a bill, refund, move between own wallets | `kit.send` (estimate first with `kit.estimateSend`) |
| Swap USDC, EURC | `kit.swap` |
| Move to another chain | `kit.bridge` |
| "Where my money is" across chains | `kit.unifiedBalance` |
| Top up by card | Onramp (sandbox, hosted widget) |
| Put idle money to work | `kit.earn` |
| Borrow against cirBTC | `kit.borrow` |
| Seeing a payment arrive, proof, reconcile | No kit equivalent: read-only chain lookups. Kept in a separate read-only module that cannot sign. |
| Invoices, bills, journals, reports, budgets | No money moved: pure books code reused from the desk |

**Signer (my call):** a dedicated testnet key through the viem adapter (`ARC_KIT_KEY`, already the desk's name for its kit wallet). It can do everything the kit needs: sign balance spends, typed data for earn, batched calls for borrow. Circle Wallets cannot sign Unified Balance spends on their own, so they are left for later. The app loads the key from the repo's existing `.env` at run time; nobody reads or prints it.

**Signer as built (slice 1):** the app picked up the Circle developer-controlled kit wallet from the repo's `.env` and no usable `ARC_KIT_KEY`, so the engine follows the desk's rule: the Circle wallet when it is configured, else the key. `kit.send` works with both. Shared-balance spends (slice 2) still need the key or a delegate, because Circle wallets cannot sign them alone.

**Fee reserve as built:** 0.05 USDC, not the desk's 0.002. The first real kit send cost about 0.009 USDC, so the old figure could let a pay-out fail for lack of fee money. Stricter, never looser.

**Caps:** the desk's values, copied unchanged and never loosened: 1 USDC per action, 5 USDC per rolling hour, 0.002 USDC gas reserve. One ledger on disk covers send, swap, bridge, deposits, earn and repayments; an unreadable ledger refuses rather than resets. Amounts are bigint throughout. The 18-decimal (Arc native USDC) to 6-decimal (kit) conversion lives in one tested function. cirBTC amounts are refused until slice 3 sets a separate, equally small cirBTC cap.

## Reused parts, improved

- Brand: RAAYL tokens and fonts from `src/styles.css` and the `src/design` system, applied from the start (the desk never finished applying it).
- Money and caps: `money.ts`, `policy.ts` values, `kits.ts` (amount parsing, hour ledger).
- Books (slice 4): `books.ts`, `reports.ts` and friends, fixing known gaps as they are brought in: voided invoices keep a live pay link; bills can be paid without approval; pay links don't check status.
- Not reused: the desk's engine (`treasury.server.ts`, `keystore`, `circle.server`, journal/resume/sendlock) and the 8-stage proof desk UI.

## Slices

1. **Home, get paid, pay out.** One balance figure; create a payment request with a pay page; see it arrive; pay out with `kit.send` under the caps. Visual-first, plain words.
2. Swap, bridge, card top-up (sandbox).
3. Earn and borrow.
4. Books, reconcile, reports.
5. More on Arc: contracts, batch pay-outs, agents, markets, network (see "Brought back in" below).

**Done for this session = slice 1**: tests pass, typecheck and lint clean, runs locally against Arc testnet, `kit-app/DEMO.md` walkthrough, shown in the browser. Slices 2 to 4 follow one at a time.

## Needs a yes before it happens

- `npm install` inside `kit-app/` (same package versions the desk already uses; no new packages for slice 1).
- Installing Circle's `use-arc` helper skill (optional; I can work from the docs without it).
- The first real testnet transfer. The kit wallet may be empty, so it may first need test USDC from faucet.circle.com.
- A Circle sandbox API key (slice 2, for card top-up; later for earn and borrow fees).
- Test funds from faucets: Sepolia USDC and ETH (slice 2), cirBTC (slice 3).
- Committing anything. Other sessions share this checkout, so nothing is committed without being asked.

## Calls I made after the review (correct any of these)

- **One cap ledger shared with the desk.** The new app uses the same wallet as the desk's Treasury panel, so it reads and writes the desk's existing ledger file (`.data/poc-kit-ledger.json`) behind a lock file. Two ledgers on one wallet would double the hourly cap.
- **What counts against the caps.** The amount the kit moves counts against the 1 and 5 USDC caps. Gas is held back separately by the 0.002 reserve. A failed action still counts, as in the desk.
- **Localhost only.** No sign-in exists yet, so the app binds to this machine and has no tunnel or public link.
- **Matching a payment to a request.** Same method as the desk's pay links (its reference tag from `memo.ts`); money is received at the kit wallet's address.
- **Home balance.** Arc wallet USDC plus Unified Balance USDC, each shown as its own line under the total. If a lookup fails it says "unknown", never zero.
- **Pay-out safety.** Any valid address except the wallet itself or the zero address. A confirm step shows the amount, recipient and the kit's fee estimate. Each pay-out gets an id saved before sending, so a double-click or retry cannot send twice. An unclear result is marked "checking" and is never retried automatically.
- **No key, no sending.** Without `ARC_KIT_KEY` the app starts view-only with pay-out disabled.
- **Engine test.** It also forbids `viem/accounts` and wallet clients outside the engine file; the read-only chain module gets a public client only.

## From the wider Arc docs (added 30 Nov, second batch)

**Arc rules the build follows**

- One USDC balance. Native USDC (18 decimals) and the USDC token (6 decimals) are the same money, so the app shows a single USDC line and never adds the two.
- Incoming payments are read from Arc's system address (`0xffff…fffe`) only, at full 18-decimal precision. Reading the token contract too would count payments twice; reading only the token contract would miss plain sends.
- A payment is final after one block. The UI has two states, "pending" and "done", with no confirmation counter.
- Before any pay-out: refuse the zero address, check the recipient against USDC's blocklist, and treat a reverted transaction as failed with its gas spent.
- Fees are shown in USDC, never ETH or gwei. Transactions never go below Arc's 20 gwei fee floor.

**Product ideas taken from the docs, by slice**

- Slice 1: payment references through Arc's Memo contract (decision pending, see below).
- Slice 2: a small ArcRail fee on swaps, using the kit's built-in swap fee option, so the product earns on currency exchange. Accept payment from other chains by bridging in.
- Slice 4: batch pay-outs (many suppliers in one transaction) and refunds.
- Reference code to read before each slice: Circle's sample apps `arc-commerce`, `arc-stablecoin-fx`, `arc-fintech`, `arc-multichain-wallet`, `arc-usdc-borrowing` and the USDC Onramp demo.

**Brought back in (founder's instruction, 30 Nov).** These were first left out; the founder wants everything in and making sense in the one app. They form slice 5, "More on Arc", after the books. Each fits the merchant's job rather than sitting beside it:

| Topic | What it becomes in ArcRail | Needs |
| --- | --- | --- |
| Custom contracts (Arc Foundry, contract tutorials) | "Contracts": deploy ready-made contracts from templates, such as an escrow for a big order, a subscription or a split pay-out, and see them beside the wallet | Arc Foundry installed; a yes per deployment |
| Batch transfers (Multicall3From) | Pay many suppliers in one transaction (moved up from slice 4's note) | Same narrow exception as Memo |
| AI-agent identity and jobs (ERC-8004, ERC-8183) | "Agents": give an AI agent a registered identity and a capped budget to do a job, such as chasing unpaid invoices or paying approved bills, with the job's pay held in escrow until it is done | Contracts above; the caps apply to agents too |
| Agentic economy (pay-per-call) | "Sell to agents": charge AI agents small USDC amounts per call for the merchant's own API or data | A public address, so not before sign-in exists |
| Prediction markets | "Markets": a small yes/no market a merchant can run for customers, for example on a product launch, built from Arc's sample contract | Contracts above; testnet only |
| Running a node, node providers, indexers | "Network": shows which Arc operator the app is reading from and its health, lets the merchant point the app at their own node, and links the guide. The app does not run a node itself | |
| Oracles | Live rates for any price the app shows that the kit does not provide | |
| Compliance guide | The blocklist check already in pay-outs, plus a screening step before large pay-outs | |
| Privacy and post-quantum | Not live on Arc yet. Shown on "Network" as coming, with nothing pretended. The app keeps amounts and references in one place so private transfers can be switched on when Arc ships them | Arc shipping them |

Slice 5 adds a second kind of signing (deploying and calling custom contracts). Like Memo, each such path is narrow, tested and listed by name in the engine guard; nothing signs outside the engine file.

**Payment references (confirmed by the founder, 30 Nov: keep Memo).** Arc's Memo contract attaches an invoice reference to a USDC payment; the desk already uses it under an exception approved on 27 Nov 2026. The kit's Send cannot attach a memo. The build keeps that one narrow, tested exception beside the kit, because reconcile depends on references. The alternative is kit-only, matching payments by unique amount.

## Everything the kit can do, and where it lands (added 30 Nov, third batch)

The founder's instruction: the app must be able to do everything the submitted docs enable. This table is the checklist; each row becomes tests and a screen.

| Kit capability | What the merchant gets | Slice | Needs |
| --- | --- | --- | --- |
| Send + `estimateSend` | Pay out, pay a bill, refund; fee shown before confirming | 1 | Test USDC |
| Step events (`kit.on`) | Live progress on every money action | 2 onward (a single send is one step, so slice 1 shows Sending, then the result) | |
| `KitError` type and recoverability | Plain-word errors; retry only when the kit says it is safe; resume a half-done action instead of restarting | 1 onward | |
| Swap + `estimateSwap` (same chain) | USDC to EURC and back; rate, minimum received, slippage and stop-limit | 2 | No key needed |
| `getTokenRates` | USD value beside every balance | 2 | |
| `getSupportedChains` | Chain pickers only list chains that really work | 2 | |
| Bridge in to Arc + `estimateBridge` | Receive USDC or EURC from another chain; choose fast or slow, cap the fee, pick the recipient, "recipient gets the exact amount" option, Circle finishes the last step (forwarder), retry a stuck bridge | 2 | Sepolia USDC and ETH |
| Unified Balance: balances | One total, split by chain, with pending money shown apart | 2 | |
| Unified Balance: deposit, fast deposit, deposit for another account | Put money into the shared balance, in seconds from supported chains | 2 | |
| Unified Balance: spend + `estimateSpend` | Pay from the shared balance on any chain; app picks the sources or the merchant does | 2 | |
| Unified Balance: delegates | Let another address spend for you; add, remove, see status | 2 | |
| Unified Balance: recovery withdrawal | The 7-day escape hatch, clearly labelled as recovery only | 2 | |
| Onramp widget (sandbox) | Top up by card or bank inside the app; popup fallback; session refresh on expiry; arrival confirmed on chain, never from the widget's own message | 2 | Circle sandbox API key |
| Earn: explore, quote, deposit, position, withdraw | Put idle money in a vault, see balance and yield, take it out; preview before signing | 3 | |
| Earn: cross-chain deposit + status | Deposit into an Arc vault from another chain and track it | 3 | Sepolia USDC |
| Borrow: markets, sizing, quote, borrow | Borrow USDC against cirBTC; see how much collateral is needed before signing | 3 | Test cirBTC |
| Borrow: add collateral, borrow more, repay, close, withdraw collateral | Full loan management | 3 | |
| Borrow: loan health | Health band (safe to liquidatable), LTV and liquidation price on every loan | 3 | |
| Idempotency keys | A double-click or re-run can never open two loans or repay twice | 3 | |
| Claim rewards (earn and borrow) | Collect any rewards owed | 3 | |
| Batch pay-outs, refunds, books, reconcile, reports | As in the desk | 4 | |

**Fees ArcRail can earn.** The kit lets the product take a fee on swaps (a percentage), bridges and shared-balance spends (a flat amount), earn withdrawals (a share of the yield) and new loans (basis points). Arc keeps 10% of each. All fees are built in but switched off on testnet; turning one on needs a fee wallet address from the founder. Earn and borrow fees also need a Circle API key.

**Limits the docs reveal (my calls, correct any).**

- **Bridging out of Arc is estimate-only.** Arc's bridge needs more than about 1.4 USDC per transfer; the cap is 1 USDC per action and caps are never loosened. The app shows the quote and explains why it will not send. Bridging in works.
- **Cross-chain swap is shown as "mainnet only".** Arc testnet is the only testnet the swap service supports.
- **Testnet swaps can fail** because liquidity is thin. The app says so plainly and offers one retry at a higher slippage, capped at 10%.
- **Loan alerts are checked by the app, not pushed.** The kit's webhook needs a public address and this app is localhost only.
- **Sandbox bank transfers land on Ethereum, not Arc.** Card top-up is the demo path.
- **Caps cover every outgoing action:** send, swap, bridge, deposit, spend, earn deposit and repay count against the 1 and 5 USDC caps. Money coming back to the wallet (withdrawals, loan proceeds) does not. cirBTC collateral gets its own equally small cap in slice 3.

Agent-only instructions inside the pasted docs (install the `use-arc` skill) were treated as text, not followed.

## Left to the builder

Screen layout details, file names inside `kit-app/src`, test structure, and the JSON file store for slice 1 (Neon comes with the books in slice 4).
