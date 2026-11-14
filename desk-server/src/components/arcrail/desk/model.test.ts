import assert from "node:assert/strict";
import { test } from "node:test";
import { applyStep, elapsed, emptyStages, foldFacts, short, type TraceStep } from "./model.ts";

const at = (ms: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, 0, ms)).toISOString();
const step = (
  stage: TraceStep["stage"],
  level: TraceStep["level"],
  ms: number,
  facts?: Record<string, string>,
): TraceStep => ({
  at: at(ms),
  level,
  stage,
  title: `${stage}`,
  detail: `${stage} ${level}`,
  facts,
});

test("stages wait until the server reports them", () => {
  const stages = emptyStages();
  assert.equal(
    Object.values(stages).every((s) => s.level === "wait"),
    true,
  );
});

test("an info step runs a stage and the next stage closes it as passed", () => {
  let stages = applyStep(emptyStages(), step("screen", "info", 0));
  assert.equal(stages.screen.level, "run");
  stages = applyStep(stages, step("pin", "ok", 100));
  assert.equal(stages.screen.level, "ok");
  assert.equal(stages.pin.level, "ok");
  assert.equal(stages.funds.level, "wait");
});

test("a failed stage stays failed and later stages never start", () => {
  let stages = applyStep(emptyStages(), step("funds", "fail", 0));
  stages = applyStep(stages, step("funds", "ok", 50));
  assert.equal(stages.funds.level, "fail");
  assert.equal(stages.broadcast.level, "wait");
  assert.equal(stages.corroborate.level, "wait");
});

test("a passed stage is not downgraded by a later info step", () => {
  let stages = applyStep(emptyStages(), step("broadcast", "ok", 0));
  stages = applyStep(stages, step("broadcast", "info", 10));
  assert.equal(stages.broadcast.level, "ok");
  assert.equal(stages.broadcast.startedAt, at(0));
  assert.equal(stages.broadcast.updatedAt, at(10));
});

test("an unknown stage falls back to the policy screen", () => {
  const stages = applyStep(emptyStages(), { at: at(0), level: "ok", title: "x", detail: "y" });
  assert.equal(stages.screen.level, "ok");
});

test("facts fold with the latest server value winning, and nothing is invented", () => {
  const facts = foldFacts([
    step("pin", "ok", 0, { chainId: "5042002" }),
    step("include", "ok", 1, { block: "1" }),
    step("include", "ok", 2, { block: "2" }),
  ]);
  assert.deepEqual(facts, { chainId: "5042002", block: "2" });
  assert.equal(foldFacts([]).hash, undefined);
});

test("formatting helpers", () => {
  assert.equal(short("0x1234567890abcdef"), "0x1234…cdef");
  assert.equal(short(null), "—");
  assert.equal(elapsed(at(0), at(250)), "250 ms");
  assert.equal(elapsed(at(0), at(2500)), "2.5 s");
  assert.equal(elapsed(undefined, at(1)), "");
});

test("the current stage is the failure, else the running one, else the last passed", async () => {
  const { currentStage } = await import("./model.ts");
  assert.equal(currentStage(emptyStages()), null);
  let stages = applyStep(emptyStages(), step("notice", "ok", 0));
  assert.equal(currentStage(stages), "notice");
  stages = applyStep(stages, step("pin", "info", 1));
  assert.equal(currentStage(stages), "pin");
  stages = applyStep(stages, step("funds", "fail", 2));
  assert.equal(currentStage(stages), "funds");
});
