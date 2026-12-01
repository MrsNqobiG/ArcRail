import assert from "node:assert/strict";
import test from "node:test";
import { decodeFunctionData, erc20Abi } from "viem";
import { BATCH_ABI, BATCH_CONTRACT, batchCall } from "./batch.ts";
import { USDC_ERC20 } from "../shared/desk.ts";

const A = "0x2222222222222222222222222222222222222222";
const B = "0x3333333333333333333333333333333333333333";
const ONE = 10n ** 18n;

test("a batch is one call to Arc's batch contract: a plain USDC transfer per payee, all or nothing", () => {
  const call = batchCall([
    { to: A, wei: ONE / 2n },
    { to: B, wei: ONE / 100n },
  ]);
  assert.equal(call.to, BATCH_CONTRACT);
  const outer = decodeFunctionData({ abi: BATCH_ABI, data: call.data });
  assert.equal(outer.functionName, "aggregate3");
  const calls = outer.args[0];
  assert.equal(calls.length, 2);
  for (const c of calls) {
    assert.equal(c.target.toLowerCase(), USDC_ERC20.toLowerCase(), "only USDC is ever called");
    assert.equal(c.allowFailure, false, "one failure undoes them all");
  }
  const first = decodeFunctionData({ abi: erc20Abi, data: calls[0]!.callData });
  assert.equal(first.functionName, "transfer");
  assert.deepEqual(first.args, [A, 500_000n], "amounts are in USDC's 6-decimal units");
  assert.deepEqual(decodeFunctionData({ abi: erc20Abi, data: calls[1]!.callData }).args, [B, 10_000n]);
});

test("a batch is refused when it is empty, too long, has a bad address, or an amount finer than USDC allows", () => {
  assert.throws(() => batchCall([]), /at least two/);
  assert.throws(() => batchCall([{ to: A, wei: ONE }]), /at least two/);
  assert.throws(() => batchCall(Array.from({ length: 21 }, () => ({ to: A, wei: ONE / 100n }))), /at most 20/);
  assert.throws(() => batchCall([{ to: "0x12", wei: ONE }, { to: B, wei: ONE }]), /address/);
  assert.throws(() => batchCall([{ to: A, wei: 5n }, { to: B, wei: ONE }]), /amount/);
  assert.throws(() => batchCall([{ to: A, wei: 0n }, { to: B, wei: ONE }]), /amount/);
});
