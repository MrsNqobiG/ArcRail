import assert from "node:assert/strict";
import { test } from "node:test";
import { balance, emptyBooks } from "./books.ts";
import { usdc } from "./money.ts";
import { handBooks as hand, WALLET } from "./handbooks.ts";
import { aged, profitLoss } from "./reports.ts";
import { insights } from "./insights.ts";
import { findEntries, recode } from "./xero.ts";

const AS_OF = "2026-03-31";

test("insights: cash in and out by month nets the payout between the merchant's own wallets", () => {
  const x = insights(hand(), AS_OF, 3);
  assert.deepEqual(x.cash.map((c) => c.month), ["2026-01", "2026-02", "2026-03"]);
  assert.deepEqual(x.cash.map((c) => [c.cashIn, c.cashOut, c.net]), [
    [0n, 0n, 0n],
    [usdc("11.500007"), usdc("2.4725"), usdc("9.027507")], // receipt in; the fee and the bill out; the payout 1000 → 1020 is neither
    [0n, 0n, 0n],
  ]);
});

test("insights: profit trend per month, hand-checked, and it sums to the P&L for the range", () => {
  const b = hand();
  const x = insights(b, AS_OF, 3);
  assert.deepEqual(x.profit.map((p) => [p.month, p.income, p.expenses, p.netProfit]), [
    ["2026-01", usdc("10"), usdc("2"), usdc("8")],
    ["2026-02", usdc("6.000007"), usdc("0.1725"), usdc("5.827507")],
    ["2026-03", usdc("3"), usdc("5"), -usdc("2")],
  ]);
  const pl = profitLoss(b, x.from, x.to);
  assert.equal(x.from, "2026-01-01");
  assert.equal(x.profit.reduce((s, p) => s + p.netProfit, 0n), pl.netProfit);
  assert.equal(pl.netProfit, usdc("11.827507"));
});

test("insights: invoices owed and bills to pay, with overdue, tie to the control accounts and the aged reports", () => {
  const b = hand();
  const x = insights(b, AS_OF, 3);
  assert.deepEqual(x.owed, { total: usdc("9.9"), count: 2, overdue: usdc("6.9"), overdueCount: 1 });
  assert.deepEqual(x.toPay, { total: usdc("4.725"), count: 2, overdue: usdc("1.725"), overdueCount: 1 });
  assert.equal(x.owed.total, balance(b, "1100", AS_OF));
  assert.equal(x.toPay.total, -balance(b, "2000", AS_OF));
  assert.equal(x.owed.total, aged(b, "receivables", AS_OF).total);
  assert.equal(x.toPay.total, aged(b, "payables", AS_OF).total);
});

test("insights: an earlier asOf sees what was owed then, not today's status", () => {
  const x = insights(hand(), "2026-02-11", 2);
  // INV-0001 was due 10 Feb and paid on the 12th: overdue on the 11th. INV-0002 was issued on the 5th, due in March.
  assert.deepEqual(x.owed, { total: usdc("18.4"), count: 2, overdue: usdc("11.5"), overdueCount: 1 });
  assert.deepEqual(x.cash.at(-1), { month: "2026-02", cashIn: 0n, cashOut: 0n, net: 0n }); // the receipt on the 12th and the bill on the 20th come later
  assert.equal(x.profit.at(-1)!.income, usdc("6")); // INV-0002 on the 5th, not the receipt's rounding on the 12th
});

test("insights: top customers and suppliers by sales and spend, with what they owe; the rest is shown as unattributed", () => {
  const b = hand();
  const x = insights(b, AS_OF, 3);
  assert.deepEqual(x.topCustomers, [
    { contactId: "c1", name: "Thabo", amount: usdc("13.000007"), owed: usdc("3") }, // 10 + 4 − 1, and the tag's 0.000007 on its receipt
    { contactId: "c2", name: "Lerato", amount: usdc("6"), owed: usdc("6.9") },
  ]);
  assert.equal(x.customersOther, 0n);
  assert.deepEqual(x.topSuppliers, [
    { contactId: "s1", name: "Cloud", amount: usdc("5"), owed: usdc("3") },
    { contactId: "s2", name: "Print", amount: usdc("1.5"), owed: usdc("1.725") },
  ]);
  assert.equal(x.suppliersOther, usdc("0.6725")); // the processing fee and the journal
  const pl = profitLoss(b, x.from, x.to);
  assert.equal(x.topCustomers.reduce((s, c) => s + c.amount, 0n) + x.customersOther, pl.totalIncome);
  assert.equal(x.topSuppliers.reduce((s, c) => s + c.amount, 0n) + x.suppliersOther, pl.totalExpenses);
});

test("insights: a recoded line still belongs to its customer", () => {
  const b = hand();
  const sale = findEntries(b, { account: "4000", from: "2026-01-10", to: "2026-01-10" });
  assert.equal(sale.length, 1);
  recode(b, [sale[0]!.id], "4100");
  const x = insights(b, AS_OF, 3);
  assert.equal(x.topCustomers[0]!.amount, usdc("13.000007"));
  assert.equal(x.customersOther, 0n);
});

test("insights: top lists keep the largest few", () => {
  const x = insights(hand(), AS_OF, 3, 1);
  assert.deepEqual(x.topCustomers.map((c) => c.name), ["Thabo"]);
  assert.equal(x.customersOther, usdc("6")); // Lerato falls into the rest
});

test("insights: settlement and fee totals", () => {
  const b = hand();
  const x = insights(b, AS_OF, 3);
  assert.deepEqual(x.settlement, {
    gross: usdc("11.500007"), fees: usdc("0.1725"), net: usdc("11.327507"),
    settled: { count: 1, net: usdc("11.327507") }, inFlight: { count: 0, net: 0n }, feesInPeriod: usdc("0.1725"), feeBp: 150,
  });
  b.settlements![0]!.status = "queued";
  assert.deepEqual(insights(b, AS_OF, 3).settlement.inFlight, { count: 1, net: usdc("11.327507") });
});

test("insights: empty books give zeros, not errors", () => {
  const x = insights(emptyBooks(WALLET), AS_OF, 2);
  assert.equal(x.cash.length, 2);
  assert.deepEqual(x.owed, { total: 0n, count: 0, overdue: 0n, overdueCount: 0 });
  assert.deepEqual(x.topCustomers, []);
  assert.equal(x.settlement.feeBp, 0);
});
