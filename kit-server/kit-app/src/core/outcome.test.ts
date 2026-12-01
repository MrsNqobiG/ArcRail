import assert from "node:assert/strict";
import test from "node:test";
import { memoIdFrom } from "../shared/desk.ts";
import { classifySend, memoText, type Attempt } from "./outcome.ts";

const step = (over: Partial<Extract<Attempt, { kind: "step" }>>) =>
  classifySend({ kind: "step", state: "success", refusedBeforeSending: false, ...over });

test("sent needs a success and a transaction hash", () => {
  assert.deepEqual(step({ txHash: "0xaa", explorerUrl: "https://x/tx/0xaa" }), {
    status: "sent",
    txHash: "0xaa",
    explorerUrl: "https://x/tx/0xaa",
  });
  assert.equal(step({}).status, "checking");
});

test("an error with a hash reverted on chain: failed, with the link", () => {
  assert.deepEqual(step({ state: "error", txHash: "0xbb", reason: "reverted" }), {
    status: "failed",
    reason: "reverted",
    txHash: "0xbb",
  });
});

test("an error with no hash is not proof that nothing went out: checking", () => {
  assert.equal(step({ state: "error", reason: "timeout" }).status, "checking");
});

test("refused before sending (bad input or balance) is failed, as a step or a throw", () => {
  assert.equal(step({ state: "error", refusedBeforeSending: true }).status, "failed");
  assert.deepEqual(classifySend({ kind: "thrown", reason: "Insufficient balance", refusedBeforeSending: true }), {
    status: "failed",
    reason: "Insufficient balance",
  });
});

test("pending, noop and an unknown throw are all checking, never failed and never sent", () => {
  const pending = step({ state: "pending", txHash: "0xcc" });
  assert.equal(pending.status, "checking");
  assert.equal(pending.txHash, "0xcc");
  assert.equal(step({ state: "noop" }).status, "checking");
  assert.equal(
    classifySend({ kind: "thrown", reason: "socket hang up", refusedBeforeSending: false }).status,
    "checking",
  );
});

test("a memo id reads back as the reference the request was given", () => {
  assert.equal(memoText(memoIdFrom("KIT-1qaxfncmbq")), "KIT-1qaxfncmbq");
});
