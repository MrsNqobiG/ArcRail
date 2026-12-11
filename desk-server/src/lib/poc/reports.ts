/** Reports straight from the ledger, the way Xero shows them. All amounts are bigint wei. */
import { balance, outstanding, type Books } from "./books.ts";
import { w } from "./money.ts";

const inRange = (d: string, from?: string, to?: string) => (!from || d >= from) && (!to || d <= to);
const sumAcct = (b: Books, code: string, from?: string, to?: string) =>
  b.entries.filter((e) => e.account === code && inRange(e.date, from, to)).reduce((s, e) => s + w(e.amount), 0n);

export interface ReportRow { code: string; name: string; amount: bigint }

export function profitLoss(b: Books, from?: string, to?: string) {
  const rows = (type: "income" | "expense") => b.accounts.filter((a) => a.type === type)
    .map((a) => ({ code: a.code, name: a.name, amount: type === "income" ? -sumAcct(b, a.code, from, to) : sumAcct(b, a.code, from, to) }))
    .filter((r) => r.amount !== 0n);
  const income = rows("income"), expenses = rows("expense");
  const totalIncome = income.reduce((s, r) => s + r.amount, 0n), totalExpenses = expenses.reduce((s, r) => s + r.amount, 0n);
  return { income, expenses, totalIncome, totalExpenses, netProfit: totalIncome - totalExpenses };
}

export function balanceSheet(b: Books, to?: string) {
  const rows = (type: "asset" | "liability" | "equity", sign: bigint) => b.accounts.filter((a) => a.type === type)
    .map((a) => ({ code: a.code, name: a.name, amount: sign * balance(b, a.code, to) })).filter((r) => r.amount !== 0n);
  const assets = rows("asset", 1n), liabilities = rows("liability", -1n), equity = rows("equity", -1n);
  const earnings = profitLoss(b, undefined, to).netProfit;
  equity.push({ code: "—", name: "Current earnings", amount: earnings });
  const t = (r: ReportRow[]) => r.reduce((s, x) => s + x.amount, 0n);
  return { assets, liabilities, equity, totalAssets: t(assets), totalLiabilities: t(liabilities), totalEquity: t(equity) };
}

export function trialBalance(b: Books, to?: string) {
  const rows = b.accounts.map((a) => { const v = balance(b, a.code, to); return { code: a.code, name: a.name, debit: v > 0n ? v : 0n, credit: v < 0n ? -v : 0n }; })
    .filter((r) => r.debit || r.credit);
  return { rows, debit: rows.reduce((s, r) => s + r.debit, 0n), credit: rows.reduce((s, r) => s + r.credit, 0n) };
}

export const BUCKETS = ["Current", "1–30 days", "31–60 days", "61–90 days", "90+ days"] as const;
/**
 * What each document still owed at the end of asOf, from the control account's own entries (1100 or 2000) up to that
 * date: issue, payments, credit notes and voids each count on their own date, so a past "as at" ties to the balance sheet.
 */
export function owedAsAt(b: Books, side: "receivables" | "payables", asOf: string): Map<string, bigint> {
  const control = side === "receivables" ? "1100" : "2000";
  const docOf = new Map<string, string>(); // entry ref -> the document it moves
  if (side === "receivables") {
    for (const d of b.sales) docOf.set(d.id, d.kind === "credit_note" ? d.appliesTo ?? d.id : d.id);
    for (const o of b.observed) { const inv = o.intentId && b.intents.find((i) => i.id === o.intentId)?.invoiceId; if (inv) docOf.set(o.txHash, inv); }
  } else for (const d of b.purchases) docOf.set(d.id, d.id);
  const owed = new Map<string, bigint>();
  for (const e of b.entries) {
    const id = e.account === control && e.date <= asOf && e.ref ? docOf.get(e.ref) : undefined;
    if (id) owed.set(id, (owed.get(id) ?? 0n) + (side === "receivables" ? w(e.amount) : -w(e.amount)));
  }
  return owed;
}

export function aged(b: Books, side: "receivables" | "payables", asOf = new Date().toISOString().slice(0, 10)) {
  const owed = owedAsAt(b, side, asOf);
  const docs: { contactId: string; dueDate: string; id: string }[] = side === "receivables" ? b.sales.filter((d) => d.kind === "invoice") : b.purchases.filter((d) => d.kind === "bill");
  const byContact = new Map<string, bigint[]>();
  for (const d of docs) {
    const due = owed.get(d.id) ?? 0n;
    if (due === 0n) continue;
    const days = Math.floor((Date.parse(asOf) - Date.parse(d.dueDate)) / 864e5);
    const i = days <= 0 ? 0 : days <= 30 ? 1 : days <= 60 ? 2 : days <= 90 ? 3 : 4;
    const row = byContact.get(d.contactId) ?? [0n, 0n, 0n, 0n, 0n];
    row[i]! += due;
    byContact.set(d.contactId, row);
  }
  const rows = [...byContact].map(([contactId, buckets]) => ({ contact: b.contacts.find((c) => c.id === contactId)?.name ?? contactId, buckets, total: buckets.reduce((s, x) => s + x, 0n) }));
  const totals = BUCKETS.map((_, i) => rows.reduce((s, r) => s + r.buckets[i]!, 0n));
  return { rows, totals, total: totals.reduce((s, x) => s + x, 0n) };
}

export function vat201(b: Books, from?: string, to?: string) {
  const output = -sumAcct(b, "2100", from, to), input = sumAcct(b, "1300", from, to);
  return { output, input, net: output - input };
}

const CASH = new Set(["1000", "1010", "1020"]);
/** Cash in and out per month for the `months` months ending with asOf's month (default: this month). */
export function cashSummary(b: Books, months = 6, asOf?: string) {
  const out: { month: string; cashIn: bigint; cashOut: bigint }[] = [];
  const now = asOf ? new Date(asOf + "T00:00:00Z") : new Date();
  for (let i = months - 1; i >= 0; i--) {
    const m = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1)).toISOString().slice(0, 7);
    let cashIn = 0n, cashOut = 0n;
    // Net per transaction across the merchant's wallets: a transfer between them (a settlement payout) is not cash in or out.
    const net = new Map<string, bigint>();
    for (const e of b.entries) if (CASH.has(e.account) && e.date.startsWith(m) && (!asOf || e.date <= asOf) && !e.memo.startsWith("Opening")) net.set(e.txn, (net.get(e.txn) ?? 0n) + w(e.amount));
    for (const v of net.values()) { if (v > 0n) cashIn += v; else cashOut -= v; }
    out.push({ month: m, cashIn, cashOut });
  }
  return out;
}

export function generalLedger(b: Books, code: string, from?: string, to?: string) {
  let running = from ? balance(b, code, prevDay(from)) : 0n;
  const opening = running;
  // Date order (stable within a day), so back-dated lines such as recodes run in their place.
  const rows = b.entries.filter((e) => e.account === code && inRange(e.date, from, to)).sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0)).map((e) => { running += w(e.amount); return { ...e, running }; });
  return { opening, rows, closing: running };
}
const prevDay = (d: string) => new Date(Date.parse(d) - 864e5).toISOString().slice(0, 10);

/** Every Xero dashboard widget, plus the crypto-only cards. */
/** Plain words for each wallet on the dashboard and in Accounting. */
export const WALLET_LABEL: Record<string, string> = {
  "1000": "Collection wallet: customers pay in here",
  "1020": "Operating wallet: your payouts land here; bills are paid from it",
  "1010": "Operating wallet (demo history)",
};

export function dashboard(b: Books, asOf = new Date().toISOString().slice(0, 10)) {
  const inv = b.sales.filter((d) => d.kind === "invoice");
  const bills = b.purchases.filter((d) => d.kind === "bill");
  const group = <T extends { total: string }>(xs: T[], f: (x: T) => bigint) => ({ count: xs.length, total: xs.reduce((s, x) => s + f(x), 0n) });
  const in30 = new Date(Date.parse(asOf) + 30 * 864e5).toISOString().slice(0, 10);
  const pl = profitLoss(b, asOf.slice(0, 7) + "-01", asOf);
  const debtors = inv.filter((d) => ["awaiting_payment", "partly_paid", "overdue"].includes(d.status));
  const sales30 = profitLoss(b, new Date(Date.parse(asOf) - 90 * 864e5).toISOString().slice(0, 10), asOf).totalIncome;
  const ar = debtors.reduce((s, d) => s + outstanding(d), 0n);
  return {
    // Collection wallet, then the operating wallet beside it, then demo history.
    wallets: ["1000", "1020", "1010"].map((c) => b.accounts.find((a) => a.code === c)).filter((a): a is NonNullable<typeof a> => !!a).map((a) => ({
      code: a.code, name: a.name, live: !!a.live, ledger: balance(b, a.code), label: WALLET_LABEL[a.code] ?? a.name,
      toReconcile: a.live ? b.exceptions.filter((e) => !e.resolvedAt).length + b.observed.filter((o) => !o.outcome).length : 0,
    })),
    invoicesOwed: {
      draft: group(inv.filter((d) => d.status === "draft" || d.status === "awaiting_approval"), (d) => w(d.total)),
      awaiting: group(inv.filter((d) => d.status === "awaiting_payment" || d.status === "partly_paid"), outstanding),
      overdue: group(inv.filter((d) => d.status === "overdue"), outstanding),
      ageing: aged(b, "receivables", asOf).totals,
    },
    billsToPay: {
      draft: group(bills.filter((d) => d.status === "draft" || d.status === "awaiting_approval"), (d) => w(d.total)),
      awaiting: group(bills.filter((d) => d.status === "awaiting_payment" && d.dueDate >= asOf), outstanding),
      overdue: group(bills.filter((d) => d.status === "awaiting_payment" && d.dueDate < asOf), outstanding),
    },
    cash: cashSummary(b),
    watchlist: ["4000", "6000", "6100", "6200"].map((code) => ({ code, name: b.accounts.find((a) => a.code === code)!.name, month: sumAbs(b, code, asOf.slice(0, 7) + "-01", asOf), ytd: sumAbs(b, code, asOf.slice(0, 4) + "-01-01", asOf) })),
    performance: { income: pl.totalIncome, expenses: pl.totalExpenses, netProfit: pl.netProfit, debtorDays: sales30 > 0n ? Number((ar * 90n) / sales30) : 0 },
    vatDue: vat201(b).net,
    forecast: {
      incoming: debtors.filter((d) => d.dueDate <= in30).reduce((s, d) => s + outstanding(d), 0n),
      outgoing: bills.filter((d) => d.status === "awaiting_payment" && d.dueDate <= in30).reduce((s, d) => s + outstanding(d), 0n),
    },
    risk: { held: b.observed.filter((o) => o.outcome === "held").length, blocked: b.observed.filter((o) => o.outcome === "blocked").length },
    exceptions: b.exceptions.filter((e) => !e.resolvedAt).length,
    lastClose: b.closes.at(-1) ?? null,
  };
}
const sumAbs = (b: Books, code: string, from: string, to: string) => { const v = sumAcct(b, code, from, to); return v < 0n ? -v : v; };

/* ---------- drill-down ---------- */
/** The GL period behind a report row: period reports use their range, as-at reports run from the first entry. */
export function drillRange(report: string, from?: string, to?: string): { from?: string; to?: string } {
  return report === "profit-loss" ? { from, to } : { from: undefined, to };
}
/* ---------- comparison periods ---------- */
export type CompareMode = "previous" | "year";
const ymd = (t: number) => new Date(t).toISOString().slice(0, 10);
const utc = (d: string) => Date.parse(d + "T00:00:00Z");
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate(); // m is 0-based
/** Shift a date by whole months, clamping to the month end (31 Mar − 1 month = 28 Feb). */
export function addMonths(d: string, n: number): string {
  const [y, m, day] = d.split("-").map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1 + n, 1));
  return ymd(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), Math.min(day, lastDay(t.getUTCFullYear(), t.getUTCMonth()))));
}
const isMonthEnd = (d: string) => { const [y, m, day] = d.split("-").map(Number) as [number, number, number]; return day === lastDay(y, m - 1); };
/**
 * The period to compare against. "previous": whole calendar months shift back by their count (Mar → Feb),
 * any other range shifts back by its own length in days. "year": the same dates one year earlier.
 */
export function comparisonRange(from: string, to: string, mode: CompareMode): { from: string; to: string } {
  if (mode === "year") return { from: addMonths(from, -12), to: addMonths(to, -12) };
  if (from.endsWith("-01") && isMonthEnd(to)) {
    const months = (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5, 7)) - Number(from.slice(5, 7)) + 1;
    const end = addMonths(to.slice(0, 8) + "01", -months);
    return { from: addMonths(from, -months), to: end.slice(0, 8) + String(lastDay(Number(end.slice(0, 4)), Number(end.slice(5, 7)) - 1)).padStart(2, "0") };
  }
  const days = (utc(to) - utc(from)) / 864e5 + 1;
  return { from: ymd(utc(from) - days * 864e5), to: ymd(utc(from) - 864e5) };
}
/** As-at reports compare against one month earlier ("previous") or one year earlier, month ends clamped. */
export const priorAsAt = (to: string, mode: CompareMode) => {
  const d = addMonths(to, mode === "year" ? -12 : -1);
  return isMonthEnd(to) ? d.slice(0, 8) + String(lastDay(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1)).padStart(2, "0") : d;
};

export interface CmpRow { code: string; name: string; amount: bigint; prior: bigint; change: bigint }
export interface CmpTotal { amount: bigint; prior: bigint; change: bigint }
const cmpTotal = (amount: bigint, prior: bigint): CmpTotal => ({ amount, prior, change: amount - prior });
/** Union rows by code in chart order, so an account used in only one period still shows. */
function mergeRows(b: Books, cur: ReportRow[], old: ReportRow[]): CmpRow[] {
  const codes = new Set([...cur, ...old].map((r) => r.code));
  const order = (c: string) => { const i = b.accounts.findIndex((a) => a.code === c); return i < 0 ? 1e9 : i; };
  return [...codes].sort((x, y) => order(x) - order(y)).map((code) => {
    const a = cur.find((r) => r.code === code)?.amount ?? 0n, p = old.find((r) => r.code === code)?.amount ?? 0n;
    const name = cur.find((r) => r.code === code)?.name ?? old.find((r) => r.code === code)!.name;
    return { code, name, amount: a, prior: p, change: a - p };
  });
}
export function profitLossCompare(b: Books, from: string | undefined, to: string | undefined, pFrom: string, pTo: string) {
  const c = profitLoss(b, from, to), p = profitLoss(b, pFrom, pTo);
  return {
    income: mergeRows(b, c.income, p.income), expenses: mergeRows(b, c.expenses, p.expenses),
    totalIncome: cmpTotal(c.totalIncome, p.totalIncome), totalExpenses: cmpTotal(c.totalExpenses, p.totalExpenses), netProfit: cmpTotal(c.netProfit, p.netProfit),
  };
}
export function balanceSheetCompare(b: Books, to: string, priorTo: string) {
  const c = balanceSheet(b, to), p = balanceSheet(b, priorTo);
  return {
    assets: mergeRows(b, c.assets, p.assets), liabilities: mergeRows(b, c.liabilities, p.liabilities), equity: mergeRows(b, c.equity, p.equity),
    totalAssets: cmpTotal(c.totalAssets, p.totalAssets), totalLiabilities: cmpTotal(c.totalLiabilities, p.totalLiabilities), totalEquity: cmpTotal(c.totalEquity, p.totalEquity),
  };
}

export const drillHref =(code: string, from?: string, to?: string) =>
  `/app/reports?name=general-ledger&account=${encodeURIComponent(code)}&from=${from ?? ""}&to=${to ?? ""}`;
