/** FICA-style record-keeping: every payment, payout, refund and transfer keeps its evidence for five years, and an audit file exports it. */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  approvePurchase, approveSales, beginSettlement, beginTransfer, createIntent, createPurchase, createSales, emptyBooks, enableSettlement, markDuplicatePayout, beginRefund,
  observe, reconcile, recordBillPayment, recordRefund, recordSettlement, recordTransfer, type Books,
} from "../books.ts";
import { usdc } from "../money.ts";
import { auditFile, csvCell, evidenceRecords, journalIndex, mayPurge } from "./records.ts";
import { complianceOf } from "./state.ts";

const WALLET = "0x00000000000000000000000000000000000c0111";
const MERCHANT = "0x00000000000000000000000000000000000d0222";
const PAYER = "0x1111111111111111111111111111111111111111";
let n = 5000;
const tx = () => `0x${(++n).toString(16).padStart(64, "0")}`;
const AT = "2026-11-20T10:00:00.000Z";

/** A merchant with one paid invoice settled, one duplicate payout refunded, one internal transfer and one bill paid. */
function busy(): { b: Books; billTx: string } {
  const b = emptyBooks(WALLET);
  enableSettlement(b, MERCHANT);
  b.contacts.push({ id: "c1", name: "Café", kind: "customer" }, { id: "s1", name: "Supplier", kind: "supplier" });
  const inv = createSales(b, { kind: "invoice", contactId: "c1", dueDate: "2099-01-01", lines: [{ description: "Flat white", qty: 1, unit: usdc("0.20").toString(), vatBp: 0, account: "4000" }] });
  approveSales(b, inv.id);
  const intent = createIntent(b, usdc("0.20"), inv.number, inv.id);
  const pay = tx();
  observe(b, { txHash: pay, block: n, from: PAYER, to: WALLET, amount: intent.amount, at: AT, direction: "in" });
  reconcile(b, new Date(AT));
  const st = b.settlements![0]!;
  beginSettlement(b, st.id, "settle-req-1", new Date(AT));
  const payout = tx();
  recordSettlement(b, st.id, payout, new Date("2026-11-20T10:00:05.000Z"));
  // the same payout seen twice on chain: the second is a duplicate, refunded
  observe(b, { txHash: payout, block: n, from: WALLET, to: MERCHANT, amount: st.net, at: "2026-11-20T10:00:05.000Z", direction: "out" });
  const dupTx = tx();
  observe(b, { txHash: dupTx, block: n, from: WALLET, to: MERCHANT, amount: st.net, at: "2026-11-20T10:00:09.000Z", direction: "out" });
  reconcile(b, new Date("2026-11-20T10:00:10.000Z"));
  const exc = b.exceptions.find((e) => e.txHash === dupTx)!;
  const refund = markDuplicatePayout(b, exc.id);
  beginRefund(b, refund.id, "refund-req-1", new Date("2026-11-20T10:01:00.000Z"));
  recordRefund(b, refund.id, tx(), new Date("2026-11-20T10:01:04.000Z"));
  const t = beginTransfer(b, { requestId: "xfer-req-1", amount: usdc("0.05"), memo: "Top up collection" }, new Date("2026-11-21T09:00:00.000Z"));
  recordTransfer(b, t.id, tx(), new Date("2026-11-21T09:00:03.000Z"));
  const bill = createPurchase(b, { kind: "bill", contactId: "s1", dueDate: "2099-01-01", lines: [{ description: "Hosting", qty: 1, unit: usdc("0.10").toString(), vatBp: 0, account: "6200" }] });
  approvePurchase(b, bill.id);
  const billTx = tx();
  recordBillPayment(b, bill.id, usdc("0.10"), "1020", billTx, "2026-11-22");
  return { b, billTx };
}

const journalLine = (body: object) => JSON.stringify({ seal: "x", prev: "y", body });

test("every payment, payout, refund, transfer and bill payment becomes an evidence record", () => {
  const { b } = busy();
  const kinds = evidenceRecords(b).map((r) => r.kind).sort();
  assert.deepEqual(kinds, ["bill_payment", "outflow", "payment", "payout", "refund", "transfer"]); // the outflow is the duplicate payout itself
});

test("each record carries tx hash, timestamps, both wallets, a request id or reference, and the chain", () => {
  const { b, billTx } = busy();
  const journal = journalIndex(journalLine({ id: "poc-bill-req", at: "2026-11-22T08:00:00.000Z", from: MERCHANT, to: WALLET, txHash: billTx, status: "success" }));
  for (const r of evidenceRecords(b, { journal })) {
    assert.deepEqual(r.missing, [], `${r.kind} ${r.id} is missing ${r.missing.join(", ")}`);
    assert.match(r.txHash!, /^0x[0-9a-f]{64}$/);
    assert.equal(r.chainId, 5042002);
    assert.ok(r.from && r.to, `${r.kind}: wallets`);
    assert.ok(r.createdAt && r.settledAt, `${r.kind}: timestamps`);
  }
  const payout = evidenceRecords(b, { journal }).find((r) => r.kind === "payout")!;
  assert.equal(payout.requestId, "settle-req-1");
  assert.equal(payout.from, WALLET);
  assert.equal(payout.to, MERCHANT);
  assert.equal(evidenceRecords(b, { journal }).find((r) => r.kind === "bill_payment")!.requestId, "poc-bill-req");
});

test("every transaction seen on chain is in some evidence record, including a duplicate payout and an unexplained outflow", () => {
  const { b } = busy();
  const stray = tx();
  observe(b, { txHash: stray, block: n, from: WALLET, to: PAYER, amount: usdc("0.01").toString(), at: "2026-11-23T10:00:00.000Z", direction: "out" });
  reconcile(b, new Date("2026-11-23T10:00:01.000Z"));
  const recs = evidenceRecords(b);
  const hashes = new Set(recs.map((r) => r.txHash));
  for (const o of b.observed) assert.ok(hashes.has(o.txHash), `${o.direction} ${o.txHash} has no evidence record`);
  const out = recs.find((r) => r.txHash === stray)!;
  assert.equal(out.kind, "outflow");
  assert.equal(out.to, PAYER);
  assert.deepEqual(out.missing, []);
});

test("an outbound record with no request id is flagged as a gap, not silently passed", () => {
  const { b } = busy();
  const bill = evidenceRecords(b).find((r) => r.kind === "bill_payment")!; // no journal: no engine request id
  assert.deepEqual(bill.missing, ["requestId"]);
});

test("records are kept five years from the transaction; the setting can lengthen but never shorten that", () => {
  const { b } = busy();
  const pay = evidenceRecords(b).find((r) => r.kind === "payment")!;
  assert.equal(pay.retainUntil, "2031-11-20");
  assert.equal(mayPurge(pay, new Date("2031-11-19T00:00:00Z")), false);
  assert.equal(mayPurge(pay, new Date("2031-11-21T00:00:00Z")), true);
  complianceOf(b).retention.recordsYears = 7;
  assert.equal(evidenceRecords(b).find((r) => r.kind === "payment")!.retainUntil, "2033-11-20");
  complianceOf(b).retention.recordsYears = 2; // a stored value below the floor is ignored
  assert.equal(evidenceRecords(b).find((r) => r.kind === "payment")!.retainUntil, "2031-11-20");
});

test("audit file: a date range keeps only the records in it, as JSON with decisions and settings", () => {
  const { b } = busy();
  const f = auditFile(b, { from: "2026-11-21", to: "2026-11-21", format: "json", now: new Date("2026-11-28T00:00:00Z") });
  assert.equal(f.contentType, "application/json");
  assert.match(f.filename, /^arcrail-audit-2026-11-21-to-2026-11-21\.json$/);
  const j = JSON.parse(f.body);
  assert.deepEqual(j.records.map((r: { kind: string }) => r.kind), ["transfer"]);
  assert.equal(j.range.from, "2026-11-21");
  assert.equal(j.retention.recordsYears, 5);
  assert.ok(Array.isArray(j.screeningDecisions));
  assert.match(j.notice, /testnet/i);
  assert.match(j.notice, /legal review required/i);
});

test("audit file: CSV has a header and one row per record, with formula-looking cells escaped", () => {
  const { b } = busy();
  const f = auditFile(b, { from: "2026-11-01", to: "2026-11-30", format: "csv" });
  assert.equal(f.contentType, "text/csv");
  const rows = f.body.trim().split("\n");
  assert.match(rows[0]!, /^kind,id,reference,requestId,txHash,chainId,from,to,amountUsdc,createdAt,sentAt,settledAt,status,retainUntil,missing$/);
  assert.equal(rows.length, 1 + 6);
  assert.equal(csvCell("=HYPERLINK(1)"), "'=HYPERLINK(1)");
  assert.equal(csvCell("+1"), "'+1");
  assert.equal(csvCell("-1"), "'-1");
  assert.equal(csvCell("@x"), "'@x");
  assert.equal(csvCell('a,"b"'), '"a,""b"""');
});

test("audit file: refuses a bad or backwards range", () => {
  const { b } = busy();
  assert.throws(() => auditFile(b, { from: "2026-11-30", to: "2026-11-01", format: "csv" }), /range/);
  assert.throws(() => auditFile(b, { from: "yesterday", to: "2026-11-01", format: "csv" }), /YYYY-MM-DD/);
});

test("journalIndex reads the engine's sealed journal lines by tx hash, keeping the last line per hash", () => {
  const text = [journalLine({ id: "a", at: "t1", from: "0xA", to: "0xB", txHash: "0xT", status: "signed" }), journalLine({ id: "a", at: "t2", from: "0xA", to: "0xB", txHash: "0xT", status: "success" }), "not json"].join("\n");
  const j = journalIndex(text);
  assert.equal(j.get("0xt")?.requestId, "a");
  assert.equal(j.get("0xt")?.at, "t2");
});
