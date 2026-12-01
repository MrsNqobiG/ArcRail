/**
 * Xero's business snapshot, straight from the ledger: cash in and out, profit trend, what customers owe and what is
 * owed to suppliers (as at a date, with overdue), the top customers and suppliers, and settlement and fee totals.
 * Pure: every figure is computed from the books and an explicit asOf, never the clock. Amounts are bigint wei.
 */
import type { Books, Entry } from "./books.ts";
import { w } from "./money.ts";
import { addMonths, cashSummary, owedAsAt, profitLoss } from "./reports.ts";

export interface MonthCash { month: string; cashIn: bigint; cashOut: bigint; net: bigint }
export interface MonthProfit { month: string; income: bigint; expenses: bigint; netProfit: bigint }
export interface Owed { total: bigint; count: number; overdue: bigint; overdueCount: number }
export interface TopContact { contactId: string; name: string; amount: bigint; owed: bigint }

const lastDayOf = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);

/** The months ending with asOf's month, oldest first ("YYYY-MM"). */
export function monthsTo(asOf: string, months: number): string[] {
  return Array.from({ length: months }, (_, i) => addMonths(asOf.slice(0, 8) + "01", i - months + 1).slice(0, 7));
}

/** What each approved document owes as at asOf (from the control account), split into total and overdue. */
export function owedSummary(b: Books, side: "receivables" | "payables", asOf: string): Owed & { byContact: Map<string, bigint> } {
  const owed = owedAsAt(b, side, asOf);
  const docs: { id: string; contactId: string; dueDate: string }[] = side === "receivables" ? b.sales.filter((d) => d.kind === "invoice") : b.purchases.filter((d) => d.kind === "bill");
  const r = { total: 0n, count: 0, overdue: 0n, overdueCount: 0, byContact: new Map<string, bigint>() };
  for (const d of docs) {
    const v = owed.get(d.id) ?? 0n;
    if (v === 0n) continue;
    r.total += v; r.count++;
    if (d.dueDate < asOf) { r.overdue += v; r.overdueCount++; }
    r.byContact.set(d.contactId, (r.byContact.get(d.contactId) ?? 0n) + v);
  }
  return r;
}

/**
 * The contact behind a ledger line: its document (invoice, credit note, bill, or their void), the invoice its receipt
 * paid, the bank rule's contact, or (for a recode) the line it moved. Undefined for fees, gas, journals and the like.
 */
export function contactOf(b: Books, e: Entry, seen = 0): string | undefined {
  if (!e.ref || seen > 20) return undefined;
  const doc = b.sales.find((d) => d.id === e.ref) ?? b.purchases.find((d) => d.id === e.ref);
  if (doc) return doc.contactId;
  const o = b.observed.find((x) => x.txHash === e.ref);
  if (o) {
    const inv = o.intentId ? b.intents.find((i) => i.id === o.intentId)?.invoiceId : undefined;
    if (inv) return b.sales.find((d) => d.id === inv)?.contactId;
    return o.ruleId ? b.rules?.find((r) => r.id === o.ruleId)?.contactId : undefined;
  }
  const src = b.entries.find((x) => x.id === e.ref);
  return src ? contactOf(b, src, seen + 1) : undefined;
}

/** Income (or expenses) in [from, to] per contact, largest first; whatever has no contact is returned as `other`. */
export function byContact(b: Books, type: "income" | "expense", from: string, to: string, owed: Map<string, bigint>, top: number) {
  const codes = new Set(b.accounts.filter((a) => a.type === type).map((a) => a.code));
  const sums = new Map<string, bigint>();
  let other = 0n;
  for (const e of b.entries) {
    if (!codes.has(e.account) || e.date < from || e.date > to) continue;
    const v = type === "income" ? -w(e.amount) : w(e.amount);
    const id = contactOf(b, e); // a fee on a customer's receipt is not spend with that customer
    const c = id && b.contacts.find((x) => x.id === id)?.kind === (type === "income" ? "customer" : "supplier") ? id : undefined;
    if (c) sums.set(c, (sums.get(c) ?? 0n) + v); else other += v;
  }
  const name = (id: string) => b.contacts.find((c) => c.id === id)?.name ?? id;
  const rows: TopContact[] = [...sums].filter(([, v]) => v !== 0n).map(([contactId, amount]) => ({ contactId, name: name(contactId), amount, owed: owed.get(contactId) ?? 0n }))
    .sort((x, y) => (x.amount === y.amount ? x.name.localeCompare(y.name) : x.amount > y.amount ? -1 : 1));
  for (const r of rows.slice(top)) other += r.amount;
  return { rows: rows.slice(0, top), other };
}

/** The whole snapshot for the `months` months ending with asOf's month. `top` caps the customer and supplier lists. */
export function insights(b: Books, asOf: string, months = 6, top = 5) {
  const list = monthsTo(asOf, months);
  const from = list[0]! + "-01", to = asOf;
  const cash: MonthCash[] = cashSummary(b, months, asOf).map((c) => ({ ...c, net: c.cashIn - c.cashOut }));
  const profit: MonthProfit[] = list.map((m) => {
    const end = lastDayOf(m) < asOf ? lastDayOf(m) : asOf;
    const p = profitLoss(b, m + "-01", end);
    return { month: m, income: p.totalIncome, expenses: p.totalExpenses, netProfit: p.netProfit };
  });
  const { byContact: arBy, ...owed } = owedSummary(b, "receivables", asOf);
  const { byContact: apBy, ...toPay } = owedSummary(b, "payables", asOf);
  const cust = byContact(b, "income", from, to, arBy, top);
  const supp = byContact(b, "expense", from, to, apBy, top);
  const st = b.settlements ?? [];
  const sum = (xs: typeof st, f: (s: (typeof st)[number]) => string) => xs.reduce((t, s) => t + w(f(s)), 0n);
  const settled = st.filter((s) => s.status === "settled"), inFlight = st.filter((s) => s.status !== "settled");
  const feesInPeriod = b.entries.filter((e) => e.account === "6300" && e.date >= from && e.date <= to).reduce((t, e) => t + w(e.amount), 0n);
  return {
    asOf, from, to, cash, profit, owed, toPay,
    topCustomers: cust.rows, customersOther: cust.other, topSuppliers: supp.rows, suppliersOther: supp.other,
    settlement: {
      gross: sum(st, (s) => s.gross), fees: sum(st, (s) => s.fee), net: sum(st, (s) => s.net),
      settled: { count: settled.length, net: sum(settled, (s) => s.net) }, inFlight: { count: inFlight.length, net: sum(inFlight, (s) => s.net) },
      feesInPeriod, feeBp: b.settlement?.feeBp ?? 0,
    },
  };
}
export type Insights = ReturnType<typeof insights>;
