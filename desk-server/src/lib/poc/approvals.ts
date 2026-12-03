/**
 * Xero's approval steps and document history. Invoices and bills go draft → awaiting approval → approved (a draft can
 * still be approved directly, as in Xero). Each step records who and when; notes can be added at any time. A
 * document's history joins those records with what the ledger itself shows: posted, paid, credited, voided.
 * There is no sign-in yet, so "who" is the name the request gives.
 */
import { approvePurchase, approveSales, mustPurchase, mustSales, nextId, type Books, type PurchaseDoc, type SalesDoc } from "./books.ts";
import { w } from "./money.ts";
import { NOT_MINE } from "./xero.ts";

export interface HistoryEvent { id: string; docId: string; at: string; by: string; action: string; note?: string }
export interface HistoryLine { at: string; source: "log" | "ledger"; action: string; by?: string; note?: string; amount?: bigint; txHash?: string }
export type Side = "sales" | "purchases";

const who = (by: string) => { const n = by.trim().replace(/\s+/g, " ").slice(0, 60); if (!n) throw new Error("Say who is doing this"); return n; };
const docOf = (b: Books, side: Side, id: string): SalesDoc | PurchaseDoc => (side === "sales" ? mustSales(b, id) : mustPurchase(b, id));
const findDoc = (b: Books, id: string) => b.sales.find((d) => d.id === id) ?? b.purchases.find((d) => d.id === id);

/** Record one step on a document's history. */
export function logEvent(b: Books, docId: string, by: string, action: string, note?: string, at = new Date()): HistoryEvent {
  if (!findDoc(b, docId)) throw new Error(`No document ${docId}`);
  const e: HistoryEvent = { id: nextId(b, "hist"), docId, at: at.toISOString(), by: who(by), action, ...(note ? { note: note.slice(0, 500) } : {}) };
  (b.history ??= []).push(e);
  return e;
}

/** "Created" on a document just made; returns the document so the API can pass it straight back. */
export function logCreated<T extends SalesDoc | PurchaseDoc>(b: Books, d: T, by: string, at = new Date()): T {
  logEvent(b, d.id, by, "Created", undefined, at);
  return d;
}

export function submitForApproval(b: Books, side: Side, id: string, by: string, at = new Date()) {
  const d = docOf(b, side, id);
  if (d.status === "awaiting_approval") throw new Error(`${d.number} is already awaiting approval`);
  if (d.status !== "draft") throw new Error(`Only a draft can be submitted for approval; ${d.number} is ${d.status}`);
  who(by);
  d.status = "awaiting_approval";
  logEvent(b, d.id, by, "Submitted for approval", undefined, at);
  return d;
}

/** Approve (posts to the ledger through books.ts) and record who approved it. */
export function approveDoc(b: Books, side: Side, id: string, by: string, at = new Date()) {
  who(by);
  const d = side === "sales" ? approveSales(b, id) : approvePurchase(b, id);
  logEvent(b, d.id, by, "Approved", undefined, at);
  return d;
}

/** Send a submitted document back to draft, with the reason. */
export function returnToDraft(b: Books, side: Side, id: string, by: string, note: string, at = new Date()) {
  const d = docOf(b, side, id);
  if (d.status !== "awaiting_approval") throw new Error(`Only a document awaiting approval can go back to draft; ${d.number} is ${d.status}`);
  who(by);
  d.status = "draft";
  logEvent(b, d.id, by, "Returned to draft", note.trim() || undefined, at);
  return d;
}

export function addNote(b: Books, docId: string, by: string, text: string, at = new Date()) {
  if (!findDoc(b, docId)) throw new Error(`No document ${docId}`);
  if (!text.trim()) throw new Error("Write a note first");
  return logEvent(b, docId, by, "Note", text.trim(), at);
}

/**
 * Everything that happened to a document, oldest first: the logged steps and notes, and each movement on its
 * receivable or payable line (posted, payments, credit notes, write-offs, void). Ledger lines carry their date only.
 */
export function docHistory(b: Books, docId: string): HistoryLine[] {
  const d = findDoc(b, docId);
  if (!d) throw new Error(`No document ${docId}`);
  const sales = b.sales.includes(d as SalesDoc);
  const control = sales ? "1100" : "2000";
  const refs = new Set<string>([d.id]);
  if (sales) {
    for (const cn of b.sales) if (cn.kind === "credit_note" && cn.appliesTo === d.id) refs.add(cn.id);
    for (const o of b.observed) if (o.intentId && b.intents.find((i) => i.id === o.intentId)?.invoiceId === d.id) refs.add(o.txHash);
  }
  const ledger: HistoryLine[] = b.entries.filter((e) => e.account === control && e.ref && refs.has(e.ref)).map((e) => ({
    at: e.date, source: "ledger", action: e.memo, amount: sales ? w(e.amount) : -w(e.amount), ...(e.ref?.startsWith("0x") ? { txHash: e.ref } : {}),
  }));
  const logged: HistoryLine[] = (b.history ?? []).filter((h) => h.docId === docId).map((h) => ({ at: h.at, source: "log", action: h.action, by: h.by, ...(h.note ? { note: h.note } : {}) }));
  return [...ledger, ...logged].sort((x, y) => (x.at < y.at ? -1 : x.at > y.at ? 1 : 0));
}

type Body = Record<string, unknown>;
/** The /api/poc approval and history actions. Runs inside the store's mutate(). "by" defaults to "Merchant". */
export function approvalAction(b: Books, type: string, body: Body): unknown {
  const id = String(body.id ?? ""), by = String(body.by ?? "").trim() || "Merchant";
  switch (type) {
    case "sales.submit": return submitForApproval(b, "sales", id, by);
    case "purchase.submit": return submitForApproval(b, "purchases", id, by);
    case "sales.approve": return approveDoc(b, "sales", id, by);
    case "purchase.approve": return approveDoc(b, "purchases", id, by);
    case "sales.returnToDraft": return returnToDraft(b, "sales", id, by, String(body.note ?? ""));
    case "purchase.returnToDraft": return returnToDraft(b, "purchases", id, by, String(body.note ?? ""));
    case "doc.note": return addNote(b, id, by, String(body.text ?? ""));
    default: return NOT_MINE;
  }
}
