/**
 * Xero's budget manager and budget variance report: one monthly amount per income or expense account, compared with
 * the ledger's actuals. Variance is "favourable when positive" on both sides: income above budget, spend below it.
 * Amounts are bigint wei held as strings; the variance percentage is integer basis points.
 */
import type { Books } from "./books.ts";
import { usdc, w, ws, type Wei } from "./money.ts";
import { addMonths, profitLoss } from "./reports.ts";
import { NOT_MINE } from "./xero.ts";

export interface Budget { account: string; month: string; amount: Wei }

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const plType = (b: Books, code: string) => { const t = b.accounts.find((a) => a.code === code)?.type; return t === "income" || t === "expense" ? t : null; };

/** The budget for one account and month (0 when none is set). */
export const budgetFor = (b: Books, account: string, month: string): bigint => w(b.budgets?.find((x) => x.account === account && x.month === month)?.amount ?? "0");

/** Set `amount` for `months` months from `month` (Xero's "fill across"). Zero removes the month's budget. */
export function setBudget(b: Books, account: string, month: string, amount: bigint, months = 1): Budget[] {
  if (!plType(b, account)) throw new Error(`Budgets go on income or expense accounts, not ${account}`);
  if (!MONTH.test(month)) throw new Error("Choose a month (YYYY-MM)");
  if (amount < 0n) throw new Error("A budget cannot be negative");
  if (!Number.isInteger(months) || months < 1 || months > 24) throw new Error("Fill 1 to 24 months");
  b.budgets ??= [];
  const set: Budget[] = [];
  for (let i = 0; i < months; i++) {
    const m = addMonths(month + "-01", i).slice(0, 7);
    b.budgets = b.budgets.filter((x) => !(x.account === account && x.month === m));
    if (amount > 0n) { const row = { account, month: m, amount: ws(amount) }; b.budgets.push(row); set.push(row); }
  }
  b.budgets.sort((x, y) => (x.account === y.account ? x.month.localeCompare(y.month) : x.account.localeCompare(y.account)));
  return set;
}

/** variance ÷ budget in basis points, truncated toward zero; null when there is no budget to compare with. */
export const varianceBp = (variance: bigint, budget: bigint): number | null => (budget === 0n ? null : Number((variance * 10000n) / budget));

export interface VarianceRow { code: string; name: string; budget: bigint; actual: bigint; variance: bigint; varianceBp: number | null; favourable: boolean }
export interface VarianceTotal { budget: bigint; actual: bigint; variance: bigint }

/**
 * Budget against actual for [from, to]. The budget counts every month the period touches, in full (budgets are
 * monthly, as in Xero); actuals are the ledger's for the exact dates.
 */
export function budgetVsActual(b: Books, from: string, to: string) {
  const months: string[] = [];
  for (let m = from.slice(0, 7); m <= to.slice(0, 7); m = addMonths(m + "-01", 1).slice(0, 7)) months.push(m);
  const pl = profitLoss(b, from, to);
  const actualOf = (code: string) => [...pl.income, ...pl.expenses].find((r) => r.code === code)?.amount ?? 0n;
  const rows = (type: "income" | "expense"): VarianceRow[] => b.accounts.filter((a) => a.type === type).flatMap((a) => {
    const budget = months.reduce((s, m) => s + budgetFor(b, a.code, m), 0n), actual = actualOf(a.code);
    if (budget === 0n && actual === 0n) return [];
    const variance = type === "income" ? actual - budget : budget - actual;
    return [{ code: a.code, name: a.name, budget, actual, variance, varianceBp: varianceBp(variance, budget), favourable: variance >= 0n }];
  });
  const income = rows("income"), expenses = rows("expense");
  const total = (r: VarianceRow[]): VarianceTotal => ({ budget: r.reduce((s, x) => s + x.budget, 0n), actual: r.reduce((s, x) => s + x.actual, 0n), variance: r.reduce((s, x) => s + x.variance, 0n) });
  const ti = total(income), te = total(expenses);
  return { from, to, months, income, expenses, totalIncome: ti, totalExpenses: te, netProfit: { budget: ti.budget - te.budget, actual: ti.actual - te.actual, variance: ti.variance + te.variance } };
}

type Body = Record<string, unknown>;
/** The /api/poc budget actions. Runs inside the store's mutate(). */
export function budgetAction(b: Books, type: string, body: Body): unknown {
  if (type !== "budget.set") return NOT_MINE;
  const raw = String(body.amount ?? "").trim();
  return setBudget(b, String(body.account ?? ""), String(body.month ?? ""), raw ? usdc(raw) : 0n, Number(body.months ?? 1));
}
