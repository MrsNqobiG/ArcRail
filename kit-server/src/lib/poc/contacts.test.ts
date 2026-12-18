/** The contact book: what each contact owes or is owed, and archive rather than delete once a contact has documents. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { addBankRule, approvePurchase, approveSales, createPurchase, createSales, emptyBooks, type Books } from "./books.ts";
import { usdc } from "./money.ts";
import { aged } from "./reports.ts";
import { contactBook, removeContact, restoreContact } from "./contacts.ts";

const WALLET = "0x00000000000000000000000000000000000c0111";
const line = (unit: string) => ({ description: "Beans", qty: 1, unit: usdc(unit).toString(), vatBp: 0, account: "4000" });

function books(): Books {
  const b = emptyBooks(WALLET);
  b.contacts.push({ id: "cust", name: "Thandi", kind: "customer" }, { id: "supp", name: "Lumen", kind: "supplier" }, { id: "idle", name: "Nobody Yet", kind: "customer" });
  return b;
}

test("owes and is owed: approved invoices and bills, in exact wei, tied to the aged reports", () => {
  const b = books();
  approveSales(b, createSales(b, { kind: "invoice", contactId: "cust", dueDate: "2099-01-01", lines: [line("1.250001")] }).id);
  approveSales(b, createSales(b, { kind: "invoice", contactId: "cust", dueDate: "2099-01-01", lines: [line("0.000002")] }).id);
  createSales(b, { kind: "invoice", contactId: "cust", dueDate: "2099-01-01", lines: [line("9")] }); // a draft owes nothing yet
  approvePurchase(b, createPurchase(b, { kind: "bill", contactId: "supp", dueDate: "2099-01-01", lines: [{ ...line("0.4"), account: "5000" }] }).id);
  const rows = contactBook(b);
  const cust = rows.find((r) => r.contact.id === "cust")!;
  const supp = rows.find((r) => r.contact.id === "supp")!;
  const idle = rows.find((r) => r.contact.id === "idle")!;
  assert.equal(cust.owesUs, usdc("1.250003"));
  assert.equal(cust.weOwe, 0n);
  assert.equal(cust.documents, 3);
  assert.equal(supp.weOwe, usdc("0.4"));
  assert.equal(supp.owesUs, 0n);
  assert.equal(idle.documents, 0);
  assert.equal(typeof cust.owesUs, "bigint");
  assert.equal(cust.owesUs, aged(b, "receivables", "9999-12-31").total);
  assert.equal(supp.weOwe, aged(b, "payables", "9999-12-31").total);
});

test("remove: a contact with no documents or bank rules is deleted", () => {
  const b = books();
  assert.deepEqual(removeContact(b, "idle"), { id: "idle", outcome: "deleted" });
  assert.equal(b.contacts.some((c) => c.id === "idle"), false);
});

test("remove: a contact with documents is archived, never deleted, and can be restored", () => {
  const b = books();
  createSales(b, { kind: "invoice", contactId: "cust", dueDate: "2099-01-01", lines: [line("1")] });
  assert.deepEqual(removeContact(b, "cust"), { id: "cust", outcome: "archived" });
  assert.equal(b.contacts.find((c) => c.id === "cust")?.archived, true);
  assert.throws(() => removeContact(b, "cust"), /already archived/);
  restoreContact(b, "cust");
  assert.equal(b.contacts.find((c) => c.id === "cust")?.archived, undefined);
  assert.throws(() => restoreContact(b, "cust"), /not archived/);
});

test("remove: a contact named on a bank rule is archived, so the rule never points at nothing", () => {
  const b = books();
  addBankRule(b, { name: "Lumen beans", account: "5000", contactId: "idle", from: WALLET });
  assert.equal(removeContact(b, "idle").outcome, "archived");
  assert.ok(b.contacts.some((c) => c.id === "idle"));
});

test("remove and restore refuse an unknown contact", () => {
  const b = books();
  assert.throws(() => removeContact(b, "nobody"), /No contact/);
  assert.throws(() => restoreContact(b, "nobody"), /No contact/);
});
