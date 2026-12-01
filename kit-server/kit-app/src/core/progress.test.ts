import assert from "node:assert/strict";
import test from "node:test";
import { completeStep, failCurrent, mark, startProgress, stepFromEvent } from "./progress.ts";

const states = (p: { steps: { state: string }[] }) => p.steps.map((s) => s.state).join(",");

test("progress starts with every step waiting", () => {
  const p = startProgress([["check", "Checking"], ["send", "Sending"]]);
  assert.equal(states(p), "waiting,waiting");
  assert.equal(p.steps[1]!.label, "Sending");
});

test("starting a step finishes the ones before it; nothing goes backwards", () => {
  let p = startProgress([["a", "A"], ["b", "B"], ["c", "C"]]);
  p = mark(p, "a", "doing");
  assert.equal(states(p), "doing,waiting,waiting");
  p = mark(p, "c", "doing");
  assert.equal(states(p), "done,done,doing");
  p = mark(p, "a", "doing");
  assert.equal(states(p), "done,done,doing");
  p = mark(p, "c", "done");
  assert.equal(states(p), "done,done,done");
});

test("a failure marks that step failed and leaves later steps waiting", () => {
  let p = startProgress([["a", "A"], ["b", "B"], ["c", "C"]]);
  p = mark(p, "b", "failed");
  assert.equal(states(p), "done,failed,waiting");
  p = mark(p, "c", "done");
  assert.equal(states(p), "done,failed,waiting", "nothing moves after a failure");
});

test("an unknown step is ignored", () => {
  const p = startProgress([["a", "A"]]);
  assert.deepEqual(mark(p, "zzz", "done"), p);
});

test("kit event names map to steps; only the name is used, never the event's contents", () => {
  assert.deepEqual(stepFromEvent("unifiedBalance.gateway.deposit.started"), { key: "send", state: "doing" });
  assert.deepEqual(stepFromEvent("unifiedBalance.gateway.deposit.succeeded"), { key: "send", state: "done" });
  assert.deepEqual(stepFromEvent("unifiedBalance.gateway.deposit.failed"), { key: "send", state: "failed" });
  assert.equal(stepFromEvent("unifiedBalance.gateway.getBalances.started"), null);
  assert.equal(stepFromEvent("earn.deposit"), null);
});

test("finishing a step starts the next one", () => {
  let p = startProgress([["a", "A"], ["b", "B"], ["c", "C"]]);
  p = completeStep(p, "a");
  assert.equal(states(p), "done,doing,waiting");
  p = completeStep(p, "c");
  assert.equal(states(p), "done,done,done");
});

test("a failure with no step named fails the step in progress", () => {
  let p = startProgress([["a", "A"], ["b", "B"]]);
  p = completeStep(p, "a");
  p = failCurrent(p);
  assert.equal(states(p), "done,failed");
  assert.equal(states(failCurrent(startProgress([["a", "A"]]))), "failed");
});

test("shared-balance payment and bridge events map to their steps by name only", () => {
  assert.deepEqual(stepFromEvent("unifiedBalance.gateway.spend.step.signBurnIntents"), { key: "sign", state: "done" });
  assert.deepEqual(stepFromEvent("unifiedBalance.gateway.spend.step.mint"), { key: "arrive", state: "done" });
  assert.deepEqual(stepFromEvent("unifiedBalance.gateway.spend.failed"), { key: "*", state: "failed" });
  assert.deepEqual(stepFromEvent("bridge.approve"), { key: "approve", state: "done" });
  assert.deepEqual(stepFromEvent("bridge.burn"), { key: "burn", state: "done" });
  assert.deepEqual(stepFromEvent("bridge.fetchAttestation"), { key: "attest", state: "done" });
  assert.equal(stepFromEvent("bridge.somethingElse"), null);
});

test("a bridge step event that reports an error fails that step instead of finishing it", () => {
  assert.deepEqual(stepFromEvent("bridge.approve:error"), { key: "approve", state: "failed" });
  assert.deepEqual(stepFromEvent("bridge.burn:error"), { key: "burn", state: "failed" });
  assert.equal(stepFromEvent("bridge.nothing:error"), null);
});

test("vault step events carry their state: started, finished or failed; the lookup step is ignored", () => {
  assert.deepEqual(stepFromEvent("earn.approve:pending"), { key: "approve", state: "doing" });
  assert.deepEqual(stepFromEvent("earn.approve:success"), { key: "approve", state: "done" });
  assert.deepEqual(stepFromEvent("earn.deposit.execute:pending"), { key: "send", state: "doing" });
  assert.deepEqual(stepFromEvent("earn.deposit.execute:success"), { key: "send", state: "done" });
  assert.deepEqual(stepFromEvent("earn.withdraw.execute:error"), { key: "send", state: "failed" });
  assert.equal(stepFromEvent("earn.deposit.fetchParams:success"), null);
  assert.equal(stepFromEvent("earn.approve:weird"), null);
});
