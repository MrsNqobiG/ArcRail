import assert from "node:assert/strict";
import { test } from "node:test";
import { approvePurchase, createPurchase, createSales, emptyBooks, observe, reconcile } from "./books.ts";
import { usdc } from "./money.ts";
import { handBooks, line, WALLET } from "./handbooks.ts";
import { reminderDraft, thingsToDo } from "./actions.ts";

const AS_OF = "2026-03-31";

/** The hand books plus: a bill due within the week, one invoice and one bill awaiting approval, an unmatched receipt and a queued payout. */
function busy() {
  const b = handBooks();
  b.contacts.find((c) => c.id === "c2")!.email = "lerato@example.test";
  const soon = createPurchase(b, { kind: "bill", contactId: "s1", issueDate: "2026-03-30", dueDate: "2026-04-03", lines: [line("1", "6000", 0)] });
  approvePurchase(b, soon.id);
  createSales(b, { kind: "invoice", contactId: "c1", issueDate: "2026-03-30", dueDate: "2026-04-30", lines: [line("2", "4000", 0)] }).status = "awaiting_approval";
  createPurchase(b, { kind: "bill", contactId: "s2", issueDate: "2026-03-30", dueDate: "2026-04-30", lines: [line("0.5", "6000", 0)] }).status = "awaiting_approval";
  observe(b, { txHash: "0x" + "99".repeat(32), block: 3, from: "0x2222222222222222222222222222222222222222", to: WALLET, amount: usdc("0.4").toString(), at: "2026-03-30T08:00:00.000Z", direction: "in" });
  reconcile(b, new Date("2026-03-30T08:00:00Z"));
  b.settlements![0]!.status = "queued";
  b.settlements![0]!.reason = "The hourly cap is used up.";
  return b;
}

test("things to do: overdue first, then due soon and approvals, each linked to where it is done", () => {
  const list = thingsToDo(busy(), AS_OF);
  assert.deepEqual(list.map((a) => [a.priority, a.kind, a.title, a.href]), [
    [1, "chase", "Chase INV-0002 from Lerato", "/app/sales"],
    [1, "bill_overdue", "Pay BILL-0002 to Print", "/app/purchases"],
    [1, "reconcile", "Match 1 unidentified receipt", "/app/reconcile"],
    [2, "bill_due", "Pay BILL-0004 to Cloud", "/app/purchases"],
    [2, "payout", "Send 1 queued payout", "/app/reconcile"],
    [2, "approve", "Approve BILL-0005 from Print", "/app/purchases"], // same due date: by title
    [2, "approve", "Approve INV-0005 for Thabo", "/app/sales"],
  ]);
});

test("things to do: amounts and plain details", () => {
  const list = thingsToDo(busy(), AS_OF);
  const by = (t: string) => list.find((a) => a.title === t)!;
  assert.equal(by("Chase INV-0002 from Lerato").amount, usdc("6.9"));
  assert.equal(by("Chase INV-0002 from Lerato").detail, "24 days overdue (due 2026-03-07)");
  assert.equal(by("Pay BILL-0002 to Print").detail, "11 days overdue (due 2026-03-20)");
  assert.equal(by("Pay BILL-0004 to Cloud").detail, "Due in 3 days (2026-04-03)");
  assert.equal(by("Match 1 unidentified receipt").amount, usdc("0.4"));
  assert.equal(by("Send 1 queued payout").detail, "11.327507 USDC waiting. Last refusal: The hourly cap is used up.");
  assert.equal(by("Approve INV-0005 for Thabo").amount, usdc("2"));
});

test("things to do: the chase carries a reminder draft; nothing is sent", () => {
  const b = busy();
  const chase = thingsToDo(b, AS_OF).find((a) => a.kind === "chase")!;
  assert.deepEqual(chase.reminder, {
    to: "lerato@example.test",
    subject: "Reminder: INV-0002 is 24 days overdue",
    body: "Hi Lerato,\n\nOur records show invoice INV-0002 for 6.900000 USDC was due on 2026-03-07 and 6.900000 USDC is still owing.\n\nPlease pay at your earliest convenience, or reply if you have already paid.\n\nThank you,\nNovatechnology Co",
  });
  const before = JSON.stringify(b);
  thingsToDo(b, AS_OF);
  assert.equal(JSON.stringify(b), before); // a read: no share token, pay link or log entry is created
});

test("reminder draft: links the online invoice when it is already shared; no email means no address", () => {
  const b = busy();
  const inv = b.sales.find((d) => d.number === "INV-0003")!;
  inv.shareToken = "tok123";
  const r = reminderDraft(b, inv, 3n * 10n ** 18n, "2026-04-20", "https://desk.example.test");
  assert.equal(r.to, undefined);
  assert.equal(r.subject, "Reminder: INV-0003 is 15 days overdue");
  assert.match(r.body, /View and pay it here: https:\/\/desk\.example\.test\/i\/tok123/);
});

test("things to do: an outbound exception is not an unidentified receipt, and one queued for refund shows only as the refund", () => {
  const b = busy();
  const out = (h: string) => b.observed.push({ txHash: h, block: 5, from: WALLET, to: "0x4", amount: usdc("0.3").toString(), at: "2026-03-30T11:00:00.000Z", direction: "out", outcome: "exception" });
  out("0xo1"); out("0xo2");
  b.exceptions.push({ id: "exc_o1", txHash: "0xo1", reason: "Money left the collection wallet without an ArcRail instruction", suggestions: [], at: "2026-03-30T11:00:00.000Z" });
  b.exceptions.push({ id: "exc_o2", txHash: "0xo2", reason: "Duplicate payout", suggestions: [], at: "2026-03-30T11:00:00.000Z" });
  b.refunds = [{ id: "rf_1", duplicateTx: "0xo2", excId: "exc_o2", amount: usdc("0.3").toString(), status: "due" }];
  const list = thingsToDo(b, AS_OF);
  const by = (k: string) => list.filter((a) => a.kind === k);
  assert.deepEqual(by("reconcile").map((a) => [a.title, a.amount]), [["Match 1 unidentified receipt", usdc("0.4")]]);
  assert.deepEqual(by("outbound").map((a) => [a.title, a.amount, a.detail]), [["Explain 1 outbound transfer", usdc("0.3"), "Money left the collection wallet without an ArcRail instruction"]]);
  assert.deepEqual(by("refund").map((a) => a.title), ["Refund 1 duplicate payout"]);
});

test("things to do: risk holds, refunds due and a failed close show; quiet books have nothing", () => {
  const b = busy();
  b.observed.push({ txHash: "0x" + "77".repeat(32), block: 4, from: "0x3", to: WALLET, amount: usdc("2").toString(), at: "2026-03-30T09:00:00.000Z", direction: "in", outcome: "held" });
  b.refunds = [{ id: "rf_1", duplicateTx: "0x1", excId: "exc_1", amount: usdc("0.2").toString(), status: "due" }];
  b.closes.push({ id: "cl_1", at: "2026-03-30T10:00:00.000Z", onChain: "0", ledger: "1", difference: "-1", ok: false });
  const kinds = thingsToDo(b, AS_OF).map((a) => a.kind);
  for (const k of ["held", "refund", "close"]) assert.ok(kinds.includes(k as never), k);
  assert.deepEqual(thingsToDo(emptyBooks(WALLET), AS_OF), []);
});
