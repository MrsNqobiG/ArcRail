import assert from "node:assert/strict";
import test from "node:test";
import { showUsd } from "./format.ts";
import { decimalToWei, usdValue, usdValueUp } from "./rates.ts";

const ONE = 10n ** 18n;

test("a USD value is the amount times the price, in whole-number maths", () => {
  assert.equal(usdValue(ONE, "1"), ONE);
  assert.equal(usdValue(ONE / 2n, "1.0872336732"), 543_616_836_600_000_000n);
  assert.equal(usdValue(0n, "1.5"), 0n);
});

test("an unknown or nonsense price gives unknown, never zero or a guess", () => {
  for (const p of [null, undefined, "", "abc", "-1", "0", "0.000", "1e3", "NaN"]) {
    assert.equal(usdValue(ONE, p), null, String(p));
    assert.equal(usdValueUp(ONE, p), null, String(p));
  }
});

test("for limits the value rounds up, so a limit is never passed by rounding", () => {
  assert.equal(usdValue(1n, "1.5"), 1n);
  assert.equal(usdValueUp(1n, "1.5"), 2n);
  assert.equal(usdValueUp(ONE, "1"), ONE);
});

test("the kit's decimal text becomes wei exactly; extra digits round a fee up; nonsense is unknown", () => {
  assert.equal(decimalToWei("0.051544683213761073"), 51_544_683_213_761_073n);
  assert.equal(decimalToWei("1"), ONE);
  assert.equal(decimalToWei("0.0000000000000000001"), 1n);
  for (const bad of [null, "", "abc", "-1", "1e3"]) assert.equal(decimalToWei(bad), null, String(bad));
});

test("USD shows as dollars with 2 decimals, rounded down, and unknown stays unknown", () => {
  assert.equal(showUsd("1500000000000000000"), "$1.50");
  assert.equal(showUsd("1999999999999999999"), "$1.99");
  assert.equal(showUsd("1234567000000000000000"), "$1,234.56");
  assert.equal(showUsd(null), "unknown");
});
