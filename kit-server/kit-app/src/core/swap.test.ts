import assert from "node:assert/strict";
import test from "node:test";
import { classifySwap, RETRY_SLIPPAGE_BPS, reviewSwap, SWAP_FEE_RESERVE_WEI, type SwapInput } from "./swap.ts";

const ONE = 10n ** 18n;
const base: SwapInput = {
  tokenIn: "USDC",
  tokenOut: "EURC",
  amount: "0.5",
  usdcWei: 3n * ONE,
  eurcWei: 3n * ONE,
  hourSpentWei: 0n,
  eurcUsd: "1.0872336732",
};
const code = (over: Partial<SwapInput>) => {
  const r = reviewSwap({ ...base, ...over });
  return r.ok ? "OK" : r.code;
};

test("a good swap passes with the amount, the kit's string and 3% slippage", () => {
  const r = reviewSwap(base);
  assert.ok(r.ok);
  assert.equal(r.wei, ONE / 2n);
  assert.equal(r.kit, "0.500000");
  assert.equal(r.capWei, ONE / 2n);
  assert.equal(r.slippageBps, 300);
});

test("USDC can buy test Bitcoin (cirBTC) for a loan; selling it back is not offered", () => {
  const r = reviewSwap({ ...base, tokenOut: "CIRBTC", amount: "1" });
  assert.ok(r.ok);
  assert.equal(r.tokenOut, "CIRBTC");
  assert.equal(r.capWei, ONE);
  assert.equal(code({ tokenIn: "CIRBTC", tokenOut: "USDC" }), "BAD_PAIR");
  assert.equal(code({ tokenIn: "CIRBTC", tokenOut: "EURC" }), "BAD_PAIR");
  assert.equal(code({ tokenOut: "cirBTC" }), "BAD_PAIR", "only the kit's exact name");
});

test("only USDC to EURC and EURC to USDC are allowed", () => {
  assert.equal(code({ tokenOut: "USDC" }), "BAD_PAIR");
  assert.equal(code({ tokenIn: "NATIVE", tokenOut: "USDC" }), "BAD_PAIR");
  assert.equal(code({ tokenIn: "EURC", tokenOut: "CIRBTC" }), "BAD_PAIR");
  assert.equal(code({ tokenIn: "EURC", tokenOut: "USDC" }), "OK");
});

test("amounts follow the same 1-per-action rule as pay-outs", () => {
  for (const amount of ["abc", "0", "1.000001", "-1", "0.1234567", ""]) assert.equal(code({ amount }), "BAD_AMOUNT", amount);
  assert.equal(code({ amount: "1" }), "OK");
});

test("EURC is counted at its dollar value, rounded up, so 1 EURC (about 1.09 USDC) is over the limit", () => {
  assert.equal(code({ tokenIn: "EURC", tokenOut: "USDC", amount: "1" }), "OVER_CAP");
  const r = reviewSwap({ ...base, tokenIn: "EURC", tokenOut: "USDC", amount: "0.5" });
  assert.ok(r.ok);
  assert.equal(r.capWei, 543_616_836_600_000_000n);
});

test("EURC worth less than a dollar still counts at least one for one", () => {
  const r = reviewSwap({ ...base, tokenIn: "EURC", tokenOut: "USDC", amount: "0.5", eurcUsd: "0.9" });
  assert.ok(r.ok);
  assert.equal(r.capWei, ONE / 2n);
});

test("selling EURC with no known price is refused", () => {
  assert.equal(code({ tokenIn: "EURC", tokenOut: "USDC", eurcUsd: null }), "RATE_UNKNOWN");
  assert.equal(code({ eurcUsd: null }), "OK", "buying EURC with USDC needs no price for the limit");
});

test("slippage is a whole number from 1 to 1000 (10%), never more", () => {
  for (const slippageBps of [0, 1001, 5000, 1.5, -3, Number.NaN]) assert.equal(code({ slippageBps }), "BAD_SLIPPAGE", String(slippageBps));
  assert.equal(code({ slippageBps: 1000 }), "OK");
});

test("an unknown balance blocks the swap", () => {
  assert.equal(code({ usdcWei: null }), "BALANCE_UNKNOWN");
  assert.equal(code({ tokenIn: "EURC", tokenOut: "USDC", eurcWei: null }), "BALANCE_UNKNOWN");
});

test("a swap holds back 0.2 USDC for fees (the kit quoted 0.05 to 0.07 for one swap)", () => {
  assert.equal(SWAP_FEE_RESERVE_WEI, ONE / 5n);
  assert.equal(code({ amount: "1", usdcWei: ONE + SWAP_FEE_RESERVE_WEI - 1n }), "NOT_ENOUGH");
  assert.equal(code({ amount: "1", usdcWei: ONE + SWAP_FEE_RESERVE_WEI }), "OK");
});

test("a fee estimate above half the reserve raises the reserve to twice the estimate", () => {
  const gas = ONE / 4n;
  assert.equal(code({ amount: "1", usdcWei: ONE + 2n * gas - 1n, feeWei: gas }), "NOT_ENOUGH");
  assert.equal(code({ amount: "1", usdcWei: ONE + 2n * gas, feeWei: gas }), "OK");
});

test("selling EURC needs the EURC itself and USDC for the fee", () => {
  const sell = { tokenIn: "EURC", tokenOut: "USDC", amount: "0.5" };
  assert.equal(code({ ...sell, eurcWei: ONE / 2n - 1n }), "NOT_ENOUGH");
  assert.equal(code({ ...sell, eurcWei: ONE / 2n, usdcWei: SWAP_FEE_RESERVE_WEI - 1n }), "NOT_ENOUGH_FEE");
  assert.equal(code({ ...sell, eurcWei: ONE / 2n, usdcWei: SWAP_FEE_RESERVE_WEI }), "OK");
});

test("the hour limit counts the dollar value of this swap", () => {
  assert.equal(code({ amount: "1", hourSpentWei: 4n * ONE }), "OK");
  assert.equal(code({ amount: "1", hourSpentWei: 4n * ONE + 1n }), "HOUR_CAP");
  assert.equal(code({ tokenIn: "EURC", tokenOut: "USDC", amount: "0.5", hourSpentWei: 5n * ONE - ONE / 2n }), "HOUR_CAP");
});

// What a swap attempt means.
const thrown = (over: object) => classifySwap({ kind: "thrown", reason: "x", slippageBps: 300, isRetry: false, ...over });

test("done only with a finished status and a transaction hash", () => {
  const r = classifySwap({ kind: "result", status: "DONE", txHash: "0xaa", amountOut: "0.45", slippageBps: 300, isRetry: false });
  assert.deepEqual(r, { status: "done", txHash: "0xaa", amountOut: "0.45" });
  assert.equal(classifySwap({ kind: "result", status: "DONE", slippageBps: 300, isRetry: false }).status, "checking");
  assert.equal(classifySwap({ kind: "result", status: "PENDING", txHash: "0xaa", slippageBps: 300, isRetry: false }).status, "checking");
});

test("thin liquidity or a missed slippage limit fails cleanly and offers one retry at 10%", () => {
  assert.equal(RETRY_SLIPPAGE_BPS, 1000);
  for (const e of [{ errorType: "LIQUIDITY" }, { errorType: "INPUT", errorName: "INPUT_SLIPPAGE_CONSTRAINT_NOT_MET" }]) {
    const r = thrown(e);
    assert.equal(r.status, "failed");
    assert.equal(r.status === "failed" && r.retryAtBps, 1000);
  }
  const reverted = classifySwap({ kind: "result", status: "FAILED", txHash: "0xaa", slippageBps: 300, isRetry: false });
  assert.equal(reverted.status === "failed" && reverted.retryAtBps, 1000);
});

test("no second retry, and no retry when already at 10%", () => {
  const again = thrown({ errorType: "LIQUIDITY", isRetry: true });
  assert.equal(again.status === "failed" && again.retryAtBps, undefined);
  const top = thrown({ errorType: "LIQUIDITY", slippageBps: 1000 });
  assert.equal(top.status === "failed" && top.retryAtBps, undefined);
});

test("a refusal for another reason fails with no retry offered", () => {
  for (const e of [{ errorType: "INPUT" }, { errorType: "BALANCE" }]) {
    const r = thrown(e);
    assert.equal(r.status, "failed");
    assert.equal(r.status === "failed" && r.retryAtBps, undefined);
  }
});

test("anything unclear is checking, and checking never offers a retry", () => {
  for (const e of [{}, { errorType: "NETWORK" }, { errorType: "RPC" }, { errorType: "ONCHAIN" }, { errorType: "UNKNOWN" }, { errorType: "SERVICE" }]) {
    const r = thrown(e);
    assert.equal(r.status, "checking", JSON.stringify(e));
    assert.ok(!("retryAtBps" in r));
  }
  assert.equal(classifySwap({ kind: "result", status: "FAILED", slippageBps: 300, isRetry: false }).status, "checking");
});
