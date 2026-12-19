import assert from "node:assert/strict";
import { test } from "node:test";
import { approvePurchase, approveSales, balance, createIntent, createPurchase, createSales, emptyBooks, observe, reconcile } from "./books.ts";
import { usdc, w } from "./money.ts";
import { handBooks, line, WALLET } from "./handbooks.ts";
import { cashForecast } from "./cashflow.ts";

const AS_OF = "2026-03-31";

/**
 * The hand books plus, at the end of March: INV-0005 (Lerato, 2 at 0%) paid on the 29th by 2.000003, whose payout of
 * 1.970003 (fee 0.03) is still queued; BILL-0004 (Print, 2, due 10 Jun) and INV-0006 (Thabo, 5, due 1 Aug).
 * Opening cash at 31 Mar: 1000 holds 1.970003, 1020 holds 11.327507, 1010 holds 97.70; 110.99751 in all.
 */
function forecastBooks() {
  const b = handBooks();
  const inv5 = createSales(b, { kind: "invoice", contactId: "c2", issueDate: "2026-03-28", dueDate: "2026-04-28", lines: [line("2", "4000", 0)] });
  approveSales(b, inv5.id);
  const i = createIntent(b, usdc("2"), inv5.number, inv5.id, 10 * 365 * 86400, new Date("2026-03-28T00:00:00Z"), 3);
  observe(b, { txHash: "0x" + "ef".repeat(32), block: 2, from: "0x1111111111111111111111111111111111111111", to: WALLET, amount: w(i.amount).toString(), at: "2026-03-29T10:00:00.000Z", direction: "in" });
  reconcile(b, new Date("2026-03-29T10:00:00Z"));
  const bill4 = createPurchase(b, { kind: "bill", contactId: "s2", issueDate: "2026-03-30", dueDate: "2026-06-10", lines: [line("2", "6000", 0)] });
  approvePurchase(b, bill4.id);
  const inv6 = createSales(b, { kind: "invoice", contactId: "c1", issueDate: "2026-03-30", dueDate: "2026-08-01", lines: [line("5", "4000", 0)] });
  approveSales(b, inv6.id);
  return b;
}

test("cash forecast: opening cash per wallet as at the date", () => {
  const b = forecastBooks();
  const f = cashForecast(b, AS_OF);
  assert.deepEqual(f.opening, { collection: usdc("1.970003"), operating: usdc("11.327507"), demo: usdc("97.7"), total: usdc("110.99751") });
  assert.equal(f.opening.total, balance(b, "1000", AS_OF) + balance(b, "1020", AS_OF) + balance(b, "1010", AS_OF));
});

test("cash forecast: 30/60/90 days from open invoices and bills by due date, overdue counted as due now, fees on what comes in", () => {
  const f = cashForecast(forecastBooks(), AS_OF);
  assert.deepEqual(f.horizons.map((h) => [h.days, h.until, h.moneyIn, h.fees, h.moneyOut, h.net, h.closing]), [
    [30, "2026-04-30", usdc("9.9"), usdc("0.1485"), usdc("4.725"), usdc("5.0265"), usdc("116.02401")],
    [60, "2026-05-30", usdc("9.9"), usdc("0.1485"), usdc("4.725"), usdc("5.0265"), usdc("116.02401")],
    [90, "2026-06-29", usdc("9.9"), usdc("0.1485"), usdc("6.725"), usdc("3.0265"), usdc("114.02401")],
  ]);
  assert.deepEqual(f.overdue, { moneyIn: usdc("6.9"), moneyOut: usdc("1.725") });
  assert.deepEqual(f.later, { moneyIn: usdc("5"), moneyOut: 0n });
});

test("cash forecast: queued payouts move money into the operating wallet, not out of the business", () => {
  const f = cashForecast(forecastBooks(), AS_OF);
  assert.deepEqual(f.queuedPayouts, { count: 1, net: usdc("1.970003") });
  // 11.327507 in the operating wallet + the queued 1.970003 + invoices net of fees − bills
  assert.deepEqual(f.horizons.map((h) => h.operatingClosing), [usdc("18.32401"), usdc("18.32401"), usdc("16.32401")]);
});

test("cash forecast: one line per open document in due-date order, with its bucket", () => {
  const f = cashForecast(forecastBooks(), AS_OF);
  assert.deepEqual(f.items.map((x) => [x.number, x.dueDate, x.amount, x.bucket]), [
    ["INV-0002", "2026-03-07", usdc("6.9"), "overdue"],
    ["BILL-0002", "2026-03-20", -usdc("1.725"), "overdue"],
    ["INV-0003", "2026-04-05", usdc("3"), "30"],
    ["BILL-0003", "2026-04-15", -usdc("3"), "30"],
    ["BILL-0004", "2026-06-10", -usdc("2"), "90"],
    ["INV-0006", "2026-08-01", usdc("5"), "later"],
  ]);
  assert.deepEqual(f.items.map((x) => x.contact), ["Lerato", "Print", "Thabo", "Cloud", "Print", "Thabo"]);
});

test("cash forecast: drafts, voids and paid documents are not expected cash; no settlement means no fees", () => {
  const b = emptyBooks(WALLET);
  b.contacts.push({ id: "c1", name: "Thabo", kind: "customer" });
  createSales(b, { kind: "invoice", contactId: "c1", issueDate: "2026-03-01", dueDate: "2026-04-01", lines: [line("9", "4000", 0)] });
  const inv = createSales(b, { kind: "invoice", contactId: "c1", issueDate: "2026-03-01", dueDate: "2026-04-10", lines: [line("4", "4000", 0)] });
  approveSales(b, inv.id);
  const f = cashForecast(b, AS_OF);
  assert.deepEqual(f.items.map((x) => x.number), ["INV-0002"]);
  assert.equal(f.horizons[0]!.fees, 0n);
  assert.equal(f.horizons[0]!.closing, usdc("4"));
  assert.deepEqual(f.queuedPayouts, { count: 0, net: 0n });
});
