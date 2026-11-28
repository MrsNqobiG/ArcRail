# Circle wallets for ArcRail Desk

The desk can sign with **Circle Developer-Controlled Wallets** instead of its own keys in `.env`. Circle holds the keys and broadcasts. The desk keeps everything around that: the eight stages, the 1 USDC per-transfer cap, the 5 USDC hourly cap, the gas reserve, the testnet-only rule and the proof.

Until you finish these steps the desk keeps using its local keys, and the header says **Signer: local keys**. When it's done it says **Signer: Circle wallets**.

Arc testnet only. Test USDC has no value.

## What you need

- About 20 minutes.
- Node 22.18 or later (already needed for the desk).
- A Circle developer account. Use **testnet** only; testnet and mainnet keys are separate.

## 1. Create the account and an API key

1. Sign up or sign in at <https://console.circle.com>.
2. Go to **Keys → Create a key → API key → Standard Key**. Create it for testnet.
3. Copy the key. It has the form `PREFIX:ID:SECRET`.

## 2. Create and register an Entity Secret

The Entity Secret is a 32-byte value that only you hold. Circle never stores it.

1. Generate one (64 hex characters):

   ```bash
   node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
   ```

2. Put the API key and the secret in a separate file, **`.env.circle`**, not in `.env` yet. Git ignores it. Keeping them out of `.env` until step 4 matters: with only some Circle settings in `.env`, the desk refuses to sign.

   ```
   CIRCLE_API_KEY=
   CIRCLE_ENTITY_SECRET=
   ```

3. Register the secret. This writes a **recovery file** to `./recovery/`:

   ```bash
   node --env-file=.env.circle --input-type=module -e "import { registerEntitySecretCiphertext } from '@circle-fin/developer-controlled-wallets'; await registerEntitySecretCiphertext({ apiKey: process.env.CIRCLE_API_KEY, entitySecret: process.env.CIRCLE_ENTITY_SECRET, recoveryFileDownloadPath: './recovery' }); console.log('Entity Secret registered')"
   ```

   Circle's Console can do the same at <https://console.circle.com/wallets/dev/configurator/entity-secret>.

4. Move the recovery file somewhere safe and offline. Circle lets you download it **only once**. Without it and the secret there is no way to reset the secret. `recovery/` is gitignored, so it is never committed.

## 3. Create a wallet set and two Arc testnet wallets

The desk needs two wallets of its own: **desk** (sends) and **receiver** (receives, and sweeps back). Both must be **EOA** wallets on `ARC-TESTNET`. EOA, not SCA: a smart-contract account sends through a contract call, and the desk only signs plain native transfers.

```bash
node --env-file=.env.circle --input-type=module -e "import { initiateDeveloperControlledWalletsClient as c } from '@circle-fin/developer-controlled-wallets'; const cw = c({ apiKey: process.env.CIRCLE_API_KEY, entitySecret: process.env.CIRCLE_ENTITY_SECRET }); const set = await cw.createWalletSet({ name: 'ArcRail Desk' }); const w = await cw.createWallets({ blockchains: ['ARC-TESTNET'], count: 2, walletSetId: set.data.walletSet.id, accountType: 'EOA' }); console.log(w.data.wallets.map((x) => ({ id: x.id, address: x.address, blockchain: x.blockchain })))"
```

It prints two wallets. Use the first as **desk** and the second as **receiver**.

## 4. Put the values in `.env`

`.env` is gitignored. Copy the two values from `.env.circle`, add the four wallet values, then delete `.env.circle`. The desk refuses to sign with only some of them set, so a typo can never send from a different wallet.

```
CIRCLE_API_KEY=
CIRCLE_ENTITY_SECRET=
CIRCLE_DESK_WALLET_ID=
CIRCLE_DESK_ADDRESS=
CIRCLE_RECEIVER_WALLET_ID=
CIRCLE_RECEIVER_ADDRESS=
```

The addresses are public. They are in `.env` so the desk can show balances without calling Circle. Before its first transfer the desk asks Circle for both wallets and refuses if either is not on `ARC-TESTNET` or its address differs.

The old `ARC_DESK_KEY` and `ARC_RECEIVER_KEY` can stay; they are ignored while Circle wallets are set.

## 5. Fund the desk wallet

1. Open <https://faucet.circle.com>, choose **Arc Testnet**, and paste the **desk** address.
2. Send a little to the **receiver** address too, so it can pay gas when it sweeps back.

The desk's old local wallets keep whatever they hold. The desk only sends between its own two current wallets, so it cannot move that over.

## 6. Restart and check

```bash
npm run dev
```

The header should say **Signer: Circle wallets**, and **Guard rails → Key** should say "Circle wallets (keys held by Circle)". Run a small transfer (0.01). At the Sign stage the desk says "Sending to Circle", then "Signed by Circle" with the hash, then proves it as before.

## What changes, and what does not

|                                      | Local keys                                            | Circle wallets                                                                                                                                               |
| ------------------------------------ | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Rules, chain check, balance, dry run | the desk                                              | the desk (unchanged)                                                                                                                                         |
| Caps and gas reserve                 | the desk                                              | the desk (unchanged)                                                                                                                                         |
| Who holds the keys and signs         | the desk, from `.env`                                 | Circle                                                                                                                                                       |
| Who broadcasts                       | the desk, to all four operators                       | Circle                                                                                                                                                       |
| Never paying twice                   | signed bytes sealed in the journal before broadcast   | the full request and its idempotency key sealed before Circle is called; a retry or restart sends the same request, and Circle returns the original transfer |
| Fees                                 | twice the base fee, under the desk's ceiling          | Circle's own "low" fee, read at send time, passed as `maxFee`, `priorityFee` and `gasLimit`; only on Arc testnet for testnet USDC, under the same ceiling    |
| Proof                                | the desk rebuilds the block; two operators must agree | the same                                                                                                                                                     |

The idempotency key is a UUID derived from the desk's request id, so the same request always uses the same key. Circle's `refId` is the request id, so you can find any desk transfer in Circle's Console.

## Finality

Arc is described as having deterministic finality: one successful receipt is final. The desk does not need to take that on trust. Its **Final** check reads the chain's own `finalized` block, which on Arc is at or past the transfer straight away. The desk still waits until two independent operators name the same block. That wait is about not trusting one operator, not about finality, so it stays.

## Fees on the Circle path

Circle refuses a priority fee below a minimum it sets from network conditions. Its API reference says so: requests "specifying a priorityFee below this minimum will be rejected". So the desk does not choose the Circle fee. At the dry-run stage it asks Circle for its current fee levels on `ARC-TESTNET` (`getFeeParameters`) and uses the **low** level exactly as quoted: `maxFee`, `priorityFee` and `gasLimit`, in gwei. This was the operator's decision on 28 Nov 2026: "only allow circle's low fee if we are using test usdc".

- Allowed only on Arc testnet (chain 5042002), only for testnet native USDC. Anything else is refused.
- Refused, never adjusted, if Circle's quote is missing, malformed, inverted (priority above max, or max below base plus priority) or above the desk's ceiling of 20,000 gwei.
- The low fee moves, so the desk never caches it. Three readings of the low priority fee on `ARC-TESTNET`, in gwei:
  - 412.53 (max 452.53), read while the refusals were being investigated;
  - 11.9 (max 51.9), from a read-only check on 28 Nov 2026;
  - 73.05 (max 113.05), read by the desk for `circle-live-001`.
- The balance must cover the amount plus gas × Circle's low max fee. The dry-run stage shows base, priority and max fee in gwei.
- The fee actually paid is min(max fee, base + priority) × gas used. This is what the desk records.
- Local keys are unchanged: twice the base fee, floor 20 gwei, ceiling 20,000 gwei, priority 0.

## Checked live (28 Nov 2026)

Before 28 Nov, every Circle send was refused with HTTP 400, code 2 ("API parameter invalid"). Nothing was broadcast. The desk had sent `priorityFee` 0 and `maxFee` 40 gwei. Every reading of Circle's low level was above both: priority 412.53 and max 452.53 while the refusals were investigated, and priority 11.9 and max 51.9 in a read-only check on 28 Nov. Circle's fee estimate for the same wallet, token and amount was accepted. Changing only the fee to Circle's low made the next send go through:

- **Transfer `circle-live-001`:** 0.01 USDC desk → receiver, transaction `0xd81032f68603cd568cfa2be48e4084eeeb0157aa4ef3826cc597df08e946b9f0`, block 74532877. Circle state COMPLETE. All proof checks passed: four of four operators placed it in the same block, and the chain reports it final.
- **Native, not ERC-20.** Circle sent a plain native transfer: to the receiver, value 0.01, no calldata. The only log is the native-USDC Transfer event from Arc's system emitter (`0xffff…fffe`). The ERC-20 interface (`0x3600…0000`) was not involved. The desk names native USDC by Circle's token id (`15dc2b5d…`) and checks that token with Circle before the first transfer.
- **Fee honoured.** The transaction carries exactly the fee the desk sent: max 113.05 gwei, priority 73.05 gwei. It paid 93.05 gwei per gas (base 20 + priority), 0.001954 USDC in total. The desk's balance fell by 0.011954, which is 0.01 plus that fee.

Earlier commits named two other causes: `blockchain` being required (3fec81d) and a priority fee of 0 being refused (078e3ed). Neither was shown at the time: both live attempts were still refused. Both were reverted (f908f2d). The cause this desk acts on is the fee being below Circle's low level. That is shown only in the sense that fixing it made the send succeed. Circle's error did not name the field. From now on, refusals list the rejected field names Circle gives, never the values.

## Not yet verified

- **How long Circle honours an idempotency key.** Circle's docs do not say. So before sending a request again, the desk first looks for a recent transfer from the same wallet with the same `refId` and follows that one. A request Circle never accepted is not re-sent on its own after a restart; it is re-sent only if someone runs it again.
- **Memo payments through Circle.** These are contract executions on Arc's Memo contract and use the same low fee. They have not been sent live through Circle yet. At 90,000 gas and a high low-level fee they cost more: about 0.04 USDC at 452 gwei.
- **Sweeps through Circle.** A sweep holds back gas at Circle's low fee: 21,000 gas × the low max fee, never less than the fixed 0.002 USDC. At 113 gwei that is 0.002374, more than the fixed reserve. If the fee rises between the sweep's read and the dry run, the dry run refuses (INSUFFICIENT_FUNDS) instead of paying more. No sweep has been run live through Circle yet.
- **Merchant payouts through Circle.** The merchant app plans payouts with the fixed 0.002 USDC reserve (`src/lib/poc/caps.ts`). A payout that would leave less than Circle's fee for gas is refused by the dry run, not overpaid.

## Keeping secrets out of sight

- `CIRCLE_API_KEY` and `CIRCLE_ENTITY_SECRET` are read from the environment only. The desk never prints them.
- Circle's errors are reduced to "Circle refused the request (HTTP status, code)". The SDK's own error text is never shown or logged, because it can carry request headers.
- Never commit `.env` or `recovery/`.
