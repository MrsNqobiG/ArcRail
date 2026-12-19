# Treasury and screening setup (Arc testnet)

The **Accounting → Treasury** tab runs Circle App Kit flows on Arc testnet: Unified Balance (Gateway), Swap USDC ↔ EURC, Bridge, and Gateway deposit. Risk checks can also ask Circle's Compliance Engine about counterparties. With nothing set, the tab still shows live Gateway balances and swap minimums, and every flow says what it needs. Test USDC and EURC have no value.

This builds on **[CIRCLE_WALLETS.md](CIRCLE_WALLETS.md)** (on the `poc-circle-signer` branch). Do its steps 1–2 first: an API key and a registered Entity Secret.

## 1. A kit wallet (recommended: Circle developer-controlled)

Kit actions are signed by a **third** wallet, separate from the desk and the receiver. The desk's own signer only ever moves money between those two, and that stays true.

Create one EOA wallet on `ARC-TESTNET` in the same wallet set. Use the `walletSetId` printed in CIRCLE_WALLETS.md step 3, or create a new set:

```bash
node --env-file=.env.circle --input-type=module -e "import { initiateDeveloperControlledWalletsClient as c } from '@circle-fin/developer-controlled-wallets'; const cw = c({ apiKey: process.env.CIRCLE_API_KEY, entitySecret: process.env.CIRCLE_ENTITY_SECRET }); const set = await cw.createWalletSet({ name: 'ArcRail Treasury kit' }); const w = await cw.createWallets({ blockchains: ['ARC-TESTNET'], count: 1, walletSetId: set.data.walletSet.id, accountType: 'EOA' }); console.log(w.data.wallets.map((x) => ({ id: x.id, address: x.address })))"
```

Add the address to `.env`:

```
CIRCLE_KIT_ADDRESS=
```

`CIRCLE_KIT_ADDRESS` switches kit signing to Circle's official adapter, `@circle-fin/adapter-circle-wallets`. Arc Testnet is on its supported-chains list: <https://www.npmjs.com/package/@circle-fin/adapter-circle-wallets>. It uses the same `CIRCLE_API_KEY` and `CIRCLE_ENTITY_SECRET`. If `CIRCLE_KIT_ADDRESS` is set but either of those is missing or malformed, the tab refuses and names the setting. It does not quietly fall back.

**Fallback, only if you are not using Circle wallets:** set `ARC_KIT_KEY` to the private key (`0x` + 64 hex) of a fresh testnet-only wallet. It is used only when `CIRCLE_KIT_ADDRESS` is not set.

## 2. Fund the kit wallet

At <https://faucet.circle.com> choose **Arc Testnet** and send **USDC** and **EURC** to the kit address. Gas on Arc is paid in USDC.

## 3. Optional: a Circle API key for swaps

Swaps work without a key but share Circle's rate limit. `CIRCLE_API_KEY` from step 1 is used automatically.

## 4. Optional: Compliance Engine screening

1. Request Compliance Engine access from Circle. It is for eligible customers only, testnet included: <https://developers.circle.com/wallets/compliance-engine/tx-screening-testing>.
2. Circle's screening has no Arc chain: <https://developers.circle.com/api-reference/wallets/compliance/screen-address>. Choose a listed EVM chain to screen the same address on:

   ```
   CIRCLE_COMPLIANCE_CHAIN=ETH-SEPOLIA
   ```

Without access or this setting, the local blocklist decides, and each risk decision says so in its reasons. On a `TEST_API_KEY`, Circle's verdicts come from its test-address suffixes, not from real screening. The reasons say that too.

## 5. Restart and check

```bash
npm run dev
```

Open **/app/accounting → Treasury (Arc App Kits)**. The header line names the kit wallet and says **Circle developer-controlled wallet** or **ARC_KIT_KEY fallback**. Press **Estimate** first, then **Run on testnet** with a small amount.

## Limits that do not change

- 1 USDC per kit action and 5 USDC an hour: the engine's own caps.
- The hourly total is kept in `.data/poc-kit-ledger.json`, so restarting does not reset it. If that file is unreadable, kit actions refuse.
- Arc testnet only. Bridge sends only to the kit wallet's own address on Base, Ethereum or Arbitrum Sepolia. Circle's forwarder mints there, so no gas is needed on the destination.

## Not yet verified

- No swap, bridge or deposit has run with real funds. Estimates have been checked live with the `ARC_KIT_KEY` path.
- The Circle wallet path is wired and type-checked, but it has not been run with real Circle credentials.
