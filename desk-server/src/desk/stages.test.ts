import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CIRCLE_SIGN_SAY,
  STAGE_META,
  focusStage,
  lastSaid,
  short,
  stageSay,
  stageStates,
  type TraceStep,
} from "./stages.ts";

const step = (stage: TraceStep["stage"], level: TraceStep["level"]): TraceStep => ({
  at: "2026-11-14T00:00:00.000Z",
  level,
  stage,
  title: stage,
  detail: "",
});

test("nothing is lit before the server speaks", () => {
  const idle = stageStates([], false);
  assert.ok(Object.values(idle).every((s) => s === "idle"));
  assert.equal(focusStage(idle), null);
  assert.equal(stageStates([], true).notice, "now");
});

test("the working stage is one past the last one the server finished", () => {
  const s = stageStates([step("notice", "ok"), step("policy", "ok")], true);
  assert.equal(s.policy, "ok");
  assert.equal(s.chain, "now");
  assert.equal(s.balance, "idle");
  assert.equal(focusStage(s), "chain");
});

test("a refusal stops where the server stopped and lights nothing after it", () => {
  const s = stageStates(
    [step("notice", "ok"), step("policy", "ok"), step("chain", "ok"), step("balance", "fail")],
    false,
  );
  assert.equal(s.balance, "fail");
  assert.equal(s.simulate, "idle");
  assert.equal(s.sign, "idle");
  assert.equal(focusStage(s), "balance");
});

test("proof stays in progress until the run ends", () => {
  const steps = [step("sign", "ok"), step("block", "ok"), step("proof", "ok")];
  assert.equal(stageStates(steps, true).proof, "now");
  assert.equal(stageStates(steps, false).proof, "ok");
});

test("a failed check keeps the stage failed even if later checks pass", () => {
  const s = stageStates([step("proof", "fail"), step("proof", "ok")], false);
  assert.equal(s.proof, "fail");
});

test("helpers", () => {
  assert.equal(lastSaid([step("sign", "info"), step("sign", "ok")], "sign")?.level, "ok");
  assert.equal(short("0x1234567890abcdef", 6, 4), "0x1234…cdef");
  assert.equal(short(null), "—");
});

test("the Sign sentence tells the truth about who signs", () => {
  const sign = STAGE_META.find((s) => s.id === "sign")!;
  assert.match(stageSay(sign, "local"), /bytes are sealed/);
  assert.equal(stageSay(sign, "circle"), CIRCLE_SIGN_SAY);
  assert.doesNotMatch(stageSay(sign, "circle"), /bytes are sealed/);
  const block = STAGE_META.find((s) => s.id === "block")!;
  assert.equal(stageSay(block, "circle"), block.say);
});
