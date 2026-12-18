import assert from "node:assert/strict";
import test from "node:test";
import { isAddress } from "viem";
import { ARC_CONTRACTS, agentNumber, ownNode, WAITING } from "./arc.ts";

test("every Arc contract the app shows has a real address, a plain name and says what the app does with it", () => {
  assert.ok(ARC_CONTRACTS.length >= 6);
  for (const c of ARC_CONTRACTS) {
    assert.ok(isAddress(c.address), c.name);
    assert.ok(c.name.length > 3 && c.use.length > 10);
    assert.ok(["pays", "reads", "shown"].includes(c.how), "how the app touches it is stated");
  }
  assert.deepEqual(ARC_CONTRACTS.filter((c) => c.how === "pays").map((c) => c.name), ["Batch payments", "AI agent jobs (escrow)"], "the app sends money through exactly these two");
  assert.equal(new Set(ARC_CONTRACTS.map((c) => c.address.toLowerCase())).size, ARC_CONTRACTS.length);
});

test("an agent number must be a plain whole number", () => {
  assert.equal(agentNumber(" 42 "), 42n);
  assert.equal(agentNumber("0"), 0n);
  for (const bad of ["", "-1", "1.5", "abc", "0x10", "9".repeat(40)]) assert.equal(agentNumber(bad), null, bad);
});

test("the owner's own node is used only when it is a proper https address", () => {
  assert.equal(ownNode("https://my-node.example.com/rpc"), "https://my-node.example.com/rpc");
  assert.equal(ownNode(" https://a.example "), "https://a.example");
  for (const bad of [undefined, "", "http://plain.example", "ftp://x", "not a url", "https://"]) assert.equal(ownNode(bad), null, String(bad));
});

test("what is not switched on says plainly what it waits for", () => {
  assert.ok(!WAITING.some((w) => /oracle/i.test(w.title)), "oracle prices are switched on");
  assert.ok(WAITING.length >= 2);
  for (const w of WAITING) assert.ok(w.title && w.what.length > 20 && w.needs.length > 10);
});
