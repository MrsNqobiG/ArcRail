/**
 * Xero-parity features for the merchant app: bank rule management, find and recode,
 * repeating invoices, the public invoice view and products/services.
 * Pure functions over the books, like books.ts, so they are testable without a server.
 */
import { addBankRule, applyBankRules, createSales, nextId, outstanding, post, type Books, type Entry, type SalesDoc, fmtQty, lineNet, qty4Of } from "./books.ts";
import { addMonths } from "./reports.ts";
import { MICRO, ONE, usdc, w, type Wei } from "./money.ts";

type Body = Record<string, unknown>;
const s = (x: unknown) => String(x ?? "").trim();
const amt = (x: unknown) => (s(x) ? usdc(s(x)).toString() : undefined);

/** A marker for "this action is not one of mine", so api.server.ts can fall through to its own switch. */
export const NOT_MINE = Symbol("not mine");

/** The /api/poc actions this module owns. Runs inside the store's mutate(). */
export function xeroAction(b: Books, type: string, body: Body): unknown {
  switch (type) {
    case "rule.create": {
      const r = addBankRule(b, { name: s(body.name), from: s(body.from) || undefined, min: amt(body.min), max: amt(body.max), account: s(body.account), contactId: s(body.contactId) || undefined });
      return { rule: r, applied: applyBankRules(b) };
    }
    case "rule.delete": b.rules = (b.rules ?? []).filter((r) => r.id !== s(body.id)); return { ok: true };
    case "rule.apply": return { applied: applyBankRules(b) };
    case "entries.find": return findEntries(b, { account: s(body.account) || undefined, from: s(body.from) || undefined, to: s(body.to) || undefined, memo: s(body.memo) || undefined, min: amt(body.min), max: amt(body.max) });
    case "entries.recode": return { txns: recode(b, (Array.isArray(body.ids) ? body.ids : []).map(s), s(body.account)) };
    case "repeating.generate": return generateDue(b, s(body.asOf) || new Date().toISOString().slice(0, 10));
    case "invoice.share": return { token: shareInvoice(b, s(body.id)) };
    case "item.create": return addItem(b, { code: s(body.code), name: s(body.name), unit: amt(body.unit) ?? "0", vatBp: Number(s(body.vatBp) || 1500), account: s(body.account), side: body.side === "purchases" ? "purchases" : "sales" });
    case "item.delete": b.items = (b.items ?? []).filter((i) => i.id !== s(body.id)); return { ok: true };
    default: return NOT_MINE;
  }
}

/* ---------- find and recode ---------- */
export interface EntryQuery { account?: string; from?: string; to?: string; memo?: string; min?: Wei; max?: Wei }
const abs = (x: bigint) => (x < 0n ? -x : x);

/** Search posted entries. Amounts compare by absolute value, so a credit of 1.20 matches "1 to 1.2". */
export function findEntries(b: Books, q: EntryQuery): Entry[] {
  const memo = q.memo?.toLowerCase();
  return b.entries.filter((e) => (!q.account || e.account === q.account) && (!q.from || e.date >= q.from) && (!q.to || e.date <= q.to)
    && (!memo || e.memo.toLowerCase().includes(memo)) && (q.min === undefined || abs(w(e.amount)) >= w(q.min)) && (q.max === undefined || abs(w(e.amount)) <= w(q.max)));
}

/** Wallets, receivables, payables, tax and suspense follow documents and the chain, so they are never recoded by hand. */
export const RECODE_BLOCKED = new Set(["1000", "1010", "1020", "1100", "1300", "2000", "2100", "2150", "2160"]);
const RECODE_MEMO = "Recode ";

/** Why a posted line cannot be recoded, or null if it can. */
export function cannotRecode(b: Books, e: Entry): string | null {
  if (RECODE_BLOCKED.has(e.account)) return `${e.account} is a control account: change the document or transaction instead`;
  const src = e.memo.startsWith(RECODE_MEMO) && e.ref ? b.entries.find((x) => x.id === e.ref) : undefined;
  if (src && src.account === e.account) return `${e.id} is the reversal half of a recode`;
  if (b.entries.some((x) => x.ref === e.id && x.memo.startsWith(RECODE_MEMO))) return `${e.id} is already recoded`;
  return null;
}

/**
 * Move selected lines to another account. Each line gets one balanced journal on its original date:
 * reverse it on the old account, repost it on the new one. History is never edited. All or nothing.
 */
export function recode(b: Books, ids: string[], to: string): string[] {
  if (!b.accounts.some((a) => a.code === to)) throw new Error(`Unknown account ${to}`);
  if (RECODE_BLOCKED.has(to)) throw new Error(`Cannot recode to ${to}: it is a control account`);
  const lines = ids.map((id) => {
    const e = b.entries.find((x) => x.id === id);
    if (!e) throw new Error(`No entry ${id}`);
    const why = cannotRecode(b, e);
    if (why) throw new Error(why);
    if (e.account === to) throw new Error(`${e.id} is already on ${to}`);
    return e;
  });
  if (new Set(ids).size !== ids.length) throw new Error("The same line is selected twice");
  return lines.map((e) => post(b, `${RECODE_MEMO}${e.account} → ${to}: ${e.memo}`, [{ account: e.account, amount: -w(e.amount), tracking: e.tracking }, { account: to, amount: w(e.amount), tracking: e.tracking }], e.id, e.date));
}

/* ---------- repeating invoices ---------- */
const isTemplate = (d: SalesDoc) => d.kind === "invoice" && d.repeating === "monthly" && !d.repeatOf && d.status !== "void" && d.status !== "draft" && d.status !== "awaiting_approval";
const dayMs = 864e5;
const addDays = (d: string, n: number) => new Date(Date.parse(d + "T00:00:00Z") + n * dayMs).toISOString().slice(0, 10);

/** The k-th repeat of a template, always counted from its original issue date so month ends clamp without drifting. */
const repeatDate = (t: SalesDoc, k: number) => addMonths(t.issueDate, k);

/** The next issue date a template will generate, skipping periods already generated. */
export function nextRepeat(b: Books, t: SalesDoc): string {
  const done = new Set(b.sales.filter((d) => d.repeatOf === t.id).map((d) => d.period));
  let k = 1;
  while (done.has(repeatDate(t, k).slice(0, 7))) k++;
  return repeatDate(t, k);
}

/** Create a draft for every repeat period due on or before asOf. Idempotent: one draft per template per month. */
export function generateDue(b: Books, asOf: string): SalesDoc[] {
  const made: SalesDoc[] = [];
  for (const t of b.sales.filter(isTemplate)) {
    const terms = Math.round((Date.parse(t.dueDate) - Date.parse(t.issueDate)) / dayMs);
    for (let k = 1, next = repeatDate(t, 1); next <= asOf; next = repeatDate(t, ++k)) {
      const period = next.slice(0, 7);
      if (b.sales.some((d) => d.repeatOf === t.id && d.period === period)) continue;
      const d = createSales(b, { kind: "invoice", contactId: t.contactId, issueDate: next, dueDate: addDays(next, terms), lines: t.lines.map((l) => ({ ...l })), reference: `Repeats ${t.number} (${period})` });
      d.repeatOf = t.id; d.period = period;
      // A rand invoice repeats in rand at its own frozen demo rate (same lines, same total); settlement choice carries over.
      if (t.currency === "ZAR") { d.currency = "ZAR"; d.zarRate = t.zarRate; d.zarTotalCents = t.zarTotalCents; }
      if (t.settleIn) d.settleIn = t.settleIn;
      made.push(d);
    }
  }
  return made;
}

/* ---------- public online invoice ---------- */
export interface PublicInvoice {
  org: { name: string }; number: string; contact: string; issueDate: string; dueDate: string; status: string; reference: string | null;
  lines: { description: string; qty: string; unit: Wei; vatBp: number; amount: Wei }[];
  subtotal: Wei; vat: Wei; total: Wei; paid: Wei; credited: Wei; outstanding: Wei;
  payment: { intentId: string; secret?: string; amount: Wei; status: string } | null;
}
const HIDDEN = new Set(["draft", "awaiting_approval", "void"]);

const shareable = (d: SalesDoc | undefined): d is SalesDoc => !!d && d.kind === "invoice" && !HIDDEN.has(d.status);

/** The invoice's public link token: 128 random bits, issued once, so links cannot be guessed from invoice numbers or ids. */
export function shareInvoice(b: Books, id: string): string {
  const d = b.sales.find((x) => x.id === id);
  if (!shareable(d)) throw new Error("No such invoice");
  if (!d.shareToken) {
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
    d.shareToken = btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  return d.shareToken;
}

/**
 * What the customer's online invoice may show, and nothing else: no account codes, contact details,
 * wallets or other documents. Looked up by share token only. Read-only: it never creates a payment request.
 */
export function publicInvoice(b: Books, token: string): PublicInvoice {
  const d = token ? b.sales.find((x) => x.shareToken === token) : undefined;
  if (!shareable(d)) throw new Error("No such invoice");
  const i = d.intentId ? b.intents.find((x) => x.id === d.intentId && (x.status === "open" || x.status === "partly_paid")) : undefined;
  const due = outstanding(d);
  return {
    org: { name: b.org.name }, number: d.number, contact: b.contacts.find((c) => c.id === d.contactId)?.name ?? "", issueDate: d.issueDate, dueDate: d.dueDate,
    status: d.status, reference: d.reference ?? null,
    lines: d.lines.map((l) => ({ description: l.description, qty: fmtQty(qty4Of(l)), unit: l.unit, vatBp: l.vatBp, amount: lineNet(l).toString() })),
    subtotal: d.subtotal, vat: d.vat, total: d.total, paid: d.paid, credited: d.credited, outstanding: (due > 0n ? due : 0n).toString(),
    payment: i ? { intentId: i.id, secret: i.secret, amount: i.amount, status: i.status } : null,
  };
}

/* ---------- products and services ---------- */
export interface Item { id: string; code: string; name: string; unit: Wei; vatBp: number; account: string; side: "sales" | "purchases" }

/** wei -> "1250.5": exact to the micro-USDC, no grouping, so usdc() reads it back unchanged. */
export function plainUsdc(v: Wei | bigint): string {
  const x = w(v), neg = x < 0n, a = neg ? -x : x;
  const frac = ((a % ONE) / MICRO).toString().padStart(6, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${a / ONE}${frac ? "." + frac : ""}`;
}

export function addItem(b: Books, it: Omit<Item, "id">): Item {
  const code = it.code.trim(), name = it.name.trim();
  if (!code || !name) throw new Error("An item needs a code and a name");
  if ((b.items ?? []).some((x) => x.code.toLowerCase() === code.toLowerCase())) throw new Error(`Item code ${code} is already used`);
  const acct = b.accounts.find((a) => a.code === it.account);
  const want = it.side === "sales" ? "income" : "expense";
  if (!acct || acct.type !== want) throw new Error(`A ${it.side} item must use an ${want} account`);
  if (it.vatBp !== 0 && it.vatBp !== 1500) throw new Error("VAT must be 15% or zero-rated");
  if (w(it.unit) < 0n) throw new Error("The price cannot be negative");
  const item: Item = { id: nextId(b, "item"), code, name, unit: w(it.unit).toString(), vatBp: it.vatBp, account: it.account, side: it.side };
  (b.items ??= []).push(item);
  return item;
}

/** A document line, in the editor's string form, filled from an item. */
export const lineFromItem = (it: Item, qty: string | number = "1") => ({ description: it.name, qty: String(qty).trim() || "1", unit: plainUsdc(it.unit), vatBp: String(it.vatBp), account: it.account });
