import assert from "node:assert/strict";
import { test } from "node:test";
import {
  approveSales, balance, beginSettlement, nextSettlementRequestId, createIntent, createSales, emptyBooks, enableSettlement, feeSplit, markSettlementRefused, observe, reconcile,
  recordSettlement, releaseHeld, resolveException, retainedFees, type Books,
} from "./books.ts";
import { MICRO, usdc, w } from "./money.ts";

const WALLET = "0x00000000000000000000000000000000000c0111";
const MERCHANT = "0x00000000000000000000000000000000000d0222";
const PAYER = "0x1111111111111111111111111111111111111111";
let n = 1000;
const tx = () => `0x${(++n).toString(16).padStart(64, "0")}`;
const pay = (b: Books, amount: bigint) => { const h = tx(); observe(b, { txHash: h, block: n, from: PAYER, to: WALLET, amount: amount.toString(), at: new Date().toISOString(), direction: "in" }); return h; };
const balanced = (b: Books) => assert.equal(b.entries.reduce((s, e) => s + w(e.amount), 0n), 0n);

function setup(settle = true) {
  const b = emptyBooks(WALLET);
  if (settle) enableSettlement(b, MERCHANT);
  b.contacts.push({ id: "c1", name: "Café", kind: "customer" });
  const inv = createSales(b, { kind: "invoice", contactId: "c1", dueDate: "2099-01-01", lines: [{ description: "Flat white", qty: 2, unit: usdc("0.10").toString(), vatBp: 1500, account: "4000" }] });
  approveSales(b, inv.id);
  const intent = createIntent(b, usdc("0.23"), inv.number, inv.id);
  return { b, inv, intent };
}

test("fee is basis points of gross in bigint; net is gross minus fee, whole micro-USDC", () => {
  assert.deepEqual(feeSplit(usdc("0.233293"), 150), { fee: usdc("0.003499"), net: usdc("0.229794") });
  assert.deepEqual(feeSplit(usdc("1"), 150), { fee: usdc("0.015"), net: usdc("0.985") });
  const odd = usdc("0.5") + 7n; // sub-micro dust from a foreign payment goes to the fee, so net can be signed
  const s = feeSplit(odd, 150);
  assert.equal(s.fee + s.net, odd);
  assert.equal(s.net % MICRO, 0n);
});

test("enableSettlement adds the accounts and the demo rate once", () => {
  const { b } = setup();
  enableSettlement(b, MERCHANT);
  assert.equal(b.settlement!.feeBp, 150);
  assert.equal(b.settlement!.wallet, MERCHANT);
  assert.equal(b.accounts.filter((a) => a.code === "6300").length, 1);
  assert.equal(b.accounts.filter((a) => a.code === "1020").length, 1);
});

test("a matched receipt queues one settlement and posts the fee Dr 6300 / Cr 1000", () => {
  const { b, intent } = setup();
  const h = pay(b, w(intent.amount));
  reconcile(b);
  reconcile(b);
  assert.equal(b.settlements!.length, 1);
  const st = b.settlements![0]!;
  const { fee, net } = feeSplit(w(intent.amount), 150);
  assert.equal(st.receiptTx, h);
  assert.equal(st.intentId, intent.id);
  assert.equal(st.status, "queued");
  assert.equal(w(st.gross), w(intent.amount));
  assert.equal(w(st.fee), fee);
  assert.equal(w(st.net), net);
  assert.equal(balance(b, "6300"), fee);
  assert.equal(balance(b, "1000"), w(intent.amount) - fee);
  balanced(b);
});

test("partial and over payments queue too; unmatched and held receipts do not until resolved", () => {
  const { b, intent } = setup();
  pay(b, usdc("0.11") + BigInt(intent.tag) * MICRO);
  reconcile(b);
  assert.equal(b.settlements!.length, 1);
  const stray = pay(b, usdc("0.07"));
  reconcile(b);
  assert.equal(b.settlements!.length, 1);
  resolveException(b, b.exceptions.find((e) => e.txHash === stray)!.id, intent.id);
  assert.equal(b.settlements!.length, 2);
  assert.equal(b.settlements![1]!.receiptTx, stray);
  b.risk.reviewAbove = usdc("0.01").toString();
  const big = pay(b, usdc("0.05") + BigInt(intent.tag) * MICRO);
  reconcile(b);
  assert.equal(b.settlements!.length, 2);
  releaseHeld(b, big);
  assert.equal(b.settlements!.length, 3);
  balanced(b);
});

test("books without settlement switched on are unchanged: no fee, no queue", () => {
  const { b, intent } = setup(false);
  pay(b, w(intent.amount));
  reconcile(b);
  assert.equal(b.settlements, undefined);
  assert.equal(balance(b, "1000"), w(intent.amount));
});

test("a sent settlement posts Dr 1020 / Cr 1000 net, and its outbound transfer is expected, not an exception", () => {
  const { b, intent } = setup();
  pay(b, w(intent.amount));
  reconcile(b);
  const st = b.settlements![0]!;
  const out = tx();
  recordSettlement(b, st.id, out);
  assert.equal(st.status, "settled");
  assert.equal(st.txHash, out);
  assert.equal(balance(b, "1020"), w(st.net));
  assert.equal(balance(b, "1000"), 0n);
  observe(b, { txHash: out, block: n, from: WALLET, to: MERCHANT, amount: st.net, at: new Date().toISOString(), direction: "out", gas: "21000000000000" });
  reconcile(b);
  const o = b.observed.find((x) => x.txHash === out)!;
  assert.equal(o.outcome, "outbound");
  assert.match(o.rule!, /settlement/);
  assert.equal(b.exceptions.length, 0);
  assert.equal(balance(b, "6100"), 0n, "payout gas is ArcRail's cost, not the merchant's");
  assert.equal(st.gas, "21000000000000");
  assert.equal(b.settlements!.length, 1);
  balanced(b);
  assert.throws(() => recordSettlement(b, st.id, tx()));
});

test("a refused settlement stays queued with its reason", () => {
  const { b, intent } = setup();
  pay(b, w(intent.amount));
  reconcile(b);
  const st = b.settlements![0]!;
  markSettlementRefused(b, st.id, "Hourly cap reached.");
  assert.equal(st.status, "queued");
  assert.equal(st.reason, "Hourly cap reached.");
  assert.equal(balance(b, "1020"), 0n);
});

test("retained fees: what ArcRail keeps in the collection wallet", () => {
  const { b, intent } = setup();
  pay(b, w(intent.amount));
  reconcile(b);
  assert.equal(retainedFees(b), w(b.settlements![0]!.fee));
});

/* ---------- write-ahead: a payout is "sending" before the engine is called ---------- */

function sending() {
  const { b, intent } = setup();
  const receipt = pay(b, w(intent.amount));
  reconcile(b);
  const st = b.settlements![0]!;
  beginSettlement(b, st.id, nextSettlementRequestId(st), new Date("2026-11-27T15:05:00Z"));
  return { b, st, receipt };
}

test("beginSettlement marks it sending with its request id; only a queued payout can begin", () => {
  const { b, st, receipt } = sending();
  assert.equal(st.status, "sending");
  assert.equal(st.requestId, `settle-${receipt}`);
  assert.equal(st.sendingAt, "2026-11-27T15:05:00.000Z");
  assert.throws(() => beginSettlement(b, st.id, "settle-x"));
  assert.equal(balance(b, "1020"), 0n, "nothing posted until the engine confirms");
});

test("a sending or settled payout is never queued again by a re-sync of the same receipt", () => {
  const { b, st, receipt } = sending();
  const o = b.observed.find((x) => x.txHash === receipt)!;
  o.outcome = undefined; o.rule = undefined; o.intentId = undefined; // as if the books were re-synced
  reconcile(b);
  assert.equal(b.settlements!.length, 1);
  assert.equal(st.status, "sending");
});

test("a refused payout goes back to queued; after DROPPED or REVERTED the next request id has an attempt suffix", () => {
  const { b, st, receipt } = sending();
  markSettlementRefused(b, st.id, "Hourly cap reached.");
  assert.equal(st.status, "queued");
  assert.equal(st.requestId, undefined);
  assert.equal(nextSettlementRequestId(st), `settle-${receipt}`);
  beginSettlement(b, st.id, nextSettlementRequestId(st));
  markSettlementRefused(b, st.id, "The transfer was dropped.", true);
  assert.equal(nextSettlementRequestId(st), `settle-${receipt}-r1`);
});

test("chain sync: an outbound matching a sending payout (from, to, net, within the hour) settles it", () => {
  const { b, st } = sending();
  const out = tx();
  observe(b, { txHash: out, block: n, from: WALLET, to: MERCHANT, amount: st.net, at: "2026-11-27T15:05:10Z", direction: "out", gas: "21000000000000" });
  reconcile(b);
  assert.equal(st.status, "settled");
  assert.equal(st.txHash, out);
  assert.equal(balance(b, "1020"), w(st.net));
  assert.equal(b.observed.find((x) => x.txHash === out)!.outcome, "outbound");
  assert.equal(b.exceptions.length, 0);
  balanced(b);
});

test("chain sync: an outbound that does not fit the sending payout stays unexplained", () => {
  for (const o of [
    { amount: "1", at: "2026-11-27T15:05:10Z", to: MERCHANT },
    { amount: "", at: "2026-11-27T17:30:00Z", to: MERCHANT },
    { amount: "", at: "2026-11-27T15:05:10Z", to: PAYER },
  ]) {
    const { b, st } = sending();
    observe(b, { txHash: tx(), block: n, from: WALLET, to: o.to, amount: o.amount || st.net, at: o.at, direction: "out", gas: "0" });
    reconcile(b);
    assert.equal(st.status, "sending");
    assert.equal(b.exceptions.length, 1);
  }
});

test("chain sync: a second outbound for an already settled payout is named a duplicate, not hidden", () => {
  const { b, st } = sending();
  // Both times pinned: the duplicate is matched to a payout within the hour, so a test using "now" breaks an hour later.
  recordSettlement(b, st.id, tx(), new Date("2026-11-27T15:05:30Z"));
  observe(b, { txHash: tx(), block: n, from: WALLET, to: MERCHANT, amount: st.net, at: "2026-11-27T15:06:00Z", direction: "out", gas: "0" });
  reconcile(b);
  assert.equal(b.exceptions.length, 1);
  assert.match(b.exceptions[0]!.reason, /duplicate payout/i);
  assert.match(b.exceptions[0]!.reason, new RegExp(st.id));
});
