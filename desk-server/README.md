# ArcRail Desk

Operator demonstration for **Arc testnet only** (chain id `5042002`).

The Desk can sign one native USDC transfer between two wallets whose keys it generated and holds. Testnet USDC is not redeemable and is not money. Mainnet chain `5042` is not configured and is refused before any key is used.

## What is real

- Balances, chain id, gas estimate, broadcast, inclusion, and a second operator (or the public explorer) are read from Arc testnet.
- A transfer is shown as settled only when two independent sources return the same receipt.
- A refusal does not invent a transaction hash.

## What is not

- Not a bank, payment system, crypto-asset service provider, or financial adviser.
- Not FIC-registered. Not an authorised FSP. Not legal advice.
- The Library and the guided tour are a local rehearsal. They do not call a custodian and do not submit transactions.
- Third-party addresses are refused. No personal information is collected.
- Caps: 1 testnet USDC per transfer, 5 per rolling hour, gas held back.
- Circle’s faucet is a separate human check. This app does not call it and does not bypass it.

## Run it

Needs Node 22.18 or newer.

```bash
npm ci
npm run dev        # http://127.0.0.1:8080 — loopback only
```

| Command                          | What it does                                          |
| -------------------------------- | ----------------------------------------------------- |
| `npm run check`                  | Typecheck, lint, and the offline unit tests           |
| `npm run test:live`              | Read-only tests against Arc testnet. They never spend |
| `npm run build` then `npm start` | Production server build (`.output/`)                  |

To make a real testnet transfer: start the app, copy the desk address shown on the Desk tab, request USDC on **Arc Testnet** from https://faucet.circle.com, wait for the balance to appear, tick the confirmation, and press **Sign and broadcast**. The pipeline shows each server stage as it happens and the receipt links to the public explorer.

## How a transfer is checked

Eight stages, in order. The key is not used until stage 6.

1. **Notice** — the server must receive the no-value confirmation.
2. **Policy screen** — own-wallet lock, empty calldata, per-transfer and hourly caps, static sanctions list.
3. **Chain pin** — `eth_chainId` must be `5042002`.
4. **Balance** — live read of the sender.
5. **Simulate** — `eth_estimateGas` and a worst-case fee under a ceiling.
6. **Sign and broadcast** — one EIP-1559 transfer. The hash is computed locally and must match what the node returns.
7. **Inclusion** — first receipt, compared field by field with the signed intent.
8. **Second source** — a different RPC operator, or the explorer plus an RPC, must return the same receipt. Only then is it called settled.

A request id is never signed twice: a retry re-checks the existing hash. Sends are serialised, so two clicks cannot race.

## Security model

- The server binds to `127.0.0.1`. It has no login. Do not expose it to a network or deploy it publicly as it stands: anyone who can reach it can move the desk's testnet balance between its two wallets (and nowhere else).
- Every write request from another origin is refused (`Origin` and `Sec-Fetch-Site` are checked).
- Request bodies are size-capped and type-checked. Error text is scrubbed of anything shaped like a key.
- No analytics, no cookies, no personal information. The browser stores one flag in `sessionStorage` (the notice tick).

## Keys

Private keys stay on the server. If `ARC_DESK_KEY` and `ARC_RECEIVER_KEY` are both set in the server environment (32-byte hex, never a `VITE_` variable), those are used and nothing is written. Otherwise two keys are generated on first run and kept in `.data/arc-keys.json`, next to `.data/settlements.jsonl` (the append-only log of what this desk signed). `.data/` is gitignored; set `ARC_DATA_DIR` to move it. The file is written with mode `0600`; on Windows that mode has no effect, so rely on your user-profile permissions. If the disk is read-only, keys stay in process memory and a restart mints a new empty address. The API never returns them. A corrupt key file is not overwritten.

These are throwaway testnet keys. Never put a key that controls real value in this app.

## Checked against the network

The four public testnet operators answer chain `5042002`. A transfer that was already on Arc is treated as real only when at least two of them, or an RPC and the public explorer, return the same receipt. The desk’s own wallets start empty. Until Circle’s faucet delivers testnet USDC, **Run the checks** stops at the balance step and does not invent a hash. After the desk address holds testnet USDC, **Sign and broadcast** submits one capped native transfer to the desk’s own receiver and waits for that second source before calling it settled. A third-party address is refused. A cross-origin request is refused. Mainnet chain `5042` is not configured.

## Law

South African and international rules that apply to customer assets, advice, remittance, exchange control, and sanctions are not a licence for this screen. The Desk moves no rand, holds nobody else’s assets, and gives no advice. A static public OFAC SDN subset is refused. It is not a live screening feed. A business that transfers, exchanges, or safeguards crypto assets for clients needs its own authorisation.

Joint Communication, SARB National Payment System Department and FSCA, 28 May 2026: crypto assets used for domestic payments are not money, not funds, and not legal tender under the National Payment System Act 78 of 1998. Crypto assets are a FAIS financial product (General Notice 1350 of 19 October 2022) when someone renders financial services in respect of them. This Desk does not.
