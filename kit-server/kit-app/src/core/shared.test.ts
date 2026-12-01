import assert from "node:assert/strict";
import test from "node:test";
import { reviewDeposit, reviewSpendQuote, sumShared, type SpendInput } from "./shared.ts";

const ONE = 10n ** 18n;

test("the shared balance is totalled per chain, with pending money kept apart", () => {
  const s = sumShared({
    breakdown: [
      {
        breakdown: [
          { chain: "Base_Sepolia", confirmedBalance: "1.500000", pendingBalance: "0.250000" },
          { chain: "Arc_Testnet", confirmedBalance: "2.000000" },
        ],
      },
      { breakdown: [{ chain: "Base_Sepolia", confirmedBalance: "0.500000", pendingBalance: "0" }] },
    ],
  });
  assert.equal(s.confirmedWei, 4n * ONE);
  assert.equal(s.pendingWei, ONE / 4n);
  assert.deepEqual(s.chains, [
    { chain: "Arc_Testnet", confirmedWei: 2n * ONE, pendingWei: 0n },
    { chain: "Base_Sepolia", confirmedWei: 2n * ONE, pendingWei: ONE / 4n },
  ]);
});

test("a balance that cannot be understood throws, so the screen says unknown and never zero", () => {
  assert.throws(() => sumShared({ breakdown: [{ breakdown: [{ chain: "Base_Sepolia", confirmedBalance: "lots" }] }] }));
  assert.throws(() => sumShared({} as never));
});

test("a deposit follows the pay-out rules: 1 per action, fee reserve, hour limit, known balance", () => {
  const code = (amount: string, balanceWei: bigint | null, hourSpentWei = 0n) => {
    const r = reviewDeposit({ amount, balanceWei, hourSpentWei });
    return r.ok ? "OK" : r.code;
  };
  assert.equal(code("0.5", 3n * ONE), "OK");
  assert.equal(code("1.000001", 3n * ONE), "BAD_AMOUNT");
  assert.equal(code("0.5", null), "BALANCE_UNKNOWN");
  assert.equal(code("1", ONE + ONE / 20n - 1n), "NOT_ENOUGH");
  assert.equal(code("1", ONE + ONE / 20n), "OK");
  assert.equal(code("1", 3n * ONE, 4n * ONE + 1n), "HOUR_CAP");
});

const SELF = "0x1111111111111111111111111111111111111111";
const spend: SpendInput = {
  to: SELF,
  amount: "0.5",
  chain: "Base_Sepolia",
  chains: ["Arc_Testnet", "Base_Sepolia"],
  confirmedWei: ONE,
  hourSpentWei: 0n,
};
const spendCode = (over: Partial<SpendInput>) => {
  const r = reviewSpendQuote({ ...spend, ...over });
  return r.ok ? "OK" : r.code;
};

test("a shared-balance payment is checked like a pay-out before it is quoted", () => {
  assert.equal(spendCode({}), "OK");
  assert.equal(spendCode({ chain: "Solana_Devnet" }), "BAD_CHAIN");
  assert.equal(spendCode({ to: "0x12" }), "BAD_ADDRESS");
  assert.equal(spendCode({ to: "0x0000000000000000000000000000000000000000" }), "ZERO_ADDRESS");
  assert.equal(spendCode({ amount: "2" }), "BAD_AMOUNT");
  assert.equal(spendCode({ confirmedWei: null }), "SHARED_UNKNOWN");
  assert.equal(spendCode({ hourSpentWei: 5n * ONE }), "HOUR_CAP");
});

test("only confirmed money can be spent: pending does not count", () => {
  assert.equal(spendCode({ confirmedWei: ONE / 2n - 1n }), "NOT_ENOUGH_SHARED");
  assert.equal(spendCode({ confirmedWei: ONE / 2n }), "OK");
});

test("the fee comes out of the shared balance too, so amount plus fee must be there", () => {
  const fee = ONE / 100n;
  assert.equal(spendCode({ confirmedWei: ONE / 2n + fee - 1n, feeWei: fee }), "NOT_ENOUGH_SHARED");
  assert.equal(spendCode({ confirmedWei: ONE / 2n + fee, feeWei: fee }), "OK");
});

test("on Arc the recipient is checked against USDC's blocklist; a failed check refuses", () => {
  assert.equal(spendCode({ chain: "Arc_Testnet", blocked: true }), "BLOCKED");
  assert.equal(spendCode({ chain: "Arc_Testnet", blocked: null }), "BLOCK_UNKNOWN");
  assert.equal(spendCode({ chain: "Arc_Testnet", blocked: false }), "OK");
  assert.equal(spendCode({ chain: "Arc_Testnet" }), "BLOCK_UNKNOWN", "no answer is not a pass");
});

test("paying your own Arc wallet is allowed: it is how money comes back out", () => {
  const r = reviewSpendQuote({ ...spend, chain: "Arc_Testnet", blocked: false });
  assert.ok(r.ok);
  assert.equal(r.delivery, "direct");
});

test("other chains are delivered by Circle, because this wallet only exists on Arc", () => {
  const r = reviewSpendQuote(spend);
  assert.ok(r.ok);
  assert.equal(r.delivery, "forwarder");
});
