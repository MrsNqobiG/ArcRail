import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { sameReceipt, summariseWitnesses } from "./witness.ts";

const body = {
  ok: true,
  status: "success",
  blockNumber: "10",
  from: "0xabc",
  to: "0xdef",
  value: "1000",
};

describe("receipt equality", () => {
  const left = {
    status: "success",
    blockNumber: "10",
    from: "0xAbC",
    to: "0xDeF",
    value: "1000",
    chainId: 5042002,
  };

  it("matches the same transfer across case and wei encoding", () => {
    assert.equal(
      sameReceipt(left, { ...left, from: "0xabc", value: "0x3e8", chainId: null }),
      true,
    );
  });

  it("rejects a different value, block, or chain", () => {
    assert.equal(sameReceipt(left, { ...left, value: "1001" }), false);
    assert.equal(sameReceipt(left, { ...left, blockNumber: "11" }), false);
    assert.equal(sameReceipt(left, { ...left, chainId: 5042 }), false);
  });
});

describe("witness agreement", () => {
  it("does not call a single source corroborated", () => {
    const s = summariseWitnesses([body]);
    assert.equal(s.included, true);
    assert.equal(s.corroborated, false);
    assert.equal(s.agreed, 1);
  });

  it("corroborates two identical receipts and ignores case on addresses", () => {
    const s = summariseWitnesses([body, { ...body, from: "0xABC", to: "0xDEF" }, { ok: false }]);
    assert.equal(s.corroborated, true);
    assert.equal(s.agreed, 2);
    assert.equal(s.blockNumber, "10");
  });

  it("treats hex wei and decimal wei as the same receipt", () => {
    const s = summariseWitnesses([body, { ...body, value: "0x3e8" }]);
    assert.equal(s.corroborated, true);
    assert.equal(s.agreed, 2);
    assert.equal(s.value, "1000");
  });

  it("does not corroborate witnesses that disagree on value", () => {
    const s = summariseWitnesses([body, { ...body, value: "999" }]);
    assert.equal(s.included, true);
    assert.equal(s.corroborated, false);
    assert.equal(s.agreed, 1);
  });

  it("ignores pending rows with no block", () => {
    const s = summariseWitnesses([{ ok: true, status: "pending" }]);
    assert.equal(s.included, false);
    assert.equal(s.corroborated, false);
  });
});
