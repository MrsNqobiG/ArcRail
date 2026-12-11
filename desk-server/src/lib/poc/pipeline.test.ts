import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addBankRule, approvePurchase, approveSales, beginSettlement, createIntent, createPurchase, createSales, emptyBooks, enableSettlement,
  markDuplicatePayout, markSettlementRefused, nextSettlementRequestId, observe, reconcile, recordBillPayment, recordRefund, recordSettlement,
  resolveException, type Books, type Intent,
} from "./books.ts";
import { MICRO, usdc, w } from "./money.ts";
import { paymentPipeline, type PipelineRow } from "./pipeline.ts";

const WALLET = "0x00000000000000000000000000000000000c0111";
const MERCHANT = "0x00000000000000000000000000000000000d0222";
const PAYER = "0x1111111111111111111111111111111111111111";
let n = 9000;
const tx = () => `0x${(++n).toString(16).padStart(64, "0")}`;
const T = (min: number) => new Date(Date.parse("2026-11-27T10:00:00Z") + min * 60_000);

function books() {
  const b = emptyBooks(WALLET);
  enableSettlement(b, MERCHANT);
  b.contacts.push({ id: "c1", name: "Café", kind: "customer" }, { id: "s1", name: "Cloud Host", kind: "supplier" });
  return b;
}
function request(b: Books, unit = "0.10", at = T(0)): Intent {
  const inv = createSales(b, { kind: "invoice", contactId: "c1", dueDate: "2099-01-01", lines: [{ description: "Latte", qty: 1, unit: usdc(unit).toString(), vatBp: 1500, account: "4000" }] });
  approveSales(b, inv.id);
  return createIntent(b, (w(inv.total) / (MICRO * 10000n)) * (MICRO * 10000n), inv.number, inv.id, 24 * 3600, at);
}
function pay(b: Books, amount: bigint, at: Date, extra: { memoId?: string; from?: string } = {}) {
  const h = tx();
  observe(b, { txHash: h, block: n, from: extra.from ?? PAYER, to: WALLET, amount: amount.toString(), at: at.toISOString(), direction: "in", ...(extra.memoId ? { memoId: extra.memoId } : {}) });
  reconcile(b, at);
  return h;
}
const row = (b: Books, id: string, now = T(60)) => paymentPipeline(b, now).find((r) => r.id === id)!;
const done = (r: PipelineRow) => r.stages.filter((s) => s.done).map((s) => s.key);
const flag = (r: PipelineRow, kind: string) => r.flags.find((f) => f.kind === kind);

test("a new request waits for payment and is not in progress", () => {
  const b = books();
  const i = request(b);
  const r = row(b, i.id);
  assert.equal(r.kind, "request");
  assert.deepEqual(r.stages.map((s) => s.key), ["requested", "paid", "matched", "fee", "payout", "settled"]);
  assert.deepEqual(done(r), ["requested"]);
  assert.equal(r.current, "paid");
  assert.match(r.status, /waiting for payment/i);
  assert.equal(r.inProgress, false);
  assert.equal(r.since, T(0).toISOString());
});

test("paid by tag with the payout queued on a cap: the engine's reason is the status", () => {
  const b = books();
  const i = request(b);
  const h = pay(b, w(i.amount), T(5));
  markSettlementRefused(b, b.settlements![0]!.id, "Hourly cap reached. Room frees up in about 12 min.");
  const r = row(b, i.id);
  assert.deepEqual(done(r), ["requested", "paid", "matched", "fee"]);
  assert.equal(r.stages.find((s) => s.key === "paid")!.tx, h);
  assert.equal(r.stages.find((s) => s.key === "matched")!.note, "by tag");
  assert.equal(r.current, "payout");
  assert.match(flag(r, "payout_queued")!.text, /Hourly cap reached/);
  assert.match(r.status, /Hourly cap reached/);
  assert.equal(r.inProgress, true);
});

test("a payout in flight shows as sending; sent then seen on chain is settled", () => {
  const b = books();
  const i = request(b);
  pay(b, w(i.amount), T(5), { memoId: i.id });
  const st = b.settlements![0]!;
  beginSettlement(b, st.id, nextSettlementRequestId(st), T(6));
  let r = row(b, i.id);
  assert.equal(r.stages.find((s) => s.key === "matched")!.note, "by memo");
  assert.ok(flag(r, "payout_sending"));
  assert.equal(r.current, "payout");
  assert.equal(r.since, T(6).toISOString(), "time in stage counts from the send");
  const out = tx();
  recordSettlement(b, st.id, out, T(7));
  r = row(b, i.id);
  assert.deepEqual(done(r), ["requested", "paid", "matched", "fee", "payout"]);
  assert.equal(r.stages.find((s) => s.key === "payout")!.tx, out);
  assert.match(r.status, /confirm/i);
  observe(b, { txHash: out, block: n, from: WALLET, to: MERCHANT, amount: st.net, at: T(8).toISOString(), direction: "out", gas: "1" });
  reconcile(b, T(8));
  r = row(b, i.id);
  assert.equal(r.current, "done");
  assert.equal(r.status, "Settled");
  assert.equal(r.inProgress, false);
  assert.equal(r.stages.find((s) => s.key === "settled")!.at, T(8).toISOString());
});

test("partly paid shows x of y and stays in progress", () => {
  const b = books();
  const i = request(b);
  pay(b, usdc("0.05") + BigInt(i.tag) * MICRO, T(5));
  const r = row(b, i.id);
  const f = flag(r, "partly_paid")!;
  assert.match(f.text, /0\.05\d+ of 0\.11\d+/);
  assert.equal(r.inProgress, true);
});

test("a receipt held for risk review is paid but not matched", () => {
  const b = books();
  b.risk.reviewAbove = usdc("0.01").toString();
  const i = request(b);
  pay(b, w(i.amount), T(5));
  const r = row(b, i.id);
  assert.deepEqual(done(r), ["requested", "paid"]);
  assert.ok(flag(r, "held"));
  assert.match(r.status, /held for risk review/i);
  assert.equal(r.inProgress, true);
});

test("an expired request with nothing paid is expired, not in progress", () => {
  const b = books();
  const i = request(b, "0.10", T(-48 * 60));
  reconcile(b, T(0));
  const r = row(b, i.id);
  assert.ok(flag(r, "expired"));
  assert.match(r.status, /expired/i);
  assert.equal(r.inProgress, false);
});

test("a receipt allocated by hand shows matched by hand on its request", () => {
  const b = books();
  const i = request(b);
  const h = pay(b, usdc("0.07"), T(5));
  resolveException(b, b.exceptions.find((e) => e.txHash === h)!.id, i.id);
  assert.equal(row(b, i.id).stages.find((s) => s.key === "matched")!.note, "by hand");
});

test("receipts with no request are rows too: suspense exception and bank rule", () => {
  const b = books();
  const stray = pay(b, usdc("0.07"), T(5));
  const r = paymentPipeline(b, T(60)).find((x) => x.id === stray)!;
  assert.equal(r.kind, "receipt");
  assert.match(flag(r, "exception")!.text, /No payment reference/);
  assert.equal(r.inProgress, true);
  const shop = "0x2222222222222222222222222222222222222222";
  addBankRule(b, { name: "Market stall", from: shop, account: "4100" });
  const coded = pay(b, usdc("0.03"), T(6), { from: shop });
  const c = paymentPipeline(b, T(60)).find((x) => x.id === coded)!;
  assert.equal(c.stages.find((s) => s.key === "matched")!.note, "by bank rule");
  assert.equal(c.inProgress, true, "paid out like an invoice payment now: in progress until its payout settles");
  assert.equal(c.current, "payout");
});

test("a refunded duplicate payout is shown on its request", () => {
  const b = books();
  const i = request(b);
  pay(b, w(i.amount), T(5));
  const st = b.settlements![0]!;
  const extra = tx();
  observe(b, { txHash: extra, block: n, from: WALLET, to: MERCHANT, amount: st.net, at: T(6).toISOString(), direction: "out", gas: "0" });
  reconcile(b, T(6));
  recordSettlement(b, st.id, tx(), T(7));
  const rf = markDuplicatePayout(b, b.exceptions.find((e) => e.txHash === extra)!.id);
  assert.match(flag(row(b, i.id), "refund_due")!.text, /refund due/i);
  const back = tx();
  recordRefund(b, rf.id, back, T(9));
  const f = flag(row(b, i.id), "refunded_duplicate")!;
  assert.equal(f.tx, back);
});

test("bill payments are rows: approved, sent on chain, confirmed", () => {
  const b = books();
  const bill = createPurchase(b, { kind: "bill", contactId: "s1", dueDate: "2099-01-01", lines: [{ description: "Hosting", qty: 1, unit: usdc("0.04").toString(), vatBp: 0, account: "6200" }] });
  approvePurchase(b, bill.id);
  const h = tx();
  recordBillPayment(b, bill.id, w(bill.total), "1000", h, T(3).toISOString().slice(0, 10));
  let r = paymentPipeline(b, T(60)).find((x) => x.id === bill.id)!;
  assert.equal(r.kind, "bill");
  assert.equal(r.stages.find((s) => s.key === "paid")!.tx, h);
  assert.equal(r.current, "settled");
  observe(b, { txHash: h, block: n, from: WALLET, to: MERCHANT, amount: bill.total, at: T(4).toISOString(), direction: "out", gas: "1" });
  reconcile(b, T(4));
  r = paymentPipeline(b, T(60)).find((x) => x.id === bill.id)!;
  assert.equal(r.current, "done");
});

test("a receipt matched before settlement was switched on says it has no payout, instead of waiting forever", () => {
  const b = emptyBooks(WALLET);
  b.contacts.push({ id: "c1", name: "Café", kind: "customer" });
  const i = request(b);
  pay(b, w(i.amount), T(5));
  enableSettlement(b, MERCHANT);
  const r = row(b, i.id);
  assert.equal(r.current, "fee");
  assert.ok(flag(r, "no_payout"));
  assert.match(r.status, /before instant settlement/i);
  assert.equal(r.inProgress, true);
});

test("rows are newest activity first, and nothing that moved is missing", () => {
  const b = books();
  const a = request(b, "0.10", T(0));
  const c = request(b, "0.20", T(1));
  pay(b, w(a.amount), T(20));
  const stray = pay(b, usdc("0.07"), T(10));
  const rows = paymentPipeline(b, T(60));
  assert.deepEqual(rows.slice(0, 3).map((r) => r.id), [a.id, stray, c.id]);
  const moved = b.observed.map((o) => o.txHash);
  const shown = new Set(rows.flatMap((r) => r.txs));
  for (const h of moved) assert.ok(shown.has(h), `missing ${h}`);
});

test("a transfer from the operating wallet is labelled as an internal transfer, not a tag match", () => {
  const b = books();
  const h = tx();
  observe(b, { txHash: h, block: n, from: MERCHANT, to: WALLET, amount: usdc("0.01").toString(), at: T(5).toISOString(), direction: "in" });
  const o = b.observed.find((x) => x.txHash === h)!;
  o.outcome = "matched"; o.rule = "transfer from the operating wallet: Restore fees";
  const r = paymentPipeline(b, T(60)).find((x) => x.id === h)!;
  assert.equal(r.title, "Transfer from the operating wallet");
  assert.equal(r.stages.find((s) => s.key === "matched")!.note, "internal transfer");
  assert.match(r.status, /internal transfer/i);
  assert.equal(r.inProgress, false);
});
