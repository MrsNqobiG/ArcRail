/**
 * Xero's tracking categories: up to two (e.g. Region, Product line), each with options. Invoice, bill and journal
 * lines carry { categoryId: optionId }; posting copies it onto the ledger line (books.ts post), so reports filter and
 * split by it straight from the ledger. Pure functions over the books.
 */
import { nextId, type Books, type Entry } from "./books.ts";
import { generalLedger, profitLoss } from "./reports.ts";
import { NOT_MINE } from "./xero.ts";

export interface TrackingOption { id: string; name: string }
export interface TrackingCategory { id: string; name: string; options: TrackingOption[] }
/** One option of a category, or `option: null` for lines with no option in that category. */
export interface TrackingFilter { category: string; option: string | null }

export const MAX_CATEGORIES = 2;
const clean = (s: unknown) => String(s ?? "").trim().replace(/\s+/g, " ").slice(0, 60);

export function mustCategory(b: Books, id: string): TrackingCategory {
  const c = b.tracking?.find((x) => x.id === id);
  if (!c) throw new Error(`No tracking category ${id}`);
  return c;
}

export function addCategory(b: Books, name: string): TrackingCategory {
  const n = clean(name);
  if (!n) throw new Error("Give the category a name");
  b.tracking ??= [];
  if (b.tracking.length >= MAX_CATEGORIES) throw new Error(`Xero allows at most two tracking categories`);
  if (b.tracking.some((c) => c.name.toLowerCase() === n.toLowerCase())) throw new Error(`${n} already exists`);
  const c: TrackingCategory = { id: nextId(b, "trk"), name: n, options: [] };
  b.tracking.push(c);
  return c;
}

export function renameCategory(b: Books, id: string, name: string): TrackingCategory {
  const c = mustCategory(b, id), n = clean(name);
  if (!n) throw new Error("Give the category a name");
  if (b.tracking!.some((x) => x.id !== id && x.name.toLowerCase() === n.toLowerCase())) throw new Error(`${n} already exists`);
  c.name = n;
  return c;
}

export function addOption(b: Books, categoryId: string, name: string): TrackingOption {
  const c = mustCategory(b, categoryId), n = clean(name);
  if (!n) throw new Error("Give the option a name");
  if (c.options.some((o) => o.name.toLowerCase() === n.toLowerCase())) throw new Error(`${c.name} already has ${n}`);
  const o = { id: nextId(b, "opt"), name: n };
  c.options.push(o);
  return o;
}

export function renameOption(b: Books, categoryId: string, id: string, name: string): TrackingOption {
  const c = mustCategory(b, categoryId), n = clean(name);
  const o = c.options.find((x) => x.id === id);
  if (!o) throw new Error(`${c.name} has no option ${id}`);
  if (!n) throw new Error("Give the option a name");
  if (c.options.some((x) => x.id !== id && x.name.toLowerCase() === n.toLowerCase())) throw new Error(`${c.name} already has ${n}`);
  o.name = n;
  return o;
}

/** Only an option no line or document uses can go; ledger history is never rewritten. */
export function deleteOption(b: Books, categoryId: string, id: string) {
  const c = mustCategory(b, categoryId);
  const used = b.entries.some((e) => e.tracking?.[categoryId] === id) || [...b.sales, ...b.purchases].some((d) => d.lines.some((l) => l.tracking?.[categoryId] === id));
  if (used) throw new Error(`${c.options.find((o) => o.id === id)?.name ?? id} is in use: rename it instead`);
  c.options = c.options.filter((o) => o.id !== id);
}

const matches = (e: Entry, f: TrackingFilter) => (f.option === null ? !e.tracking?.[f.category] : e.tracking?.[f.category] === f.option);
/** The same books with only the ledger lines that match the filter. */
export const trackedBooks = (b: Books, f?: TrackingFilter): Books => (f ? { ...b, entries: b.entries.filter((e) => matches(e, f)) } : b);

export const profitLossTracked = (b: Books, from?: string, to?: string, f?: TrackingFilter) => profitLoss(trackedBooks(b, f), from, to);
export const generalLedgerTracked = (b: Books, code: string, from?: string, to?: string, f?: TrackingFilter) => generalLedger(trackedBooks(b, f), code, from, to);

export interface SplitRow { code: string; name: string; amounts: bigint[]; total: bigint }
/** The P&L with one column per option of a category and one for unassigned lines (Xero's "split by tracking"). */
export function profitLossByTracking(b: Books, categoryId: string, from?: string, to?: string) {
  const c = mustCategory(b, categoryId);
  const columns: { id: string | null; name: string }[] = [...c.options.map((o) => ({ id: o.id, name: o.name })), { id: null, name: "Unassigned" }];
  const parts = columns.map((col) => profitLossTracked(b, from, to, { category: categoryId, option: col.id }));
  const all = profitLoss(b, from, to);
  // Accounts in chart order that move in any column: one can net to zero overall yet differ by option.
  const split = (side: "income" | "expenses"): SplitRow[] => b.accounts.flatMap((a) => {
    const amounts = parts.map((p) => p[side].find((x) => x.code === a.code)?.amount ?? 0n);
    if (amounts.every((v) => v === 0n)) return [];
    return [{ code: a.code, name: a.name, amounts, total: all[side].find((x) => x.code === a.code)?.amount ?? 0n }];
  });
  return {
    category: c.name, columns, income: split("income"), expenses: split("expenses"),
    totalIncome: parts.map((p) => p.totalIncome), totalExpenses: parts.map((p) => p.totalExpenses), netProfit: parts.map((p) => p.netProfit),
    total: { income: all.totalIncome, expenses: all.totalExpenses, netProfit: all.netProfit },
  };
}

/** "catId:optId" or "catId:none" from a URL → a filter; anything else → none. */
export function parseTrackingFilter(b: Books, raw: string | undefined): TrackingFilter | undefined {
  const [cat, opt] = (raw ?? "").split(":");
  const c = cat ? b.tracking?.find((x) => x.id === cat) : undefined;
  if (!c || !opt) return undefined;
  if (opt === "none") return { category: c.id, option: null };
  return c.options.some((o) => o.id === opt) ? { category: c.id, option: opt } : undefined;
}

type Body = Record<string, unknown>;
/** The /api/poc tracking actions. Runs inside the store's mutate(). */
export function trackingAction(b: Books, type: string, body: Body): unknown {
  const s = (k: string) => String(body[k] ?? "");
  switch (type) {
    case "tracking.category.create": return addCategory(b, s("name"));
    case "tracking.category.rename": return renameCategory(b, s("id"), s("name"));
    case "tracking.option.create": return addOption(b, s("categoryId"), s("name"));
    case "tracking.option.rename": return renameOption(b, s("categoryId"), s("id"), s("name"));
    case "tracking.option.delete": deleteOption(b, s("categoryId"), s("id")); return { ok: true };
    default: return NOT_MINE;
  }
}
