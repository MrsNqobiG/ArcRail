import assert from "node:assert/strict";
import test from "node:test";
import { beginAction, finishAction, resumeAction } from "./activity.ts";
import { emptyState } from "./state.ts";

const NOW = 1_800_000_000_000;
const swap = { id: "s1", kind: "swap" as const, wei: 5n, capWei: 5n, tokenIn: "USDC", tokenOut: "EURC", slippageBps: 300, now: NOW };

test("an action is saved as running before anything is sent, and the same id is refused twice", () => {
  const s = beginAction(emptyState(), swap);
  assert.equal(s.actions[0]!.status, "running");
  assert.equal(s.actions[0]!.wei, "5");
  assert.throws(() => beginAction(s, swap), /already started/);
});

test("an action finishes once", () => {
  let s = beginAction(emptyState(), swap);
  s = finishAction(s, "s1", { status: "done", txHash: "0xaa", amountOut: "0.45" });
  assert.equal(s.actions[0]!.status, "done");
  assert.equal(s.actions[0]!.amountOut, "0.45");
  assert.throws(() => finishAction(s, "s1", { status: "failed", reason: "x" }), /already finished/);
  assert.throws(() => finishAction(s, "nope", { status: "failed", reason: "x" }), /No action/);
});

test("a retry is allowed once, only for a failed swap that offered it, and only at the offered slippage", () => {
  let s = beginAction(emptyState(), swap);
  assert.throws(() => beginAction(s, { ...swap, id: "s2", retryOf: "s1", slippageBps: 1000 }), /still running/);
  s = finishAction(s, "s1", { status: "failed", reason: "thin", retryAtBps: 1000 });
  assert.throws(() => beginAction(s, { ...swap, id: "s2", retryOf: "nope", slippageBps: 1000 }), /cannot be retried/);
  assert.throws(() => beginAction(s, { ...swap, id: "s2", retryOf: "s1", slippageBps: 900 }), /cannot be retried/);
  assert.throws(() => beginAction(s, { ...swap, id: "s2", retryOf: "s1", slippageBps: 1000, wei: 6n }), /cannot be retried/);
  s = beginAction(s, { ...swap, id: "s2", retryOf: "s1", slippageBps: 1000 });
  s = finishAction(s, "s2", { status: "failed", reason: "thin again" });
  assert.throws(() => beginAction(s, { ...swap, id: "s3", retryOf: "s1", slippageBps: 1000 }), /cannot be retried/);
});

test("a checking swap can never be retried", () => {
  let s = beginAction(emptyState(), swap);
  s = finishAction(s, "s1", { status: "checking", reason: "unclear" });
  assert.throws(() => beginAction(s, { ...swap, id: "s2", retryOf: "s1", slippageBps: 1000 }), /cannot be retried/);
});

test("only one money action runs at a time", () => {
  const s = beginAction(emptyState(), swap);
  assert.throws(() => beginAction(s, { ...swap, id: "d1", kind: "deposit" }), /still running/);
});

test("an action left running by a crash stops blocking after 10 minutes", () => {
  const s = beginAction(emptyState(), swap);
  const later = beginAction(s, { ...swap, id: "d1", kind: "deposit", now: NOW + 10 * 60_000 });
  assert.equal(later.actions.length, 2);
});

test("a checking action can be resumed once, by hand, and never a swap or a pay-out", () => {
  const bridge = { id: "b1", kind: "bridge-in" as const, wei: 5n, capWei: 5n, now: NOW };
  let s = beginAction(emptyState(), bridge);
  assert.throws(() => resumeAction(s, "b1", NOW), /cannot be resumed/);
  s = finishAction(s, "b1", { status: "checking", reason: "stopped" });
  s = resumeAction(s, "b1", NOW + 1);
  assert.equal(s.actions[0]!.status, "running");
  assert.equal(s.actions[0]!.resumed, true);
  s = finishAction(s, "b1", { status: "checking", reason: "stopped again" });
  assert.throws(() => resumeAction(s, "b1", NOW + 2), /cannot be resumed/);
  let t = beginAction(emptyState(), swap);
  t = finishAction(t, "s1", { status: "checking", reason: "unclear" });
  assert.throws(() => resumeAction(t, "s1", NOW), /cannot be resumed/);
  assert.throws(() => resumeAction(t, "nope", NOW), /cannot be resumed/);
});
