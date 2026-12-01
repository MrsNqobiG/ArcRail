import assert from "node:assert/strict";
import test from "node:test";
import { reviewPayout, type PayoutInput } from "./payout.ts";

const SELF = "0x1111111111111111111111111111111111111111";
const TO = "0x2222222222222222222222222222222222222222";
const USDC = 10n ** 18n;
const base: PayoutInput = {
  to: TO,
  amount: "0.5",
  self: SELF,
  balanceWei: 3n * USDC,
  hourSpentWei: 0n,
  blocked: false,
};
const code = (over: Partial<PayoutInput>) => {
  const r = reviewPayout({ ...base, ...over });
  return r.ok ? "OK" : r.code;
};

test("a good pay-out passes with wei and the kit's 6-decimal string", () => {
  const r = reviewPayout(base);
  assert.ok(r.ok);
  assert.equal(r.wei, USDC / 2n);
  assert.equal(r.kit, "0.500000");
  assert.equal(r.to, TO);
});

test("bad, zero and own addresses are refused", () => {
  assert.equal(code({ to: "0x123" }), "BAD_ADDRESS");
  assert.equal(code({ to: "0x0000000000000000000000000000000000000000" }), "ZERO_ADDRESS");
  assert.equal(code({ to: SELF.toUpperCase().replace("0X", "0x") }), "SELF");
});

test("amounts: not a number, too many decimals, zero, above 1 USDC", () => {
  for (const amount of ["abc", "0.1234567", "0", "1.000001", "-1", "1e3", ""]) {
    assert.equal(code({ amount }), "BAD_AMOUNT", amount);
  }
  assert.equal(code({ amount: "1" }), "OK");
});

test("an unknown balance blocks the pay-out; it is never treated as zero or enough", () => {
  assert.equal(code({ balanceWei: null }), "BALANCE_UNKNOWN");
});

test("the balance must cover the amount plus a 0.05 fee reserve (a real send cost about 0.009)", () => {
  const reserve = 5n * 10n ** 16n;
  assert.equal(code({ amount: "1", balanceWei: USDC + reserve - 1n }), "NOT_ENOUGH");
  assert.equal(code({ amount: "1", balanceWei: USDC + reserve }), "OK");
});

test("the rolling hour cap is 5 USDC including this pay-out", () => {
  assert.equal(code({ amount: "1", hourSpentWei: 4n * USDC }), "OK");
  assert.equal(code({ amount: "1", hourSpentWei: 4n * USDC + 1n }), "HOUR_CAP");
});

test("a blocked recipient is refused, and so is a blocklist check that failed", () => {
  assert.equal(code({ blocked: true }), "BLOCKED");
  assert.equal(code({ blocked: null }), "BLOCK_UNKNOWN");
});
