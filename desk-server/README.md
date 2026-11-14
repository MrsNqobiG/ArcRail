# ArcRail Desk

Send a capped native USDC transfer on **Arc testnet** (chain `5042002`), watch every back-end step as it happens, then prove the result without trusting the desk or any single node operator.

Testnet only. Test USDC has no value. This is an operator demonstration, not a financial service.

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

## How a transfer is checked

Eight stages. The run stops at the first one that fails.

| #   | Stage   | Who acts    | What happens                                                                                                                             |
| --- | ------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Confirm | You         | You confirm the testnet notice. Without it nothing proceeds.                                                                             |
| 2   | Rules   | Desk server | Own wallets only, no calldata, under both caps, sanctions list clear. No network, no key.                                                |
| 3   | Network | Operator    | `eth_chainId` must be `5042002`.                                                                                                         |
| 4   | Balance | Arc chain   | The sender's live balance must cover the amount and the gas reserve.                                                                     |
| 5   | Dry run | Operator    | `eth_estimateGas` rehearses the transfer; the worst-case fee must be under a ceiling.                                                    |
| 6   | Sign    | Desk server | The key signs once. The signed bytes are sealed into the journal **before** any node sees them, then sent to all four operators at once. |
| 7   | Block   | Arc chain   | An operator reports the block the transfer landed in.                                                                                    |
| 8   | Proof   | Desk server | The desk pulls the whole block and recomputes the proof itself.                                                                          |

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
- **Write-ahead journal.** Signed bytes are written to `.data/journal.jsonl` before broadcast. A retry, a dropped connection or a restart re-sends the same bytes. A request id is never signed twice. If the journal cannot be written, the bytes are discarded unsent.
- **Sealed journal.** Each line carries the SHA-256 seal of the line before it. An edited, removed or reordered line is detected at start-up, and the desk refuses to sign until it is inspected. This makes tampering evident; it does not prevent it.
- **Caps count in-flight transfers**, so a stuck send cannot be used to exceed the hourly cap.
- **Same-origin only.** Every POST is refused unless it comes from the desk's own page. The desk binds to `127.0.0.1` in development. It has no login: do not expose it to a network.
- Error text is scrubbed of 32-byte hex before it leaves the server. The API never returns a key.

## Keys

| Setting                             | Effect                                                                                                               |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| nothing                             | Two keys are generated in `.data/arc-keys.json`, readable by the server user only                                    |
| `ARC_KEY_PASSPHRASE`                | The key file is encrypted at rest (scrypt + AES-256-GCM). An existing plain file is encrypted in place on next start |
| `ARC_DESK_KEY` + `ARC_RECEIVER_KEY` | Keys come from the environment; nothing is written to disk                                                           |
| `ARC_DATA_DIR`                      | Where keys, journal and evidence live. Default `./.data`                                                             |

Use throwaway testnet keys only. Never a key that controls real value.

## Limits, stated plainly

- The proof shows the transfer is in a block with a given hash and that several independent operators serve that block. It does not verify Arc's consensus signatures, so it is not a light client.
- The sanctions list is a small static subset, not a screening feed.
- No end-to-end test broadcasts a transaction in CI; the faucet needs a human.

## Law

South African and international rules that apply to customer assets, advice, remittance, exchange control, and sanctions are not a licence for this screen. The Desk moves no rand, holds nobody else’s assets, and gives no advice. A static public OFAC SDN subset is refused. It is not a live screening feed. A business that transfers, exchanges, or safeguards crypto assets for clients needs its own authorisation.

Joint Communication, SARB National Payment System Department and FSCA, 28 May 2026: crypto assets used for domestic payments are not money, not funds, and not legal tender under the National Payment System Act 78 of 1998. Crypto assets are a FAIS financial product (General Notice 1350 of 19 October 2022) when someone renders financial services in respect of them. This Desk does not.
