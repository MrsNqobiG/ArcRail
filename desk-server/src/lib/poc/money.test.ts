import assert from "node:assert/strict";
import { test } from "node:test";
import { fmt, fmtExact, usdc } from "./money.ts";

test("fmtExact never rounds a transaction: six places, grouped, with the reference digits", () => {
  assert.equal(fmtExact(usdc("0.118949")), "0.118949");
  assert.equal(fmtExact(usdc("1250.5")), "1,250.500000");
  assert.equal(fmtExact(0n), "0.000000");
  assert.equal(fmtExact(-usdc("0.001784")), "-0.001784");
  assert.equal(fmtExact(usdc("0.118949").toString()), "0.118949");
});

test("fmtExact shows sub-micro digits instead of rounding them away", () => {
  assert.equal(fmtExact(usdc("0.5") + 7n), "0.500000000000000007");
  assert.equal(fmtExact(usdc("0.999999") + 999_999_999_999n), "0.999999999999999999");
  assert.equal(fmtExact(-(usdc("2") + 10n ** 11n)), "-2.0000001");
});

test("fmt keeps tidy two-place totals", () => {
  assert.equal(fmt(usdc("0.118949")), "0.12");
  assert.equal(fmt(usdc("48000")), "48,000.00");
});
