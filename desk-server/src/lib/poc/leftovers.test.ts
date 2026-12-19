/** Small leftovers: write off a tiny balance, and expire a payment request so a fresh link can be issued. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { approveSales, balance, createIntentCovering, createSales, emptyBooks, expireIntent, outstanding, writeOffSmallBalance } from "./books.ts";
import { usdc, w } from "./money.ts";

const WALLET = "0x00000000000000000000000000000000000c0111";

function invoice() {
  const b = emptyBooks(WALLET);
  b.contacts.push({ id: "c1", name: "Café", kind: "customer" });
  const inv = createSales(b, { kind: "invoice", contactId: "c1", dueDate: "2099-01-01", lines: [{ description: "Croissant", qty: 1, unit: usdc("0.04").toString(), vatBp: 1500, account: "4000" }] });
  approveSales(b, inv.id);
  return { b, inv };
}

test("write off a small balance: Dr 6000 / Cr 1100 for exactly what is owed, and the invoice is paid", () => {
  const { b, inv } = invoice();
  inv.paid = (w(inv.total) - usdc("0.000051")).toString(); // as INV-0010 was left
  const ar = balance(b, "1100");
  const i = createIntentCovering(b, outstanding(inv), inv.number, inv.id);
  writeOffSmallBalance(b, inv.id);
  assert.equal(outstanding(inv), 0n);
  assert.equal(inv.status, "paid");
  assert.equal(w(inv.writtenOff!), usdc("0.000051"));
  assert.equal(balance(b, "1100"), ar - usdc("0.000051"));
  assert.equal(balance(b, "6000"), usdc("0.000051"));
  assert.equal(i.status, "expired", "its open pay link closes");
  assert.equal(i.closedReason, "balance written off");
  assert.throws(() => writeOffSmallBalance(b, inv.id), /nothing owed/i);
});

test("write-off is only for small balances, and only on approved invoices", () => {
  const { b, inv } = invoice();
  assert.throws(() => writeOffSmallBalance(b, inv.id), /0\.010000 USDC or less/);
  inv.paid = (w(inv.total) - usdc("0.01")).toString();
  writeOffSmallBalance(b, inv.id); // exactly the limit is allowed
  assert.equal(inv.status, "paid");
  const draft = createSales(b, { kind: "invoice", contactId: "c1", dueDate: "2099-01-01", lines: [{ description: "Tip", qty: 1, unit: usdc("0.005").toString(), vatBp: 0, account: "4000" }] });
  assert.throws(() => writeOffSmallBalance(b, draft.id), /draft/i);
});

test("expire a payment request with a reason; a fresh one can then be issued for what is owed", () => {
  const { b, inv } = invoice();
  const old = createIntentCovering(b, outstanding(inv), inv.number, inv.id);
  expireIntent(b, old.id, "superseded");
  assert.equal(old.status, "expired");
  assert.equal(old.closedReason, "superseded");
  assert.throws(() => expireIntent(b, old.id, "superseded"), /not open/);
  const fresh = createIntentCovering(b, outstanding(inv), inv.number, inv.id);
  assert.notEqual(fresh.id, old.id);
  assert.equal(inv.intentId, fresh.id);
  assert.ok(w(fresh.amount) >= outstanding(inv));
});
