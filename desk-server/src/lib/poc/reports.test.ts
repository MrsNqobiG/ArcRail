import assert from "node:assert/strict";
import { test } from "node:test";
import { approvePurchase, approveSales, createPurchase, createSales, emptyBooks, post, type Books } from "./books.ts";
import { usdc } from "./money.ts";
import { balanceSheet, balanceSheetCompare, comparisonRange, drillHref, drillRange, generalLedger, priorAsAt, profitLoss, profitLossCompare, trialBalance } from "./reports.ts";

const WALLET = "0x00000000000000000000000000000000000c0111";

function books(): Books {
  const b = emptyBooks(WALLET);
  b.contacts.push({ id: "c1", name: "Thabo", kind: "customer" }, { id: "s1", name: "Cloud", kind: "supplier" });
  post(b, "Opening", [{ account: "1010", amount: usdc("100") }, { account: "3000", amount: -usdc("100") }], undefined, "2025-12-01");
  const inv = createSales(b, { kind: "invoice", contactId: "c1", issueDate: "2026-01-10", dueDate: "2026-02-10", lines: [{ description: "Work", qty: 1, unit: usdc("10").toString(), vatBp: 1500, account: "4000" }] });
  approveSales(b, inv.id);
  const inv2 = createSales(b, { kind: "invoice", contactId: "c1", issueDate: "2026-03-05", dueDate: "2026-04-05", lines: [{ description: "More", qty: 1, unit: usdc("4").toString(), vatBp: 0, account: "4000" }] });
  approveSales(b, inv2.id);
  const bill = createPurchase(b, { kind: "bill", contactId: "s1", issueDate: "2026-02-15", dueDate: "2026-03-15", lines: [{ description: "Hosting", qty: 1, unit: usdc("2").toString(), vatBp: 1500, account: "6200" }] });
  approvePurchase(b, bill.id);
  return b;
}

/** GL movement in [from, to] (or closing balance for as-at) must equal the report row once the row's sign is undone. */
const glMovement = (b: Books, code: string, from?: string, to?: string) => { const g = generalLedger(b, code, from, to); return g.closing - g.opening; };

test("drill-down: href carries report period, as-at reports link from the beginning", () => {
  assert.equal(drillHref("4000", "2026-01-01", "2026-03-31"), "/app/reports?name=general-ledger&account=4000&from=2026-01-01&to=2026-03-31");
  assert.equal(drillHref("1100", undefined, "2026-03-31"), "/app/reports?name=general-ledger&account=1100&from=&to=2026-03-31");
  assert.deepEqual(drillRange("profit-loss", "2026-01-01", "2026-03-31"), { from: "2026-01-01", to: "2026-03-31" });
  assert.deepEqual(drillRange("balance-sheet", "2026-01-01", "2026-03-31"), { from: undefined, to: "2026-03-31" });
  assert.deepEqual(drillRange("trial-balance", "2026-01-01", "2026-03-31"), { from: undefined, to: "2026-03-31" });
});

test("drill-down: every P&L row ties to its general ledger for the period", () => {
  const b = books();
  const from = "2026-02-01", to = "2026-03-31";
  const pl = profitLoss(b, from, to);
  assert.ok(pl.income.length && pl.expenses.length);
  for (const r of pl.income) assert.equal(-glMovement(b, r.code, from, to), r.amount, r.code);
  for (const r of pl.expenses) assert.equal(glMovement(b, r.code, from, to), r.amount, r.code);
});

test("drill-down: every balance sheet and trial balance row ties to its general ledger closing", () => {
  const b = books();
  const to = "2026-02-28";
  const { from } = drillRange("balance-sheet", "2026-01-01", to);
  const bs = balanceSheet(b, to);
  for (const r of bs.assets) assert.equal(generalLedger(b, r.code, from, to).closing, r.amount, r.code);
  for (const r of [...bs.liabilities, ...bs.equity.filter((x) => x.code !== "—")]) assert.equal(-generalLedger(b, r.code, from, to).closing, r.amount, r.code);
  for (const r of trialBalance(b, to).rows) assert.equal(generalLedger(b, r.code, from, to).closing, r.debit - r.credit, r.code);
});

test("comparison ranges: previous period has the same length; last year and month shifts clamp month ends", () => {
  assert.deepEqual(comparisonRange("2026-02-01", "2026-03-31", "previous"), { from: "2025-12-01", to: "2026-01-31" }); // whole months
  assert.deepEqual(comparisonRange("2026-03-01", "2026-03-31", "previous"), { from: "2026-02-01", to: "2026-02-28" });
  assert.deepEqual(comparisonRange("2026-03-10", "2026-03-19", "previous"), { from: "2026-02-28", to: "2026-03-09" }); // 10 days before
  assert.deepEqual(comparisonRange("2026-01-01", "2026-11-27", "year"), { from: "2025-01-01", to: "2025-11-27" });
  assert.deepEqual(comparisonRange("2024-02-01", "2024-02-29", "year"), { from: "2023-02-01", to: "2023-02-28" });
  assert.equal(priorAsAt("2026-03-31", "previous"), "2026-02-28");
  assert.equal(priorAsAt("2024-02-29", "year"), "2023-02-28");
});

test("P&L comparison: both columns and the change, including accounts used in only one period", () => {
  const b = books();
  const cur = { from: "2026-03-01", to: "2026-03-31" }, prior = comparisonRange(cur.from, cur.to, "previous");
  const r = profitLossCompare(b, cur.from, cur.to, prior.from, prior.to);
  const sales = r.income.find((x) => x.code === "4000")!;
  assert.deepEqual([sales.amount, sales.prior, sales.change], [usdc("4"), 0n, usdc("4")]);
  const hosting = r.expenses.find((x) => x.code === "6200")!; // only in the prior period (Feb)
  assert.deepEqual([hosting.amount, hosting.prior, hosting.change], [0n, usdc("2"), -usdc("2")]);
  assert.equal(r.netProfit.amount, profitLoss(b, cur.from, cur.to).netProfit);
  assert.equal(r.netProfit.prior, profitLoss(b, prior.from, prior.to).netProfit);
  assert.equal(r.netProfit.change, r.netProfit.amount - r.netProfit.prior);
});

test("balance sheet comparison: rows union by code and totals match each as-at sheet", () => {
  const b = books();
  const r = balanceSheetCompare(b, "2026-03-31", "2026-01-31");
  const now = balanceSheet(b, "2026-03-31"), then = balanceSheet(b, "2026-01-31");
  assert.equal(r.totalAssets.amount, now.totalAssets);
  assert.equal(r.totalAssets.prior, then.totalAssets);
  const ap = r.liabilities.find((x) => x.code === "2000")!; // bill arrives in Feb
  assert.deepEqual([ap.amount, ap.prior], [usdc("2.3"), 0n]);
  assert.equal(r.totalAssets.amount, r.totalLiabilities.amount + r.totalEquity.amount);
  assert.equal(r.totalAssets.prior, r.totalLiabilities.prior + r.totalEquity.prior);
});
