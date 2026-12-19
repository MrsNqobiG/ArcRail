import assert from "node:assert/strict";
import { test } from "node:test";
import { emptyBooks } from "./books.ts";
import { usdc } from "./money.ts";
import { profitLoss } from "./reports.ts";
import { handBooks, WALLET } from "./handbooks.ts";
import { budgetAction, budgetFor, budgetVsActual, setBudget, varianceBp } from "./budgets.ts";
import { NOT_MINE } from "./xero.ts";

/** Hand budget, Jan to Mar 2026: Sales 10 a month, Operating expenses 1 a month, Software 1 in January only. */
function budgeted() {
  const b = handBooks();
  setBudget(b, "4000", "2026-01", usdc("10"), 3);
  setBudget(b, "6000", "2026-01", usdc("1"), 3);
  setBudget(b, "6200", "2026-01", usdc("1"));
  return b;
}

test("budgets: one amount per account and month, filled across months; zero removes it", () => {
  const b = budgeted();
  assert.equal(budgetFor(b, "4000", "2026-02"), usdc("10"));
  assert.equal(budgetFor(b, "4000", "2026-04"), 0n);
  setBudget(b, "4000", "2026-02", usdc("12"));
  assert.equal(budgetFor(b, "4000", "2026-02"), usdc("12"));
  assert.equal(b.budgets!.filter((x) => x.account === "4000").length, 3);
  setBudget(b, "4000", "2026-03", 0n);
  assert.equal(b.budgets!.filter((x) => x.account === "4000").length, 2);
  setBudget(b, "6000", "2026-11", usdc("1"), 3); // runs over the year end
  assert.deepEqual(b.budgets!.filter((x) => x.account === "6000").map((x) => x.month).slice(-3), ["2026-11", "2026-12", "2027-01"]);
});

test("budgets: only income and expense accounts, a real month, an amount of zero or more", () => {
  const b = emptyBooks(WALLET);
  assert.throws(() => setBudget(b, "1000", "2026-01", 1n), /income or expense/);
  assert.throws(() => setBudget(b, "9999", "2026-01", 1n), /income or expense/);
  assert.throws(() => setBudget(b, "4000", "2026-13", 1n), /month/);
  assert.throws(() => setBudget(b, "4000", "2026-1", 1n), /month/);
  assert.throws(() => setBudget(b, "4000", "2026-01", -1n), /negative/);
  assert.throws(() => setBudget(b, "4000", "2026-01", 1n, 0), /1 to 24/);
});

test("budget vs actual, Jan to Mar, by hand: variance is favourable when positive on both sides", () => {
  const b = budgeted();
  const r = budgetVsActual(b, "2026-01-01", "2026-03-31");
  assert.deepEqual(r.income.map((x) => [x.code, x.budget, x.actual, x.variance, x.varianceBp]), [
    ["4000", usdc("30"), usdc("19"), -usdc("11"), -3666], // under budget on sales: unfavourable
    ["4100", 0n, usdc("0.000007"), usdc("0.000007"), null], // no budget: no percentage
  ]);
  assert.deepEqual(r.expenses.map((x) => [x.code, x.budget, x.actual, x.variance, x.varianceBp]), [
    ["5000", 0n, usdc("3"), -usdc("3"), null],
    ["6000", usdc("3"), usdc("2"), usdc("1"), 3333], // under budget on spend: favourable
    ["6200", usdc("1"), usdc("2"), -usdc("1"), -10000],
    ["6300", 0n, usdc("0.1725"), -usdc("0.1725"), null],
  ]);
  assert.deepEqual(r.totalIncome, { budget: usdc("30"), actual: usdc("19.000007"), variance: -usdc("10.999993") });
  assert.deepEqual(r.totalExpenses, { budget: usdc("4"), actual: usdc("7.1725"), variance: -usdc("3.1725") });
  assert.deepEqual(r.netProfit, { budget: usdc("26"), actual: usdc("11.827507"), variance: -usdc("14.172493") });
  assert.equal(r.netProfit.actual, profitLoss(b, "2026-01-01", "2026-03-31").netProfit);
  assert.equal(r.totalIncome.variance + r.totalExpenses.variance, r.netProfit.variance);
});

test("budget vs actual: a single month, and months the period only partly covers count in full", () => {
  const b = budgeted();
  const feb = budgetVsActual(b, "2026-02-01", "2026-02-28");
  assert.deepEqual(feb.income.map((x) => [x.code, x.budget, x.actual]), [["4000", usdc("10"), usdc("6")], ["4100", 0n, usdc("0.000007")]]);
  assert.deepEqual(feb.months, ["2026-02"]);
  const mid = budgetVsActual(b, "2026-01-15", "2026-02-10");
  assert.deepEqual(mid.months, ["2026-01", "2026-02"]);
  assert.equal(mid.income[0]!.budget, usdc("20"));
});

test("budget vs actual: an account with a budget and no activity still shows", () => {
  const b = budgeted();
  setBudget(b, "4100", "2026-04", usdc("2"));
  const apr = budgetVsActual(b, "2026-04-01", "2026-04-30");
  assert.deepEqual(apr.income.map((x) => [x.code, x.budget, x.actual, x.variance]), [["4100", usdc("2"), 0n, -usdc("2")]]);
});

test("variance percentage: integer basis points, truncated, none without a budget", () => {
  assert.equal(varianceBp(-usdc("11"), usdc("30")), -3666);
  assert.equal(varianceBp(usdc("1"), usdc("3")), 3333);
  assert.equal(varianceBp(usdc("1"), 0n), null);
});

test("budgets: API action sets an amount typed as text, across months", () => {
  const b = emptyBooks(WALLET);
  budgetAction(b, "budget.set", { account: "4000", month: "2026-05", amount: "2.5", months: 2 });
  assert.equal(budgetFor(b, "4000", "2026-06"), usdc("2.5"));
  assert.equal(budgetAction(b, "sales.create", {}), NOT_MINE);
});
