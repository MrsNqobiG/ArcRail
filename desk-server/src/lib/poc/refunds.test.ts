import assert from "node:assert/strict";
import { test } from "node:test";
import {
  approveSales, balance, beginRefund, createIntent, createSales, emptyBooks, enableSettlement, markDuplicatePayout, markRefundRefused,
  nextRefundRequestId, observe, reconcile, recordRefund, recordSettlement, refundStep, type Books,
} from "./books.ts";
import { usdc, w } from "./money.ts";

const WALLET = "0x00000000000000000000000000000000000c0111";
const MERCHANT = "0x00000000000000000000000000000000000d0222";
const PAYER = "0x1111111111111111111111111111111111111111";
let n = 5000;
const tx = () => `0x${(++n).toString(16).padStart(64, "0")}`;
const balanced = (b: Books) => assert.equal(b.entries.reduce((s, e) => s + w(e.amount), 0n), 0n);

/** A paid invoice whose payout went out twice: one recorded, one left as an unexplained outbound exception. */
function doublePaid() {
  const b = emptyBooks(WALLET);
  enableSettlement(b, MERCHANT);
  b.contacts.push({ id: "c1", name: "Café", kind: "customer" });
  const inv = createSales(b, { kind: "invoice", contactId: "c1", dueDate: "2099-01-01", lines: [{ description: "Latte", qty: 1, unit: usdc("0.08").toString(), vatBp: 1500, account: "4000" }] });
  approveSales(b, inv.id);
  const intent = createIntent(b, usdc("0.09"), inv.number, inv.id);
  observe(b, { txHash: tx(), block: n, from: PAYER, to: WALLET, amount: intent.amount, at: "2026-11-27T15:05:00Z", direction: "in" });
  reconcile(b);
  const st = b.settlements![0]!;
  const extra = tx();
  // The first send's record was lost, so sync saw it with no payout in flight: an unexplained outbound.
  observe(b, { txHash: extra, block: n, from: WALLET, to: MERCHANT, amount: st.net, at: "2026-11-27T15:05:10Z", direction: "out", gas: "420000000000000" });
  reconcile(b);
  recordSettlement(b, st.id, tx(), new Date("2026-11-27T15:06:34Z"));
  const exc = b.exceptions.find((e) => e.txHash === extra)!;
  return { b, st, extra, exc };
}

test("marking an outbound exception as a duplicate payout moves it out of suspense and opens a refund", () => {
  const { b, st, extra, exc } = doublePaid();
  const r = markDuplicatePayout(b, exc.id);
  assert.equal(r.duplicateTx, extra);
  assert.equal(r.settlementId, st.id);
  assert.equal(w(r.amount), w(st.net));
  assert.equal(r.status, "due");
  assert.equal(balance(b, "2150"), 0n, "suspense cleared");
  assert.equal(balance(b, "1020"), 2n * w(st.net), "the merchant wallet holds the extra");
  assert.equal(exc.resolvedAt, undefined, "still open until refunded");
  assert.throws(() => markDuplicatePayout(b, exc.id), /already/);
  balanced(b);
});

test("only an outbound to the merchant wallet can be marked a duplicate payout", () => {
  const { b } = doublePaid();
  const stray = tx();
  observe(b, { txHash: stray, block: n, from: PAYER, to: WALLET, amount: "7000000000000000", at: "2026-11-27T16:00:00Z", direction: "in" });
  reconcile(b);
  assert.throws(() => markDuplicatePayout(b, b.exceptions.find((e) => e.txHash === stray)!.id), /outbound/);
});

test("refund: stable request id, write-ahead sending, and a second click never sends again", () => {
  const { b, extra, exc } = doublePaid();
  const r = markDuplicatePayout(b, exc.id);
  assert.equal(refundStep(r), "send");
  assert.equal(nextRefundRequestId(r), `refund-${extra}`);
  beginRefund(b, r.id, nextRefundRequestId(r), new Date("2026-11-27T16:00:00Z"));
  assert.equal(r.status, "sending");
  assert.equal(refundStep(r), "in_flight", "a second click while sending must not send");
  assert.throws(() => beginRefund(b, r.id, nextRefundRequestId(r)));
  const back = tx();
  recordRefund(b, r.id, back);
  assert.equal(refundStep(r), "done", "a click after the refund must not send");
  assert.equal(r.txHash, back);
  assert.equal(balance(b, "1020"), w(b.settlements![0]!.net));
  assert.equal(exc.resolution, `duplicate payout refunded, tx ${back}`);
  assert.ok(exc.resolvedAt);
  assert.throws(() => recordRefund(b, r.id, tx()));
  balanced(b);
});

test("a refused refund returns to due; after dropped or reverted the next id gets an attempt suffix", () => {
  const { b, extra, exc } = doublePaid();
  const r = markDuplicatePayout(b, exc.id);
  beginRefund(b, r.id, nextRefundRequestId(r));
  markRefundRefused(b, r.id, "Hourly cap reached.");
  assert.equal(r.status, "due");
  assert.equal(r.reason, "Hourly cap reached.");
  assert.equal(nextRefundRequestId(r), `refund-${extra}`);
  beginRefund(b, r.id, nextRefundRequestId(r));
  markRefundRefused(b, r.id, "dropped", true);
  assert.equal(nextRefundRequestId(r), `refund-${extra}-r1`);
});

test("chain sync: the refund arriving in the collection wallet is not a customer receipt", () => {
  const { b, exc } = doublePaid();
  const r = markDuplicatePayout(b, exc.id);
  const back = tx();
  recordRefund(b, r.id, back);
  const settlements = b.settlements!.length;
  observe(b, { txHash: back, block: n, from: MERCHANT, to: WALLET, amount: r.amount, at: "2026-11-27T16:00:05Z", direction: "in" });
  reconcile(b);
  const o = b.observed.find((x) => x.txHash === back)!;
  assert.equal(o.outcome, "matched");
  assert.match(o.rule!, /refund of duplicate payout/);
  assert.equal(b.settlements!.length, settlements, "no fee, no payout on a refund");
  assert.equal(b.exceptions.filter((e) => !e.resolvedAt).length, 0);
  balanced(b);
});

test("chain sync: a refund in flight is settled by its transfer (merchant wallet → collection, amount, within the hour)", () => {
  const { b, exc } = doublePaid();
  const r = markDuplicatePayout(b, exc.id);
  beginRefund(b, r.id, nextRefundRequestId(r), new Date("2026-11-27T16:00:00Z"));
  const back = tx();
  observe(b, { txHash: back, block: n, from: MERCHANT, to: WALLET, amount: r.amount, at: "2026-11-27T16:00:05Z", direction: "in" });
  reconcile(b);
  assert.equal(r.status, "refunded");
  assert.equal(r.txHash, back);
  assert.ok(exc.resolvedAt);
  balanced(b);
});
