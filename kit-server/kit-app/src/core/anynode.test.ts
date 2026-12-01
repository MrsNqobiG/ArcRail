/** A read that one node refuses (dRPC's free plan caps log searches at 100 blocks) is answered by the next node. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { firstAnswer } from "./anynode.ts";

test("firstAnswer: a node that refuses is skipped; the first answer wins", async () => {
  const asked: string[] = [];
  const node = (name: string, ok: boolean) => async () => { asked.push(name); if (!ok) throw new Error(`${name}: ranges over 100 blocks are not supported on free plan`); return name; };
  assert.equal(await firstAnswer([node("arc", false), node("drpc", false), node("blockdaemon", true), node("quicknode", true)]), "blockdaemon");
  assert.deepEqual(asked, ["arc", "drpc", "blockdaemon"]);
});

test("firstAnswer: when every node refuses, it throws, so the caller still refuses to send", async () => {
  await assert.rejects(firstAnswer([async () => { throw new Error("a"); }, async () => { throw new Error("b"); }]), /No Arc node answered/);
  await assert.rejects(firstAnswer([]), /No Arc node answered/);
});

test("firstAnswer: an empty result is an answer, not a failure", async () => {
  assert.deepEqual(await firstAnswer([async () => [] as number[], async () => [1]]), []);
});
