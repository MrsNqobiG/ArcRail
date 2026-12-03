/** A read one node refuses (dRPC's free plan caps log searches at 100 blocks) is answered by the next node. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { firstAnswer } from "./anynode.ts";

test("firstAnswer: a refusing node is skipped and the first answer wins", async () => {
  const asked: string[] = [];
  const node = (n: string, ok: boolean) => async () => { asked.push(n); if (!ok) throw new Error(`${n}: ranges over 100 blocks are not supported on free plan`); return n; };
  assert.equal(await firstAnswer([node("arc", false), node("drpc", false), node("blockdaemon", true), node("quicknode", true)]), "blockdaemon");
  assert.deepEqual(asked, ["arc", "drpc", "blockdaemon"]);
});

test("firstAnswer: every node refusing still throws, so a caller that must fail closed does", async () => {
  await assert.rejects(firstAnswer([async () => { throw new Error("a"); }]), /No Arc node answered/);
  await assert.rejects(firstAnswer([]), /No Arc node answered/);
});
