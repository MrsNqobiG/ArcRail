/**
 * A daily close run seconds after a payout must not report a false mismatch: the payout's network fee is only
 * known once the wallet sync has seen the transaction (it trails the chain tip by a few blocks).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { emptyBooks, payoutsAwaitingGas, type Books } from "./books.ts";

const books = (): Books => emptyBooks("0x" + "2".repeat(40));

test("payoutsAwaitingGas: settled payouts and batches whose network fee the sync has not recorded yet", () => {
  const b = books();
  assert.equal(payoutsAwaitingGas(b), 0);
  b.settlements = [
    { id: "s1", status: "settled", txHash: "0xa", fee: "1", net: "1", gross: "2", receiptTx: "0x1", queuedAt: "" },
    { id: "s2", status: "settled", txHash: "0xb", gas: "5", fee: "1", net: "1", gross: "2", receiptTx: "0x2", queuedAt: "" },
    { id: "s3", status: "queued", fee: "1", net: "1", gross: "2", receiptTx: "0x3", queuedAt: "" },
    { id: "s4", status: "settled", txHash: "0xc", batchId: "b1", fee: "1", net: "1", gross: "2", receiptTx: "0x4", queuedAt: "" },
  ] as Books["settlements"];
  b.batches = [
    { id: "b1", status: "settled", txHash: "0xc", net: "1", settlementIds: ["s4"], openedAt: "" },
    { id: "b2", status: "settled", txHash: "0xd", gas: "7", net: "1", settlementIds: [], openedAt: "" },
  ] as Books["batches"];
  // s1 (paid on its own, fee unknown) and b1 (batch, fee unknown). s4 is covered by its batch; s2 and b2 are known.
  assert.equal(payoutsAwaitingGas(b), 2);
});
