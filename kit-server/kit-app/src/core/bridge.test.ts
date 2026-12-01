import assert from "node:assert/strict";
import test from "node:test";
import { bridgeFees, classifyBridge, pickChains, quoteAmount, reviewBridgeIn, reviewBridgeQuote } from "./bridge.ts";

const CHAINS = ["Base_Sepolia", "Ethereum_Sepolia"];

test("chain pickers list testnet EVM chains only, and never Arc itself", () => {
  const picked = pickChains([
    { chain: "Arc_Testnet", name: "Arc Testnet", type: "evm", isTestnet: true },
    { chain: "Base_Sepolia", name: "Base Sepolia", type: "evm", isTestnet: true },
    { chain: "Solana_Devnet", name: "Solana Devnet", type: "solana", isTestnet: true },
    { chain: "Base", name: "Base", type: "evm", isTestnet: false },
    { chain: "Arbitrum_Sepolia", name: "Arbitrum Sepolia", type: "evm", isTestnet: true },
  ]);
  assert.deepEqual(picked, [
    { id: "Arbitrum_Sepolia", name: "Arbitrum Sepolia" },
    { id: "Base_Sepolia", name: "Base Sepolia" },
  ]);
});

test("a quote amount is up to 100 with at most 6 decimals; a quote sends nothing", () => {
  assert.equal(quoteAmount("1.5"), "1.500000");
  assert.equal(quoteAmount("100"), "100.000000");
  for (const bad of ["0", "100.000001", "abc", "-1", "0.1234567", "1e2", ""]) assert.throws(() => quoteAmount(bad), bad);
});

test("bridging is quote-only in both directions, with the reason in plain words", () => {
  const out = reviewBridgeQuote({ direction: "out", chain: "Base_Sepolia", amount: "1.5", chains: CHAINS });
  assert.ok(out.ok);
  assert.equal(out.canSend, false);
  assert.equal(out.from, "Arc_Testnet");
  assert.equal(out.to, "Base_Sepolia");
  assert.match(out.why, /1 USDC/);
  const into = reviewBridgeQuote({ direction: "in", chain: "Ethereum_Sepolia", amount: "1", chains: CHAINS });
  assert.ok(into.ok);
  assert.equal(into.canSend, false);
  assert.equal(into.from, "Ethereum_Sepolia");
  assert.equal(into.to, "Arc_Testnet");
});

test("an unknown chain, direction or amount is refused", () => {
  const code = (over: object) => {
    const r = reviewBridgeQuote({ direction: "in", chain: "Base_Sepolia", amount: "1", chains: CHAINS, ...over });
    return r.ok ? "OK" : r.code;
  };
  assert.equal(code({ chain: "Arc_Testnet" }), "BAD_CHAIN");
  assert.equal(code({ chain: "Base" }), "BAD_CHAIN");
  assert.equal(code({ direction: "sideways" }), "BAD_DIRECTION");
  assert.equal(code({ amount: "500" }), "BAD_AMOUNT");
});

test("fees keep the kit's own text and token; a missing fee is unknown, never zero", () => {
  const fees = bridgeFees({
    gasFees: [
      { name: "Approve", token: "ETH", fees: { fee: "0.000000027429312943" } },
      { name: "Burn", token: "ETH", fees: null },
    ],
    fees: [
      { type: "forwarder", token: "USDC", amount: "0.021696" },
      { type: "provider", token: "USDC", amount: null },
    ],
  });
  assert.deepEqual(fees, [
    { label: "Network fee: approve", token: "ETH", amount: "0.000000027429312943" },
    { label: "Network fee: send", token: "ETH", amount: null },
    { label: "Circle delivery fee", token: "USDC", amount: "0.021696" },
    { label: "Bridge fee", token: "USDC", amount: null },
  ]);
  assert.deepEqual(bridgeFees({}), []);
});

test("bridging in for real follows the limits: 1 USDC each, 5 per hour, a listed chain, never from Arc", () => {
  const code = (over: object) => {
    const r = reviewBridgeIn({ chain: "Ethereum_Sepolia", amount: "0.5", chains: CHAINS, hourSpentWei: 0n, ...over });
    return r.ok ? "OK" : r.code;
  };
  assert.equal(code({}), "OK");
  assert.equal(code({ amount: "1" }), "OK");
  assert.equal(code({ amount: "1.000001" }), "BAD_AMOUNT");
  assert.equal(code({ amount: "50" }), "BAD_AMOUNT");
  assert.equal(code({ chain: "Arc_Testnet" }), "BAD_CHAIN");
  assert.equal(code({ chain: "Solana_Devnet" }), "BAD_CHAIN");
  assert.equal(code({ hourSpentWei: 5n * 10n ** 18n }), "HOUR_CAP");
  const r = reviewBridgeIn({ chain: "Ethereum_Sepolia", amount: "0.5", chains: CHAINS, hourSpentWei: 0n });
  assert.ok(r.ok);
  assert.equal(r.kit, "0.500000");
  assert.equal(r.wei, 5n * 10n ** 17n);
});

test("a bridge is done only when every step succeeded; failed only when nothing left the wallet; else checking", () => {
  const ok = { name: "burn", state: "success", txHash: "0xaa", explorerUrl: "u" };
  assert.deepEqual(classifyBridge({ kind: "result", state: "success", steps: [ok] }), { status: "done", txHash: "0xaa", explorerUrl: "u" });
  assert.equal(classifyBridge({ kind: "result", state: "success", steps: [] }).status, "checking");
  assert.equal(classifyBridge({ kind: "result", state: "error", steps: [ok, { name: "mint", state: "error" }] }).status, "checking");
  assert.equal(classifyBridge({ kind: "result", state: "error", steps: [{ name: "approve", state: "error" }] }).status, "failed");
  assert.equal(classifyBridge({ kind: "result", state: "pending", steps: [ok] }).status, "checking");
  // The send step failed with no transaction to look at: that is not proof nothing went out.
  const approved = { name: "approve", state: "success", txHash: "0xbb" };
  assert.equal(classifyBridge({ kind: "result", state: "error", steps: [approved, { name: "burn", state: "error" }] }).status, "checking");
  assert.equal(classifyBridge({ kind: "result", state: "error", steps: [approved] }).status, "checking");
  assert.equal(classifyBridge({ kind: "result", state: "error", steps: [] }).status, "checking");
  assert.equal(classifyBridge({ kind: "thrown", reason: "x", refusedBeforeSending: true }).status, "failed");
  assert.equal(classifyBridge({ kind: "thrown", reason: "x", refusedBeforeSending: false }).status, "checking");
});
