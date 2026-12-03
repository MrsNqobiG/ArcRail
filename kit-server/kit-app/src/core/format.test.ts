import assert from "node:assert/strict";
import test from "node:test";
import { feeRows, shortAddress, showCirbtc, showFee, showUsdc } from "./format.ts";

test("money shows 2 to 6 decimals and never guesses an unknown amount", () => {
  assert.equal(showUsdc("1500000000000000000"), "1.50");
  assert.equal(showUsdc("0"), "0.00");
  assert.equal(showUsdc("1234567000000000000000"), "1,234.567");
  assert.equal(showUsdc("1000000000000"), "0.000001");
  assert.equal(showUsdc("999999999999"), "0.00");
  assert.equal(showUsdc(null), "unknown");
  assert.equal(showUsdc("-2000000000000000000"), "-2.00");
});

test("a fee is shortened for reading but a tiny fee never becomes zero, and a missing fee is unknown", () => {
  assert.equal(showFee("0.051544683213761073"), "0.051544");
  assert.equal(showFee("0.000000027429312943"), "0.0000000274");
  assert.equal(showFee("0.021696"), "0.021696");
  assert.equal(showFee("2"), "2");
  assert.deepEqual(feeRows([{ label: "Bridge fee", token: "USDC", amount: null }]), [["Bridge fee", "unknown"]]);
});

test("addresses are shortened for reading", () => {
  assert.equal(shortAddress("0x1234567890abcdef1234567890abcdef12345678"), "0x1234…5678");
});

test("cirBTC shows all 8 decimals, and an unknown amount stays unknown", () => {
  assert.equal(showCirbtc("185"), "0.00000185");
  assert.equal(showCirbtc("123456789"), "1.23456789");
  assert.equal(showCirbtc("0"), "0.00000000");
  assert.equal(showCirbtc(null), "unknown");
});
