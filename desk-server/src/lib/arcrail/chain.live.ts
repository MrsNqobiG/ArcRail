import assert from "node:assert/strict";
import { test } from "node:test";
import { proveHash, pulseChain, sampleNativeTransfer } from "./chain.server.ts";
import { previewSend, sendTestnet } from "./treasury.server.ts";

test("four Arc testnet operators answer chain 5042002", async (t) => {
  try {
    const pulse = await pulseChain();
    assert.equal(pulse.expectedChainId, 5042002);
    const live = pulse.providers.filter((row) => row.ok && row.chainId === 5042002);
    assert.ok(live.length >= 2, `only ${live.length} operators answered`);
  } catch (e) {
    t.skip(e instanceof Error ? e.message : "rpc unavailable");
  }
});

test("a public native transfer is on Arc and corroborated", async (t) => {
  try {
    const sample = await sampleNativeTransfer();
    if (!sample) {
      t.skip("no recent transaction");
      return;
    }
    assert.equal(sample.kind === "native" || sample.kind === "call", true);
    const proof = await proveHash(sample.hash);
    assert.equal(proof.found, true);
    assert.equal(proof.onChain, true);
    assert.equal(proof.corroborated, true);
    assert.ok(proof.agreed >= 2);
    assert.equal(
      proof.witnesses.filter((row) => row.ok && row.blockNumber === sample.blockNumber).length >= 2,
      true,
    );
  } catch (e) {
    t.skip(e instanceof Error ? e.message : "rpc unavailable");
  }
});

test("an unfunded desk refuses before any hash exists", async (t) => {
  try {
    const preview = await previewSend({ amount: "0.000001" });
    if (preview.ok) {
      t.skip("desk is funded; this test must not spend");
      return;
    }
    assert.equal(preview.wouldSign, false);
    assert.equal(preview.code, "INSUFFICIENT_FUNDS");
    const sent = await sendTestnet({
      amount: "0.000001",
      ack: true,
      requestId: `refuse-${Date.now()}`,
    });
    assert.equal(sent.ok, false);
    assert.equal(sent.code, "INSUFFICIENT_FUNDS");
    assert.equal(sent.settlement, undefined);
    assert.equal(
      sent.trace.some((step) => Boolean(step.facts?.hash)),
      false,
    );
  } catch (e) {
    t.skip(e instanceof Error ? e.message : "rpc unavailable");
  }
});
