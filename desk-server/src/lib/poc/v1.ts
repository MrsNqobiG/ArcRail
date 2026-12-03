/**
 * Merchant API v1, the resource layer: pure functions over one merchant's books. No network, no database, no clock
 * beyond the books' own. Amounts are bigint wei in the books and decimal strings on the wire, never floats.
 */
import {
  approveSales, createIntent, createIntentCovering, createSales, expireIntent, markDuplicatePayout, mustRefund, mustSales, outstanding,
  parseQty, voidSales, expireIntentsOfVoided, type Books, type Contact, type Intent, type Line, type Refund, type SalesDoc, type Settlement,
} from "./books.ts";
import { minimalContact } from "./compliance/privacy.ts";
import { formatUsdc } from "../arcrail/policy.ts";
import { usdc } from "./money.ts";

export class ApiError extends Error {
  status: number;
  code: string;
  param?: string;
  constructor(status: number, code: string, message: string, param?: string) { super(message); this.status = status; this.code = code; this.param = param; }
}
export const bad = (message: string, param?: string) => new ApiError(400, "invalid_request", message, param);
export const notFound = (what: string, id: string) => new ApiError(404, "not_found", `No such ${what}: ${id}`);

const wei = (v: unknown) => (v === undefined || v === null ? null : String(v));
const usd = (v: unknown) => (v === undefined || v === null ? null : formatUsdc(BigInt(String(v))));

/* ── lists: newest first, cursor = the last id of the previous page ── */
export interface Page<T> { object: "list"; data: T[]; has_more: boolean; next_cursor: string | null }
export function paginate<T extends { id: string }>(items: T[], query: URLSearchParams, filter: (x: T) => boolean = () => true): Page<T> {
  const lim = query.get("limit");
  const limit = lim === null ? 20 : Number(lim);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw bad("limit must be a whole number from 1 to 100", "limit");
  const all = items.filter(filter).reverse();
  const cur = query.get("cursor");
  let start = 0;
  if (cur) {
    const id = Buffer.from(cur, "base64url").toString("utf8");
    const at = all.findIndex((x) => x.id === id);
    if (at < 0) throw bad("cursor is not valid (or the item is gone)", "cursor");
    start = at + 1;
  }
  const data = all.slice(start, start + limit);
  const more = start + limit < all.length;
  return { object: "list", data, has_more: more, next_cursor: more && data.length ? Buffer.from(data.at(-1)!.id).toString("base64url") : null };
}

/* ── shapes ── */
export const customerOut = (c: Contact) => ({ id: c.id, object: "customer", name: c.name, email: c.email ?? null, wallet: c.wallet ?? null });

export const invoiceOut = (d: SalesDoc) => ({
  id: d.id, object: "invoice", number: d.number, status: d.status, customer_id: d.contactId, issue_date: d.issueDate, due_date: d.dueDate,
  reference: d.reference ?? null, payment_link_id: d.intentId ?? null, currency: d.currency ?? "USDC",
  lines: d.lines.map((l) => ({ description: l.description, quantity: formatQty(l), unit_price: usd(l.unit), vat_bp: l.vatBp, account: l.account })),
  subtotal: wei(d.subtotal), vat: wei(d.vat), total: wei(d.total), amount_paid: wei(d.paid), amount_due: wei(outstanding(d)),
  total_usdc: usd(d.total), amount_due_usdc: usd(outstanding(d)),
});
const formatQty = (l: Line) => { const q = BigInt(l.qty4 ?? String((l.qty ?? 0) * 10_000)); const w = q / 10_000n, f = (q % 10_000n).toString().padStart(4, "0").replace(/0+$/, ""); return f ? `${w}.${f}` : `${w}`; };

export const paymentLinkOut = (i: Intent) => ({
  id: i.id, object: "payment_link", invoice_id: i.invoiceId ?? null, label: i.label, status: i.status,
  amount: wei(i.amount), amount_usdc: usd(i.amount), amount_paid: wei(i.paid), expires_at: i.expiresAt, created_at: i.createdAt, url: `/pay/${i.id}${i.secret ? `?s=${i.secret}` : ""}`,
  closed_reason: i.closedReason ?? null,
});

export function paymentOut(b: Books, tx: Books["observed"][number]) {
  return {
    id: tx.txHash, object: "payment", tx_hash: tx.txHash, from: tx.from, to: tx.to, amount: wei(tx.amount), amount_usdc: usd(tx.amount), received_at: tx.at,
    status: tx.outcome ?? "pending", payment_link_id: tx.intentId ?? null, block: tx.block,
    invoice_id: tx.intentId ? b.intents.find((i) => i.id === tx.intentId)?.invoiceId ?? null : null,
  };
}

export const payoutOut = (s: Settlement) => ({
  id: s.id, object: "payout", status: s.status, receipt_tx: s.receiptTx, payment_link_id: s.intentId ?? null, invoice_id: s.invoiceId ?? null,
  gross: wei(s.gross), fee: wei(s.fee), net: wei(s.net), net_usdc: usd(s.net), tx_hash: s.txHash ?? null, queued_at: s.queuedAt, settled_at: s.settledAt ?? null, reason: s.reason ?? null,
});

export const refundOut = (r: Refund) => ({
  id: r.id, object: "refund", status: r.status, duplicate_tx: r.duplicateTx, exception_id: r.excId, payout_id: r.settlementId ?? null,
  amount: wei(r.amount), amount_usdc: usd(r.amount), tx_hash: r.txHash ?? null, refunded_at: r.refundedAt ?? null, reason: r.reason ?? null,
});

/* ── input ── */
type Body = Record<string, unknown>;
const isObj = (v: unknown): v is Body => typeof v === "object" && v !== null && !Array.isArray(v);
export const bodyOf = (v: unknown): Body => { if (!isObj(v)) throw bad("The request body must be a JSON object"); return v; };
function text(b: Body, key: string, max = 200, required = false): string | undefined {
  const v = b[key];
  if (v === undefined || v === null || v === "") { if (required) throw bad(`${key} is required`, key); return undefined; }
  if (typeof v !== "string" || v.length > max) throw bad(`${key} must be text up to ${max} characters`, key);
  return v;
}
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const decimal = (v: unknown, key: string) => { if (typeof v !== "string") throw bad(`${key} must be a decimal string such as "12.50" (not a number)`, key); try { return usdc(v); } catch { throw bad(`${key} is not a valid amount`, key); } };

export function createCustomer(b: Books, body: Body) {
  const name = text(body, "name", 120, true)!;
  const c = minimalContact(b, { name, kind: "customer", email: text(body, "email", 200), wallet: text(body, "wallet", 42) });
  b.contacts.push(c);
  return customerOut(c);
}

export function createInvoice(b: Books, body: Body) {
  const customer = text(body, "customer_id", 80, true)!;
  const due = text(body, "due_date", 10, true)!;
  if (!DATE.test(due)) throw bad("due_date must be YYYY-MM-DD", "due_date");
  const raw = body.lines;
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 100) throw bad("lines must be a list of 1 to 100 items", "lines");
  const lines: Line[] = raw.map((l, i) => {
    if (!isObj(l)) throw bad(`lines[${i}] must be an object`, "lines");
    let qty4: string;
    try { qty4 = String(parseQty(typeof l.quantity === "string" ? l.quantity : "1")); } catch { throw bad(`lines[${i}].quantity is not valid (up to 4 decimals, as a string)`, "lines"); }
    const vat = l.vat_bp === undefined ? 1500 : l.vat_bp;
    if (typeof vat !== "number" || !Number.isInteger(vat) || vat < 0 || vat > 10_000) throw bad(`lines[${i}].vat_bp must be a whole number from 0 to 10000`, "lines");
    return { description: text(l, "description", 200, true)!, qty4, unit: decimal(l.unit_price, `lines[${i}].unit_price`).toString(), vatBp: vat, account: text(l, "account", 10) ?? "4000" };
  });
  const issue = text(body, "issue_date", 10);
  if (issue && !DATE.test(issue)) throw bad("issue_date must be YYYY-MM-DD", "issue_date");
  let d: SalesDoc;
  try {
    d = createSales(b, { kind: "invoice", contactId: customer, dueDate: due, lines, issueDate: issue, reference: text(body, "reference", 200) });
    if (body.draft !== true) approveSales(b, d.id, issue);
  } catch (e) { throw new ApiError(422, "rejected", (e as Error).message); }
  return invoiceOut(d);
}

export function voidInvoice(b: Books, id: string) {
  const d = b.sales.find((x) => x.id === id && x.kind === "invoice");
  if (!d) throw notFound("invoice", id);
  try { const v = voidSales(b, d.id); expireIntentsOfVoided(b, v.id); return invoiceOut(v); } catch (e) { throw new ApiError(409, "conflict", (e as Error).message); }
}

export function createPaymentLink(b: Books, body: Body) {
  const invoice = text(body, "invoice_id", 80);
  if (invoice) {
    const d = b.sales.find((x) => x.id === invoice && x.kind === "invoice");
    if (!d) throw notFound("invoice", invoice);
    const due = outstanding(d);
    if (due <= 0n) throw new ApiError(409, "conflict", "Nothing is outstanding on this invoice");
    const live = d.intentId && b.intents.find((i) => i.id === d.intentId && (i.status === "open" || i.status === "partly_paid"));
    return paymentLinkOut(live || createIntentCovering(b, due, d.number, d.id, 24 * 3600));
  }
  const amount = decimal(body.amount, "amount");
  if (amount <= 0n) throw bad("amount must be more than zero", "amount");
  const ttl = body.expires_in === undefined ? 3600 : body.expires_in;
  if (typeof ttl !== "number" || !Number.isInteger(ttl) || ttl < 60 || ttl > 604_800) throw bad("expires_in must be seconds from 60 to 604800", "expires_in");
  try { return paymentLinkOut(createIntent(b, amount, text(body, "label", 120) ?? "Payment", undefined, ttl)); }
  catch (e) { throw bad((e as Error).message, "amount"); }
}

export function expirePaymentLink(b: Books, id: string) {
  if (!b.intents.some((i) => i.id === id)) throw notFound("payment link", id);
  try { expireIntent(b, id, "closed through the API"); } catch (e) { throw new ApiError(409, "conflict", (e as Error).message); }
  return paymentLinkOut(b.intents.find((i) => i.id === id)!);
}

export function createRefund(b: Books, body: Body) {
  const ex = text(body, "exception_id", 80, true)!;
  try { return refundOut(markDuplicatePayout(b, ex)); } catch (e) { throw new ApiError(409, "conflict", (e as Error).message); }
}
export function refundOf(b: Books, id: string): Refund {
  try { return mustRefund(b, id); } catch { throw notFound("refund", id); }
}
export function invoiceOf(b: Books, id: string): SalesDoc {
  try { const d = mustSales(b, id); if (d.kind === "invoice") return d; } catch { /* falls through */ }
  throw notFound("invoice", id);
}
