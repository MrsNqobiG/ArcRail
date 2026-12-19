import assert from "node:assert/strict";
import { test } from "node:test";
import { approveSales, createIntent, createPurchase, createSales, emptyBooks, observe, reconcile, recordBillPayment, voidSales } from "./books.ts";
import { usdc, w } from "./money.ts";
import { handBooks, line, WALLET } from "./handbooks.ts";
import { addNote, approvalAction, approveDoc, docHistory, logEvent, returnToDraft, submitForApproval } from "./approvals.ts";
import { thingsToDo } from "./actions.ts";
import { NOT_MINE } from "./xero.ts";

const T1 = new Date("2026-03-02T09:00:00Z"), T2 = new Date("2026-03-02T10:30:00Z"), T3 = new Date("2026-03-03T08:15:00Z");

function books() {
  const b = emptyBooks(WALLET);
  b.risk.reviewAbove = b.risk.blockAbove = usdc("1000").toString();
  b.contacts.push({ id: "c1", name: "Thabo", kind: "customer" }, { id: "s1", name: "Cloud", kind: "supplier" });
  const inv = createSales(b, { kind: "invoice", contactId: "c1", issueDate: "2026-03-02", dueDate: "2026-04-01", lines: [line("10", "4000")] });
  const bill = createPurchase(b, { kind: "bill", contactId: "s1", issueDate: "2026-03-02", dueDate: "2026-04-01", lines: [line("2", "6200")] });
  return { b, inv, bill };
}

test("approvals: draft → awaiting approval → approved, with who and when", () => {
  const { b, inv } = books();
  submitForApproval(b, "sales", inv.id, "Nomsa", T1);
  assert.equal(inv.status, "awaiting_approval");
  assert.equal(b.entries.length, 0); // nothing posts until it is approved
  approveDoc(b, "sales", inv.id, "Sipho", T2);
  assert.equal(inv.status, "awaiting_payment");
  assert.deepEqual(b.history!.map((h) => [h.docId, h.action, h.by, h.at]), [
    [inv.id, "Submitted for approval", "Nomsa", T1.toISOString()],
    [inv.id, "Approved", "Sipho", T2.toISOString()],
  ]);
});

test("approvals: a draft can still be approved directly, and bills follow the same steps", () => {
  const { b, bill } = books();
  approveDoc(b, "purchases", bill.id, "Sipho", T1);
  assert.equal(bill.status, "awaiting_payment");
  assert.deepEqual(b.history!.map((h) => h.action), ["Approved"]);
});

test("approvals: only a draft can be submitted; only a submitted one returned to draft, with the reason", () => {
  const { b, inv } = books();
  assert.throws(() => returnToDraft(b, "sales", inv.id, "Sipho", "x"), /awaiting approval/);
  submitForApproval(b, "sales", inv.id, "Nomsa", T1);
  assert.throws(() => submitForApproval(b, "sales", inv.id, "Nomsa"), /already awaiting approval/);
  returnToDraft(b, "sales", inv.id, "Sipho", "Wrong price on line 1", T2);
  assert.equal(inv.status, "draft");
  assert.deepEqual(b.history!.at(-1), { id: b.history!.at(-1)!.id, docId: inv.id, at: T2.toISOString(), by: "Sipho", action: "Returned to draft", note: "Wrong price on line 1" });
  approveDoc(b, "sales", inv.id, "Sipho", T3);
  assert.throws(() => submitForApproval(b, "sales", inv.id, "Nomsa"), /is awaiting_payment/);
  assert.throws(() => approveDoc(b, "sales", inv.id, "Sipho"), /already awaiting_payment/);
});

test("approvals: who is required, trimmed and kept short; notes need text", () => {
  const { b, inv } = books();
  assert.throws(() => submitForApproval(b, "sales", inv.id, "  "), /who/);
  submitForApproval(b, "sales", inv.id, "  " + "N".repeat(100) + " ", T1);
  assert.equal(b.history![0]!.by.length, 60);
  assert.throws(() => addNote(b, inv.id, "Nomsa", " "), /Write a note/);
  assert.throws(() => addNote(b, "nope", "Nomsa", "hi"), /No document/);
});

test("history: notes and logged steps, plus the ledger's own events, in time order", () => {
  const { b, inv, bill } = books();
  logEvent(b, inv.id, "Nomsa", "Created", undefined, new Date("2026-03-02T08:00:00Z"));
  submitForApproval(b, "sales", inv.id, "Nomsa", T1);
  approveDoc(b, "sales", inv.id, "Sipho", T2);
  addNote(b, inv.id, "Sipho", "Customer asked to pay in two parts", T3);
  const i = createIntent(b, usdc("5.75"), inv.number, inv.id, 10 * 365 * 86400, new Date("2026-03-02T00:00:00Z"), 9);
  observe(b, { txHash: "0x" + "aa".repeat(32), block: 1, from: "0x1111111111111111111111111111111111111111", to: WALLET, amount: w(i.amount).toString(), at: "2026-03-04T12:00:00.000Z", direction: "in" });
  reconcile(b, new Date("2026-03-04T12:00:00Z"));
  const h = docHistory(b, inv.id);
  assert.deepEqual(h.map((e) => [e.at, e.source, e.action, e.by ?? null, e.amount ?? null]), [
    ["2026-03-02", "ledger", "INV-0001 issued", null, usdc("11.5")],
    ["2026-03-02T08:00:00.000Z", "log", "Created", "Nomsa", null],
    ["2026-03-02T09:00:00.000Z", "log", "Submitted for approval", "Nomsa", null],
    ["2026-03-02T10:30:00.000Z", "log", "Approved", "Sipho", null],
    ["2026-03-03T08:15:00.000Z", "log", "Note", "Sipho", null],
    ["2026-03-04", "ledger", "Payment 0xaaaaaaaa for INV-0001", null, -usdc("5.750009")], // a part payment: the tag's micro-USDC count towards the invoice
  ]);
  assert.equal(h[4]!.note, "Customer asked to pay in two parts");
  assert.equal(h[5]!.txHash, "0x" + "aa".repeat(32));
  approveDoc(b, "purchases", bill.id, "Sipho", T2);
  recordBillPayment(b, bill.id, usdc("2.3"), "1010", undefined, "2026-03-05");
  assert.deepEqual(docHistory(b, bill.id).map((e) => [e.action, e.amount ?? null]), [["BILL-0001 received", usdc("2.3")], ["Approved", null], ["BILL-0001 paid", -usdc("2.3")]]);
});

test("history: credit notes and voids show on the invoice they changed", () => {
  const b = handBooks();
  const inv3 = b.sales.find((d) => d.number === "INV-0003")!;
  assert.deepEqual(docHistory(b, inv3.id).map((e) => [e.at, e.action, e.amount]), [["2026-03-05", "INV-0003 issued", usdc("4")], ["2026-03-10", "CN-0001 credit note", -usdc("1")]]);
  const inv = createSales(b, { kind: "invoice", contactId: "c1", issueDate: "2026-03-20", dueDate: "2026-04-20", lines: [line("1", "4000", 0)] });
  approveSales(b, inv.id);
  voidSales(b, inv.id);
  assert.deepEqual(docHistory(b, inv.id).map((e) => e.action), [`${inv.number} issued`, `${inv.number} voided`]);
});

test("approvals: submitted documents show up as approvals waiting", () => {
  const { b, inv } = books();
  submitForApproval(b, "sales", inv.id, "Nomsa", T1);
  assert.deepEqual(thingsToDo(b, "2026-03-03").map((a) => a.title), ["Approve INV-0001 for Thabo"]);
});

test("approvals: API actions take who from the request and leave other actions alone", () => {
  const { b, inv, bill } = books();
  approvalAction(b, "sales.submit", { id: inv.id, by: "Nomsa" });
  approvalAction(b, "sales.approve", { id: inv.id, by: "Sipho" });
  approvalAction(b, "purchase.submit", { id: bill.id });
  approvalAction(b, "purchase.returnToDraft", { id: bill.id, note: "Missing invoice copy" });
  approvalAction(b, "doc.note", { id: bill.id, text: "Asked Cloud for the PDF", by: "Nomsa" });
  assert.equal(inv.status, "awaiting_payment");
  assert.equal(bill.status, "draft");
  assert.deepEqual(b.history!.map((h) => [h.action, h.by]), [["Submitted for approval", "Nomsa"], ["Approved", "Sipho"], ["Submitted for approval", "Merchant"], ["Returned to draft", "Merchant"], ["Note", "Nomsa"]]);
  assert.equal(approvalAction(b, "sales.create", {}), NOT_MINE);
});
