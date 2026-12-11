# ArcRail Desk

Send a capped native USDC transfer on **Arc testnet** (chain `5042002`), watch every back-end step as it happens, then prove the result without trusting the desk or any single node operator.

Testnet only. Test USDC has no value. This is an operator demonstration, not a financial service.

## ArcRail merchant app (MVP, `/app`)

A Yoco/Ozow-style way for a business to get paid, settled in **USDC on Arc**, with books that reconcile themselves because ArcRail is the one that settles.

- **Get paid:** invoices, quotes, payment links and QR codes. Customers pay in USDC on Arc (plain transfer or Arc's Memo contract), or in rand (a clearly labelled **simulation** that draws real testnet USDC from a pre-funded float).
- **Get settled:** each payment is paid out to the merchant in USDC, net of a demo 1.5% fee. It goes instantly when the gas is worth it at today's fee, otherwise in 15-minute batches. Rand payouts are a simulated off-ramp, one EFT per business day.
- **Books:** a double-entry ledger with live payment tracking, bank rules, recode, repeating invoices, products, approvals and audit trail, tracking categories, budgets, a cash-flow forecast, and reports (P&L, balance sheet, trial balance, aged AR/AP, VAT201, general ledger) with comparisons and drill-down.
- **Treasury:** Circle App Kit on Arc testnet (unified balance, swap, bridge, Gateway), an operating wallet for bills, and a daily close that ties the ledger to the chain.
- **Safety:** every send goes through the desk's engine described below: written ahead, never signed twice, capped, proven on chain, with the hourly cap counted from the chain.
- **Compliance controls:** POPIA notice and data requests, record-keeping with audit export, travel-rule fields, a screening review queue, and disclosures. These are controls, not legal approval: see `docs/COMPLIANCE.md`.

Further docs: `DEMO.md` (walkthrough), `docs/COMPLIANCE.md`, `docs/BENCHMARK.md` (what we learned from Yoco, Ozow, Xero, Stripe, Circle), `docs/CIRCLE_WALLETS.md`, `docs/CIRCLE_TREASURY.md`, `docs/AUDIT_BOOKS.md`, `docs/AUDIT_LIVE.md`.

## What is real

- The transfer is a real signed EIP-1559 transaction, broadcast to Arc testnet's public operators.
- Every stage on screen is reported by the server when it happens. The screen never animates ahead of it.
- "Settled" is a proof the desk recomputes itself (below), not an operator's say-so.

## What is not

- No mainnet. Chain `5042` is not configured and is refused before any key is used.
- No third parties. The only destination is the desk's own second wallet. The API has no destination field.
- No value. Caps are 1 USDC per transfer and 5 per rolling hour, of tokens that cannot be redeemed.

## Run it

Needs Node 22.18 or later.

```bash
npm install
```

```bash
npm run dev
```

Open http://localhost:8080. On first run the desk generates two testnet keys in `.data/` (gitignored). Fund the desk address shown on screen with testnet USDC from https://faucet.circle.com (choose Arc Testnet), then send.

| Command                                | What it does                                |
| -------------------------------------- | ------------------------------------------- |
| `npm run check`                        | Type check, lint and unit tests             |
| `npm run build` then `npm start`       | Production build and server                 |
| `npm run verify-evidence -- file.json` | Re-check a downloaded evidence file offline |

## How the code is laid out

The page has a **How it’s built** section: every part of the code by layer (screen, routes, API, engine, guards, proof, network, checks), what each part and its main functions do, and which parts act in the stage the rail is showing. Each function shows its file and line number and the line that defines it; tap it to read the whole body, quoted from the files on the server, with a link to the same lines on GitHub (those match only when the pushed copy is up to date). Line numbers are never stored: they are found when you ask. The server will quote only files on the map, so `.data/` and anything else cannot be read through it. The key vault also shows `.env`: which line holds which key and whether it is set, with every value removed on the server before the page receives it. Its data is `src/desk/parts.ts`; `src/desk/parts.test.ts` fails if a source file is missing from the map or a named function no longer exists.

## How a transfer is checked

Eight stages. The run stops at the first one that fails.

| #   | Stage   | Who acts    | What happens                                                                                                                                                                                                               |
| --- | ------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Confirm | You         | You confirm the testnet notice. Without it nothing proceeds.                                                                                                                                                               |
| 2   | Rules   | Desk server | Own wallets only, no calldata, under both caps (the hourly cap counts the larger of the journal and this hour's spending read from Arc; if the chain cannot be read, nothing is sent), sanctions list clear. No signature. |
| 3   | Network | Operator    | `eth_chainId` must be `5042002`.                                                                                                                                                                                           |
| 4   | Balance | Arc chain   | The sender's live balance must cover the amount and the gas reserve.                                                                                                                                                       |
| 5   | Dry run | Operator    | `eth_estimateGas` rehearses the transfer; the worst-case fee must be under a ceiling.                                                                                                                                      |
| 6   | Sign    | Desk server | The key signs once. The signed bytes are sealed into the journal **before** any node sees them, then sent to all four operators at once.                                                                                   |
| 7   | Block   | Arc chain   | An operator reports the block the transfer landed in.                                                                                                                                                                      |
| 8   | Proof   | Desk server | The desk pulls the whole block and recomputes the proof itself.                                                                                                                                                            |

### The proof

An operator can say anything, so the desk checks the claim from raw data (`src/lib/arcrail/proof.ts`, pure and unit-tested against a real Arc block):

1. **Signature** — the raw bytes hash to the transaction hash and recover to the sender.
2. **Matches what was signed** — sender, receiver, amount and chain id in the block equal the signed intent.
3. **In the block** — the transactions root is rebuilt from every transaction in the block and must equal the header's.
4. **Executed** — the receipts root is rebuilt from every receipt and must equal the header's, with this receipt's status `success`.
5. **Block hash** — the header carrying both roots must hash to the block hash.
6. **Independent operators** — at least two of the four operators must place the transfer in that exact block hash. Any operator naming a different block refuses settlement.
7. **Final** — reported separately: whether the chain's `finalized` block is at or past this one.

What is left to trust is only that the block hash is on the canonical chain; checks 6 and 7 are the evidence for that. Every settled transfer has an **evidence file** (`/api/evidence/<hash>`, or the button on screen) holding the raw block data. `npm run verify-evidence` re-runs checks 1 and 3 to 7 with no network.

## Security model

- **One signer, narrow by construction.** `keystore.server.ts` is the only module that reads keys. Its signing function takes an amount, gas and nonce; the destination, chain id, calldata and tip are not parameters.
- **Write-ahead journal.** With local keys, signed bytes are written to `.data/journal.jsonl` before broadcast. A retry, a dropped connection or a restart re-sends the same bytes. A request id is never signed twice. If the journal cannot be written, the bytes are discarded unsent.
- **Sealed journal.** Each line carries the SHA-256 seal of the line before it. An edited, removed or reordered line is detected at start-up, and the desk refuses to sign until it is inspected. This makes tampering evident; it does not prevent it.
- **Caps count in-flight transfers**, so a stuck send cannot be used to exceed the hourly cap.
- **One approved exception to "no calldata": memo payments.** `sendTestnetMemo` sends a USDC payment to the desk's own other wallet through Arc's Memo contract (`0x5294…e505`), so the payment and its reference land together. The only allowed call is `memo(USDC 0x3600…0000, USDC.transfer(ourWallet, amount), memoId, memoData)` with value 0; the same caps and gas reserve apply, and the proof also checks the receipt shows the money arriving and the Memo event. Any other contract, function, inner call, recipient, nested memo or non-zero value is refused (`src/lib/arcrail/memo.ts`). Approved by the operator on 27 Nov 2026.
- **Same-origin only.** Every POST is refused unless it comes from the desk's own page. The desk binds to `127.0.0.1` in development. It has no login: do not expose it to a network.
- Error text is scrubbed of 32-byte hex before it leaves the server. The API never returns a key.

## Keys

**Circle wallets (optional).** Set the six `CIRCLE_*` settings and Circle Developer-Controlled Wallets sign and broadcast instead of the local keys; the header then says "Signer: Circle wallets". The stages, caps, gas reserve and proof are unchanged. In place of sealing signed bytes before broadcast, the desk seals the full Circle request and its idempotency key before calling Circle, so a retry never pays twice. Setup: [docs/CIRCLE_WALLETS.md](docs/CIRCLE_WALLETS.md).

**Local keys (default).**

The two signing keys live in `.env` at the project root. Git ignores `.env`; `.env.example` is the committed template with the same names and no values. The server reads `.env` itself at start-up (`keystore.server.ts`), so `npm run dev` and `npm start` both pick it up, and a value already set in the real environment wins over the file.

```bash
cp .env.example .env
```

| Setting                             | Effect                                                                                                  |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `ARC_DESK_KEY` + `ARC_RECEIVER_KEY` | The keys. Read from `.env` (or the real environment). Nothing about them is written to disk by the desk |
| neither set                         | Two keys are generated in `.data/arc-keys.json` on first run, readable by the server user only          |
| `ARC_KEY_PASSPHRASE`                | Only for that generated file: encrypts it at rest (scrypt + AES-256-GCM)                                |
| `ARC_DATA_DIR`                      | Where the journal, evidence files and any generated key file live. Default `./.data`                    |

`.env` is plain text. The passphrase option cannot protect it, which is acceptable for valueless testnet keys and is not for anything real.

Use throwaway testnet keys only. Never a key that controls real value.

## Limits, stated plainly

- The proof shows the transfer is in a block with a given hash and that several independent operators serve that block. It does not verify Arc's consensus signatures, so it is not a light client.
- The sanctions list is a small static subset, not a screening feed.
- No end-to-end test broadcasts a transaction in CI; the faucet needs a human.

## Law

South African and international rules that apply to customer assets, advice, remittance, exchange control, and sanctions are not a licence for this screen. The Desk moves no rand, holds nobody else’s assets, and gives no advice. A static public OFAC SDN subset is refused. It is not a live screening feed. A business that transfers, exchanges, or safeguards crypto assets for clients needs its own authorisation.

Joint Communication, SARB National Payment System Department and FSCA, 28 May 2026: crypto assets used for domestic payments are not money, not funds, and not legal tender under the National Payment System Act 78 of 1998. Crypto assets are a FAIS financial product (General Notice 1350 of 19 October 2022) when someone renders financial services in respect of them. This Desk does not.
