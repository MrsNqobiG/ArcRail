/** Fractional quantities: held as exact integers (qty × 10^4), never floats. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { approvePurchase, approveSales, balance, createPurchase, createSales, emptyBooks, fmtQty, lineNet, migrateBooks, parseQty, totals, type Books } from "./books.ts";
import { usdc, w } from "./money.ts";
import { profitLoss, trialBalance, vat201 } from "./reports.ts";
import { addItem, lineFromItem, publicInvoice, shareInvoice } from "./xero.ts";

const WALLET = "0x00000000000000000000000000000000000c0111";
function books() {
  const b = emptyBooks(WALLET);
  b.contacts.push({ id: "c1", name: "Thabo", kind: "customer" }, { id: "s1", name: "Cloud", kind: "supplier" });
  return b;
}

test("quantity text: up to 4 decimal places, more than zero, exact integers × 10^4", () => {
  assert.equal(parseQty("1.5"), 15000n);
  assert.equal(parseQty(" 2 "), 20000n);
  assert.equal(parseQty("0.0001"), 1n);
  assert.equal(parseQty("3.1416"), 31416n);
  assert.equal(parseQty(2), 20000n, "a whole number from older code");
  for (const bad of ["0", "-1", "1.23456", "abc", "", "1e3", "0.00001"]) assert.throws(() => parseQty(bad), /quantity/, bad);
  assert.throws(() => parseQty(0.1 + 0.2), /quantity/, "a float with binary noise is refused, never rounded");
  assert.equal(fmtQty(15000n), "1.5");
  assert.equal(fmtQty(20000n), "2");
  assert.equal(fmtQty(1n), "0.0001");
});

test("fractional lines: net = unit × qty exactly in bigint, VAT on top, posted to the cent", () => {
  const b = books();
  const inv = createSales(b, { kind: "invoice", contactId: "c1", dueDate: "2026-12-01", lines: [
    { description: "Consulting", qty4: "15000", unit: usdc("300").toString(), vatBp: 1500, account: "4000" },
    { description: "Tiny", qty4: "1", unit: usdc("0.000001").toString(), vatBp: 0, account: "4000" },
  ] });
  assert.equal(lineNet(inv.lines[0]!), usdc("450"));
  assert.equal(lineNet(inv.lines[1]!), usdc("0.000001") / 10000n, "a ten-thousandth of a micro-USDC is still exact in wei");
  assert.equal(w(inv.subtotal), usdc("450") + usdc("0.000001") / 10000n);
  assert.equal(inv.vat, usdc("67.5").toString());
  approveSales(b, inv.id);
  assert.equal(balance(b, "1100"), w(inv.total));
  assert.equal(-balance(b, "4000"), w(inv.subtotal));
  assert.equal(trialBalance(b).debit, trialBalance(b).credit);
  const bill = createPurchase(b, { kind: "bill", contactId: "s1", dueDate: "2026-12-01", lines: [{ description: "Hours", qty4: "22500", unit: usdc("40").toString(), vatBp: 1500, account: "6000" }] });
  approvePurchase(b, bill.id);
  assert.equal(profitLoss(b).totalExpenses, usdc("90"));
  assert.equal(vat201(b).input, usdc("13.5"));
});

test("items autofill and the online invoice carry the fractional quantity", () => {
  const b = books();
  const it = addItem(b, { code: "HR", name: "Hourly", unit: usdc("300").toString(), vatBp: 1500, account: "4000", side: "sales" });
  assert.equal(lineFromItem(it, "1.5").qty, "1.5");
  const inv = createSales(b, { kind: "invoice", contactId: "c1", dueDate: "2026-12-01", lines: [{ description: "Hourly", qty4: String(parseQty("1.5")), unit: it.unit, vatBp: 1500, account: "4000" }] });
  approveSales(b, inv.id);
  const p = publicInvoice(b, shareInvoice(b, inv.id));
  assert.equal(p.lines[0]!.qty, "1.5");
  assert.equal(p.lines[0]!.amount, usdc("450").toString());
  assert.equal(totals(inv.lines).total, usdc("517.5"));
});

test("migration: books saved with whole-number qty load unchanged (same totals, entries and reports), once", () => {
  const b = books();
  const inv = createSales(b, { kind: "invoice", contactId: "c1", issueDate: "2026-10-01", dueDate: "2026-10-15", lines: [{ description: "Work", qty: 3, unit: usdc("10").toString(), vatBp: 1500, account: "4000" }] });
  approveSales(b, inv.id);
  // As a store written before this change would hold it: lines with qty only.
  const old = JSON.parse(JSON.stringify(b)) as Books;
  for (const d of old.sales) for (const l of d.lines) { delete l.qty4; l.qty = 3; }
  const before = JSON.stringify({ e: old.entries, t: old.sales.map((d) => [d.subtotal, d.vat, d.total]), pl: String(profitLoss(old).netProfit) });
  migrateBooks(old);
  const line = old.sales[0]!.lines[0]!;
  assert.equal(line.qty4, "30000");
  assert.equal(line.qty, undefined);
  assert.equal(JSON.stringify({ e: old.entries, t: old.sales.map((d) => [d.subtotal, d.vat, d.total]), pl: String(profitLoss(old).netProfit) }), before);
  assert.equal(lineNet(line), usdc("30"));
  const once = JSON.stringify(old);
  migrateBooks(old);
  assert.equal(JSON.stringify(old), once, "running it again changes nothing");
});
