/** Small payouts are batched (user: "Batch small payouts"); which ones is decided by settlerules (gas vs fee). */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  approveSales, balance, batchShare, beginBatch, createIntentCovering, createSales, dueBatches, emptyBooks, enableSettlement, nextBatchRequestId,
  observe, payoutGas, reconcile, recordBatch, refuseBatch, type Books,
} from "./books.ts";
import { paymentPipeline } from "./pipeline.ts";
import { usdc, w } from "./money.ts";

const COLLECTION = "0x00000000000000000000000000000000000c0111";
const MERCHANT = "0x00000000000000000000000000000000000d0222";
const PAYER = "0x1111111111111111111111111111111111111111";
const T0 = Date.parse("2026-11-28T10:00:00Z");
const at = (min: number) => new Date(T0 + min * 60_000);
let n = 7700;
const tx = () => `0x${(++n).toString(16).padStart(64, "0")}`;
const balanced = (b: Books) => assert.equal(b.entries.reduce((s, e) => s + w(e.amount), 0n), 0n);

function books() {
  const b = emptyBooks(COLLECTION);
  enableSettlement(b, MERCHANT);
  b.settlement!.gasQuote = { perGas: "285714285714", source: "circle", at: "" }; // gas 0.006: everything under the 1 USDC cap batches
  b.risk.reviewAbove = usdc("5").toString(); b.risk.blockAbove = usdc("5").toString(); b.risk.velocityCount = 100; // risk is not under test
  b.contacts.push({ id: "c1", name: "Café", kind: "customer" });
  return b;
}
function pay(b: Books, unit: string, when: Date) {
  const inv = createSales(b, { kind: "invoice", contactId: "c1", dueDate: "2099-01-01", lines: [{ description: "Item", qty: 1, unit: usdc(unit).toString(), vatBp: 0, account: "4000" }] });
  approveSales(b, inv.id);
  const i = createIntentCovering(b, w(inv.total), inv.number, inv.id, 3600, when);
  const h = tx();
  observe(b, { txHash: h, block: n, from: PAYER, to: COLLECTION, amount: i.amount, at: when.toISOString(), direction: "in" });
  reconcile(b, when);
  return b.settlements!.find((s) => s.receiptTx === h)!;
}

test("defaults: every 15 minutes", () => {
  assert.equal(books().settlement!.batchIntervalSec, 900);
});

test("a batch never exceeds the 1 USDC per-transfer cap: a payment that would push it over starts a new batch", () => {
  const b = books();
  const s1 = pay(b, "0.70", at(0));
  const s2 = pay(b, "0.70", at(1));
  assert.notEqual(s1.batchId, s2.batchId);
  const first = b.batches!.find((x) => x.id === s1.batchId)!;
  assert.ok(w(first.net) <= usdc("1"));
  assert.equal(first.sealed, true, "the full batch is sealed and due now");
  assert.deepEqual(dueBatches(b, at(1)).map((x) => x.id), [first.id]);
});

test("one transfer per batch: write-ahead, never twice, each payment's share posted Dr 1020 / Cr 1000", () => {
  const b = books();
  const s1 = pay(b, "0.10", at(0));
  const s2 = pay(b, "0.20", at(1));
  const batch = b.batches![0]!;
  beginBatch(b, batch.id, nextBatchRequestId(batch), at(16));
  assert.equal(batch.status, "sending");
  assert.equal(batch.requestId, `batch-${batch.id}`);
  assert.throws(() => beginBatch(b, batch.id, nextBatchRequestId(batch)), /sending/);
  assert.equal(balance(b, "1020"), 0n, "nothing booked until the engine confirms");
  const out = tx();
  recordBatch(b, batch.id, out, at(16));
  assert.equal(batch.status, "settled");
  for (const s of [s1, s2]) { assert.equal(s.status, "settled"); assert.equal(s.txHash, out); }
  assert.equal(balance(b, "1020"), w(s1.net) + w(s2.net));
  assert.throws(() => recordBatch(b, batch.id, tx()), /already/);
  balanced(b);
});

test("a refused batch stays open with its reason; after a dropped send the next id has an attempt suffix", () => {
  const b = books();
  pay(b, "0.10", at(0));
  const batch = b.batches![0]!;
  beginBatch(b, batch.id, nextBatchRequestId(batch), at(16));
  refuseBatch(b, batch.id, "Hourly cap reached.");
  assert.equal(batch.status, "open");
  assert.equal(batch.reason, "Hourly cap reached.");
  assert.equal(nextBatchRequestId(batch), `batch-${batch.id}`);
  beginBatch(b, batch.id, nextBatchRequestId(batch), at(17));
  refuseBatch(b, batch.id, "dropped", true);
  assert.equal(nextBatchRequestId(batch), `batch-${batch.id}-r1`);
});

test("chain sync: the batch transfer is one expected outbound; its gas is ArcRail's", () => {
  const b = books();
  pay(b, "0.10", at(0));
  pay(b, "0.20", at(1));
  const batch = b.batches![0]!;
  const out = tx();
  recordBatch(b, batch.id, out, at(16));
  observe(b, { txHash: out, block: n, from: COLLECTION, to: MERCHANT, amount: batch.net, at: at(16).toISOString(), direction: "out", gas: usdc("0.0095").toString() });
  reconcile(b, at(16));
  const o = b.observed.find((x) => x.txHash === out)!;
  assert.equal(o.outcome, "outbound");
  assert.match(o.rule!, /batch payout of 2 payments/);
  assert.equal(b.exceptions.length, 0);
  assert.equal(payoutGas(b), usdc("0.0095"));
  assert.equal(balance(b, "6100"), 0n);
  balanced(b);
});

test("a batch cut off after signing is settled by its arrival on chain", () => {
  const b = books();
  pay(b, "0.10", at(0));
  const batch = b.batches![0]!;
  beginBatch(b, batch.id, nextBatchRequestId(batch), at(16));
  const out = tx();
  observe(b, { txHash: out, block: n, from: COLLECTION, to: MERCHANT, amount: batch.net, at: at(16).toISOString(), direction: "out", gas: "1" });
  reconcile(b, at(16));
  assert.equal(batch.status, "settled");
  assert.equal(batch.txHash, out);
});

test("the statement shows each payment's share of its batch; the tracker says it is batched", () => {
  const b = books();
  const s1 = pay(b, "0.10", at(0));
  const s2 = pay(b, "0.30", at(1));
  const share = batchShare(b, s1);
  assert.equal(share!.batchNet, w(s1.net) + w(s2.net));
  assert.equal(share!.share, w(s1.net));
  assert.equal(share!.payments, 2);
  const row = paymentPipeline(b, at(2)).find((r) => r.id === s1.intentId)!;
  assert.ok(row.flags.some((f) => f.kind === "payout_batched"), JSON.stringify(row.flags));
  assert.match(row.status, /batch/i);
});
