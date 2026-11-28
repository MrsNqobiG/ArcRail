/**
 * Xero's short-term cash flow: what the next 30, 60 and 90 days look like from open invoices and bills by due date.
 * Anything already overdue is counted as due now. Money customers pay arrives net of ArcRail's fee when settlement is
 * on. Queued payouts move the merchant's own money from the collection wallet to the operating wallet, so they change
 * where the cash is, not how much there is. Pure; every figure is as at an explicit date.
 */
import { balance, feeSplit, type Books } from "./books.ts";
import { owedAsAt } from "./reports.ts";

export type Bucket = "overdue" | "30" | "60" | "90" | "later";
export interface ForecastItem { kind: "invoice" | "bill"; id: string; number: string; contact: string; dueDate: string; amount: bigint; fee: bigint; bucket: Bucket }
export interface Horizon { days: number; until: string; moneyIn: bigint; fees: bigint; moneyOut: bigint; net: bigint; closing: bigint; operatingClosing: bigint }

const addDays = (d: string, n: number) => new Date(Date.parse(d + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);

export function cashForecast(b: Books, asOf: string, horizons: number[] = [30, 60, 90]) {
  const opening = { collection: balance(b, "1000", asOf), operating: balance(b, "1020", asOf), demo: balance(b, "1010", asOf), total: 0n };
  opening.total = opening.collection + opening.operating + opening.demo;
  const feeBp = b.settlement?.feeBp ?? 0;
  const name = (id: string) => b.contacts.find((c) => c.id === id)?.name ?? id;
  const bucketOf = (due: string): Bucket => {
    if (due < asOf) return "overdue";
    for (const h of [30, 60, 90] as const) if (due <= addDays(asOf, h)) return String(h) as Bucket;
    return "later";
  };
  const items: ForecastItem[] = [];
  const ar = owedAsAt(b, "receivables", asOf), ap = owedAsAt(b, "payables", asOf);
  for (const d of b.sales) {
    const v = d.kind === "invoice" ? ar.get(d.id) ?? 0n : 0n;
    if (v > 0n) items.push({ kind: "invoice", id: d.id, number: d.number, contact: name(d.contactId), dueDate: d.dueDate, amount: v, fee: feeBp ? feeSplit(v, feeBp).fee : 0n, bucket: bucketOf(d.dueDate) });
  }
  for (const d of b.purchases) {
    const v = d.kind === "bill" ? ap.get(d.id) ?? 0n : 0n;
    if (v > 0n) items.push({ kind: "bill", id: d.id, number: d.number, contact: name(d.contactId), dueDate: d.dueDate, amount: -v, fee: 0n, bucket: bucketOf(d.dueDate) });
  }
  items.sort((x, y) => (x.dueDate === y.dueDate ? x.number.localeCompare(y.number) : x.dueDate < y.dueDate ? -1 : 1));
  const queued = (b.settlements ?? []).filter((s) => s.status !== "settled");
  const queuedPayouts = { count: queued.length, net: queued.reduce((t, s) => t + BigInt(s.net), 0n) };
  const sums = (xs: ForecastItem[]) => ({
    moneyIn: xs.reduce((t, x) => t + (x.amount > 0n ? x.amount : 0n), 0n),
    fees: xs.reduce((t, x) => t + x.fee, 0n),
    moneyOut: xs.reduce((t, x) => t + (x.amount < 0n ? -x.amount : 0n), 0n),
  });
  const rows: Horizon[] = horizons.map((days) => {
    const until = addDays(asOf, days);
    const s = sums(items.filter((x) => x.dueDate <= until));
    const net = s.moneyIn - s.fees - s.moneyOut;
    return { days, until, ...s, net, closing: opening.total + net, operatingClosing: opening.operating + queuedPayouts.net + net };
  });
  const od = sums(items.filter((x) => x.bucket === "overdue")), lt = sums(items.filter((x) => x.bucket === "later"));
  return { asOf, opening, horizons: rows, overdue: { moneyIn: od.moneyIn, moneyOut: od.moneyOut }, later: { moneyIn: lt.moneyIn, moneyOut: lt.moneyOut }, queuedPayouts, items, feeBp };
}
export type CashForecast = ReturnType<typeof cashForecast>;
