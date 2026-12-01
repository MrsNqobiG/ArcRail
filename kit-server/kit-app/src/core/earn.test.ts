import assert from "node:assert/strict";
import test from "node:test";
import { EARN_FEE_RESERVE_WEI, pickVaults, positionWei, reviewEarnDeposit, reviewEarnWithdraw, weiFees } from "./earn.ts";
import { showApy } from "./format.ts";
import { weiToDecimal } from "./rates.ts";

const ONE = 10n ** 18n;
const V = "0xaabbef1d3971c710276ed41ec791bbe14cdb8e88";
const VAULTS = [V];

test("only active USDC vaults are offered, best rate first", () => {
  const picked = pickVaults([
    { vaultAddress: "0x1", name: "Low", asset: "USDC", status: "active", currentApy: 0.035, protocol: "MORPHO" },
    { vaultAddress: "0x2", name: "Paused", asset: "USDC", status: "paused", currentApy: 0.5, protocol: "MORPHO" },
    { vaultAddress: "0x3", name: "Euro", asset: "EURC", status: "active", currentApy: 0.5, protocol: "MORPHO" },
    { vaultAddress: "0x4", name: "High", asset: "USDC", status: "active", currentApy: 0.042, protocol: "MORPHO" },
  ]);
  assert.deepEqual(picked.map((v) => v.name), ["High", "Low"]);
  assert.equal(picked[0]!.address, "0x4");
});

test("a yearly rate shows as a percentage; an unknown rate is unknown", () => {
  assert.equal(showApy(0.042), "4.20%");
  assert.equal(showApy(0), "0.00%");
  assert.equal(showApy(null), "unknown");
  assert.equal(showApy(Number.NaN), "unknown");
});

test("earn and borrow fees arrive as wei; they add up exactly, and anything unreadable is unknown", () => {
  assert.equal(weiFees([{ fees: { fee: "27040000000000000" } }, { fees: { fee: "196319240000000000" } }]), 223_359_240_000_000_000n);
  assert.equal(weiFees([]), 0n);
  assert.equal(weiFees(undefined), null);
  assert.equal(weiFees([{ fees: { fee: "0.02" } }]), null);
  assert.equal(weiFees([{ fees: null }]), null);
  assert.equal(weiToDecimal(223_359_240_000_000_000n), "0.22335924");
  assert.equal(weiToDecimal(ONE), "1");
  assert.equal(weiToDecimal(1n), "0.000000000000000001");
});

const dep = { vault: V, vaults: VAULTS, amount: "0.5", balanceWei: 3n * ONE, hourSpentWei: 0n };
const depCode = (over: object) => {
  const r = reviewEarnDeposit({ ...dep, ...over });
  return r.ok ? "OK" : r.code;
};

test("putting money in a vault follows the limits and must use a vault from the kit's own list", () => {
  assert.equal(depCode({}), "OK");
  assert.equal(depCode({ vault: "0x0000000000000000000000000000000000000001" }), "BAD_VAULT");
  assert.equal(depCode({ vault: V.toUpperCase().replace("0X", "0x") }), "OK", "address case does not matter");
  assert.equal(depCode({ amount: "1.000001" }), "BAD_AMOUNT");
  assert.equal(depCode({ balanceWei: null }), "BALANCE_UNKNOWN");
  assert.equal(depCode({ amount: "1", hourSpentWei: 4n * ONE + 1n }), "HOUR_CAP");
});

test("a vault deposit holds back 0.5 USDC for fees (the kit quoted 0.22), or twice the quote if that is more", () => {
  assert.equal(EARN_FEE_RESERVE_WEI, ONE / 2n);
  assert.equal(depCode({ amount: "1", balanceWei: ONE + ONE / 2n - 1n }), "NOT_ENOUGH");
  assert.equal(depCode({ amount: "1", balanceWei: ONE + ONE / 2n }), "OK");
  assert.equal(depCode({ amount: "1", balanceWei: ONE + ONE - 1n, feeWei: ONE / 2n }), "NOT_ENOUGH");
  assert.equal(depCode({ amount: "1", balanceWei: ONE + ONE, feeWei: ONE / 2n }), "OK");
});

const wd = { vault: V, vaults: VAULTS, amount: "0.5", positionWei: ONE, balanceWei: ONE };
const wdCode = (over: object) => {
  const r = reviewEarnWithdraw({ ...wd, ...over });
  return r.ok ? "OK" : r.code;
};

test("taking money out does not count against the limits, but needs a known position and fee money", () => {
  assert.equal(wdCode({}), "OK");
  assert.equal(wdCode({ amount: "50", positionWei: 60n * ONE }), "OK", "more than 1 USDC may come back in one go");
  assert.equal(wdCode({ vault: "0x0000000000000000000000000000000000000001" }), "BAD_VAULT");
  assert.equal(wdCode({ amount: "0" }), "BAD_AMOUNT");
  assert.equal(wdCode({ positionWei: null }), "POSITION_UNKNOWN");
  assert.equal(wdCode({ positionWei: ONE / 2n - 1n }), "MORE_THAN_POSITION");
  assert.equal(wdCode({ balanceWei: null }), "BALANCE_UNKNOWN");
  assert.equal(wdCode({ balanceWei: ONE / 2n - 1n }), "NOT_ENOUGH_FEE");
});

test("no position yet reads as zero only when the kit says exactly that; any other failure is unknown", () => {
  assert.equal(positionWei({ kind: "ok", balance: "1.250000" }), 1_250_000_000_000_000_000n);
  assert.equal(positionWei({ kind: "ok", balance: "0.0998734603257673" }), 99_873_460_325_767_300n);
  assert.equal(positionWei({ kind: "error", name: "EARN_INVALID_INPUT" }), 0n);
  assert.equal(positionWei({ kind: "error", name: "NETWORK_TIMEOUT" }), null);
  assert.equal(positionWei({ kind: "error" }), null);
  assert.equal(positionWei({ kind: "ok", balance: "lots" }), null);
});
