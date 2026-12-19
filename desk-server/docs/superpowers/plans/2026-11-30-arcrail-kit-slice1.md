# ArcRail on App Kit, slice 1: implementation plan

**Goal:** A new app in `kit-app/` where a merchant sees one balance, creates a payment request, sees it arrive, and pays out through `kit.send` under the desk's caps.

**Architecture:** Pure rules in `src/core` (tested with Node's test runner, no network). One engine file, `src/engine/kit.server.ts`, is the only place that imports `@circle-fin/*` or holds a key. `src/chain/read.server.ts` reads Arc with a public client only. `src/server/actions.ts` ties them together behind one same-origin JSON route. Screens are TanStack Start routes.

**Tech stack:** TanStack Start, React 19, Tailwind 4, viem, `@circle-fin/app-kit` 1.23.1, `@circle-fin/adapter-viem-v2` 1.20.4. No install: `kit-app/` has no dependencies of its own and resolves the desk's `node_modules` one folder up.

**Spec:** `docs/superpowers/specs/2026-11-30-arcrail-kit-design.md`

## Global constraints

- Arc testnet only, chain 5042002. Localhost only (127.0.0.1:3100). No tunnel.
- Caps: 1 USDC per action, 5 USDC per rolling hour, 0.002 USDC gas reserve. Shared ledger `.data/poc-kit-ledger.json`. Never loosened.
- Amounts are bigint wei (18 decimals). The kit gets a 6-decimal string from one function (`kitAmount`).
- No secret is read, printed, logged, sent to the browser or committed.
- The only edit to the desk is adding `kit-app/**` to its lint and prettier ignores.
- No real transfer without the founder's yes.

## Review focus

1. A double-click or page reload on "Send" must not send twice (payout id saved before sending; a second begin with the same id is refused).
2. An unclear send result (error after possible broadcast) is recorded as "checking" and never retried.
3. An unreadable ledger or store refuses; it never resets to empty.
4. A balance or blocklist lookup that fails blocks the pay-out; it is never treated as zero or "clear".
5. A payment that carries the right reference but the wrong amount is flagged, not marked paid.

## Files

| File | Job |
| --- | --- |
| `kit-app/package.json`, `tsconfig.json`, `vite.config.ts`, `eslint.config.mjs` | Own checks; port 3100 on loopback |
| `src/shared/desk.ts` | The one seam to reused desk code (money, caps, ledger, memo, chain constants) |
| `src/core/payout.ts` + test | `reviewPayout` rules |
| `src/core/state.ts` + test | Requests, payouts, received payments; `newRequest`, `matchIncoming`, `beginPayout`, `finishPayout` |
| `src/core/store.ts` + test | JSON file store (atomic, refuses when unreadable) and `withLock` |
| `src/engine/kit.server.ts` | `kitWallet`, `estimatePayout`, `sendPayout`, `unifiedUsdc`, `takeCap`, `hourSpent` |
| `src/engine/guard.test.ts` | Fails if any other file imports the kit, a key helper or a wallet client, or reaches desk engine code |
| `src/chain/read.server.ts` | Balance, blocklist check, incoming transfers with memo ids |
| `src/server/actions.ts`, `src/routes/api.$.ts` | Home, create request, request view, quote and confirm pay-out |
| `src/routes/*.tsx`, `src/ui.tsx`, `src/styles.css` | Home, Get paid, Pay page, Pay out |
| `kit-app/DEMO.md` | Walkthrough |

## Tasks

1. **Scaffold + guard.** Config files, `shared/desk.ts`, `guard.test.ts` (red until the tree is clean, then green).
2. **Pay-out rules.** `reviewPayout({to, amount, self, balanceWei, hourSpentWei, blocked})` returns `{ok:true, to, wei, kit}` or `{ok:false, code, message}`. Codes: `BAD_ADDRESS`, `ZERO_ADDRESS`, `SELF`, `BAD_AMOUNT`, `BALANCE_UNKNOWN`, `NOT_ENOUGH`, `HOUR_CAP`, `BLOCK_UNKNOWN`, `BLOCKED`.
3. **State.** `newRequest`, `matchIncoming` (paid only on same memo id and exact amount; `wrong-amount` otherwise; no duplicates), `beginPayout` (refuses a repeated id), `finishPayout` (`sent`, `failed`, `checking`).
4. **Store + lock.** `fileStore(path)`, `withLock(path, fn)`.
5. **Engine + chain reads + actions + route.**
6. **Screens.**
7. **Checks, run on testnet, show in the browser, DEMO.md.**

Execution: native, in this session (the founder said "build it"; tasks share interfaces closely and the slice is small).
