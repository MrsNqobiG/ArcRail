/**
 * Xero's "things to do": a prioritised list built from the books as at a date. Overdue money and anything stuck on
 * the chain come first, then bills due this week, payouts waiting and documents awaiting approval. Each item links to
 * the page where it is done. Reading the list changes nothing: a chase carries a reminder draft, and nothing is sent.
 */
import type { Books, SalesDoc } from "./books.ts";
import { fmtExact, w } from "./money.ts";
import { owedAsAt } from "./reports.ts";

export type ActionKind = "chase" | "bill_overdue" | "held" | "refund" | "reconcile" | "outbound" | "close" | "bill_due" | "payout" | "approve";
export interface Reminder { to?: string; subject: string; body: string }
export interface ThingToDo { id: string; kind: ActionKind; priority: 1 | 2 | 3; title: string; detail: string; amount?: bigint; href: string; docId?: string; due?: string; reminder?: Reminder }

const ORDER: ActionKind[] = ["chase", "bill_overdue", "held", "refund", "reconcile", "outbound", "close", "bill_due", "payout", "approve"];
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to + "T00:00:00Z") - Date.parse(from + "T00:00:00Z")) / 864e5);
const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

/** A polite overdue reminder for an invoice, in plain text. Links the online invoice only if it is already shared. */
export function reminderDraft(b: Books, inv: SalesDoc, owed: bigint, asOf: string, origin = ""): Reminder {
  const c = b.contacts.find((x) => x.id === inv.contactId);
  const days = daysBetween(inv.dueDate, asOf);
  const link = inv.shareToken ? `\n\nView and pay it here: ${origin}/i/${inv.shareToken}` : "";
  return {
    to: c?.email || undefined,
    subject: `Reminder: ${inv.number} is ${plural(days, "day")} overdue`,
    body: `Hi ${c?.name ?? "there"},\n\nOur records show invoice ${inv.number} for ${fmtExact(inv.total)} USDC was due on ${inv.dueDate} and ${fmtExact(owed)} USDC is still owing.${link}\n\nPlease pay at your earliest convenience, or reply if you have already paid.\n\nThank you,\n${b.org.name}`,
  };
}

export function thingsToDo(b: Books, asOf: string, origin = ""): ThingToDo[] {
  const out: ThingToDo[] = [];
  const name = (id: string) => b.contacts.find((c) => c.id === id)?.name ?? id;
  const ar = owedAsAt(b, "receivables", asOf), ap = owedAsAt(b, "payables", asOf);
  for (const d of b.sales) {
    const owed = d.kind === "invoice" ? ar.get(d.id) ?? 0n : 0n;
    if (owed > 0n && d.dueDate < asOf) {
      const days = daysBetween(d.dueDate, asOf);
      out.push({ id: `chase:${d.id}`, kind: "chase", priority: 1, title: `Chase ${d.number} from ${name(d.contactId)}`, detail: `${plural(days, "day")} overdue (due ${d.dueDate})`, amount: owed, href: "/app/sales", docId: d.id, due: d.dueDate, reminder: reminderDraft(b, d, owed, asOf, origin) });
    }
    if (d.status === "awaiting_approval") out.push({ id: `approve:${d.id}`, kind: "approve", priority: 2, title: `Approve ${d.number} for ${name(d.contactId)}`, detail: `Submitted for approval; due ${d.dueDate}`, amount: w(d.total), href: "/app/sales", docId: d.id, due: d.dueDate });
  }
  const week = new Date(Date.parse(asOf + "T00:00:00Z") + 7 * 864e5).toISOString().slice(0, 10);
  for (const d of b.purchases) {
    const owed = d.kind === "bill" ? ap.get(d.id) ?? 0n : 0n;
    if (owed > 0n && d.dueDate < asOf) out.push({ id: `pay:${d.id}`, kind: "bill_overdue", priority: 1, title: `Pay ${d.number} to ${name(d.contactId)}`, detail: `${plural(daysBetween(d.dueDate, asOf), "day")} overdue (due ${d.dueDate})`, amount: owed, href: "/app/purchases", docId: d.id, due: d.dueDate });
    else if (owed > 0n && d.dueDate <= week) out.push({ id: `pay:${d.id}`, kind: "bill_due", priority: 2, title: `Pay ${d.number} to ${name(d.contactId)}`, detail: `Due ${d.dueDate === asOf ? "today" : `in ${plural(daysBetween(asOf, d.dueDate), "day")}`} (${d.dueDate})`, amount: owed, href: "/app/purchases", docId: d.id, due: d.dueDate });
    if (d.status === "awaiting_approval") out.push({ id: `approve:${d.id}`, kind: "approve", priority: 2, title: `Approve ${d.number} from ${name(d.contactId)}`, detail: `Submitted for approval; due ${d.dueDate}`, amount: w(d.total), href: "/app/purchases", docId: d.id, due: d.dueDate });
  }
  const held = b.observed.filter((o) => o.outcome === "held");
  if (held.length) out.push({ id: "held", kind: "held", priority: 1, title: `Review ${plural(held.length, "held receipt")}`, detail: "Held for risk review: release or keep them", amount: held.reduce((t, o) => t + w(o.amount), 0n), href: "/app/reconcile" });
  const refunds = (b.refunds ?? []).filter((r) => r.status === "due");
  if (refunds.length) out.push({ id: "refund", kind: "refund", priority: 1, title: `Refund ${plural(refunds.length, "duplicate payout")}`, detail: "A payout went out twice: send the extra back", amount: refunds.reduce((t, r) => t + w(r.amount), 0n), href: "/app/reconcile" });
  const open = b.exceptions.filter((e) => !e.resolvedAt).map((e) => ({ e, o: b.observed.find((o) => o.txHash === e.txHash) }));
  const unmatched = [...open.filter((x) => x.o?.direction === "in").map((x) => x.o!), ...b.observed.filter((o) => o.direction === "in" && !o.outcome)];
  // Money that left the collection wallet unexplained; a duplicate payout already queued for refund is the refund row's.
  const outbound = open.filter((x) => x.o?.direction === "out" && !(b.refunds ?? []).some((r) => r.excId === x.e.id));
  if (outbound.length) out.push({ id: "outbound", kind: "outbound", priority: 1, title: `Explain ${plural(outbound.length, "outbound transfer")}`, detail: outbound[0]!.e.reason, amount: outbound.reduce((t, x) => t + w(x.o!.amount), 0n), href: "/app/reconcile" });
  if (unmatched.length) out.push({ id: "reconcile", kind: "reconcile", priority: 1, title: `Match ${plural(unmatched.length, "unidentified receipt")}`, detail: "Money arrived with no payment reference: allocate it or add a bank rule", amount: unmatched.reduce((t, o) => t + w(o.amount), 0n), href: "/app/reconcile" });
  const close = b.closes.at(-1);
  if (close && !close.ok) out.push({ id: "close", kind: "close", priority: 1, title: "Look into the last close", detail: `The ledger and the chain differed by ${fmtExact(close.difference)} USDC on ${close.at.slice(0, 10)}`, href: "/app/reconcile" });
  const queued = (b.settlements ?? []).filter((s) => s.status === "queued");
  if (queued.length) {
    const net = queued.reduce((t, s) => t + w(s.net), 0n), why = queued.find((s) => s.reason)?.reason;
    out.push({ id: "payout", kind: "payout", priority: 2, title: `Send ${plural(queued.length, "queued payout")}`, detail: `${fmtExact(net)} USDC waiting.${why ? ` Last refusal: ${why}` : ""}`, amount: net, href: "/app/reconcile" });
  }
  return out.sort((x, y) => x.priority - y.priority || ORDER.indexOf(x.kind) - ORDER.indexOf(y.kind) || (x.due ?? "").localeCompare(y.due ?? "") || x.title.localeCompare(y.title));
}
