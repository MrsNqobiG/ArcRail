/**
 * The contact book: each customer and supplier with what they owe the shop or are owed, and removal that archives
 * rather than deletes once anything in the books names the contact. Pure: amounts are bigint wei.
 */
import type { Books, Contact } from "./books.ts";
import { owedAsAt } from "./reports.ts";

/** Far enough ahead that every posted entry counts: the same figures the aged reports show today and later. */
const ALL_TIME = "9999-12-31";

export interface ContactRow {
  contact: Contact;
  /** Approved invoices still unpaid, less credit notes applied (from the receivables ledger, 1100). */
  owesUs: bigint;
  /** Approved bills still unpaid (from the payables ledger, 2000). */
  weOwe: bigint;
  /** Invoices, quotes, credit notes, bills and purchase orders addressed to this contact, drafts included. */
  documents: number;
}

/** One row per contact, in the books' order. */
export function contactBook(b: Books): ContactRow[] {
  const sum = (side: "receivables" | "payables", docs: { id: string; contactId: string }[]) => {
    const owed = owedAsAt(b, side, ALL_TIME);
    const by = new Map<string, bigint>();
    for (const d of docs) by.set(d.contactId, (by.get(d.contactId) ?? 0n) + (owed.get(d.id) ?? 0n));
    return by;
  };
  const owesUs = sum("receivables", b.sales.filter((d) => d.kind === "invoice"));
  const weOwe = sum("payables", b.purchases.filter((d) => d.kind === "bill"));
  const docs = new Map<string, number>();
  for (const d of [...b.sales, ...b.purchases]) docs.set(d.contactId, (docs.get(d.contactId) ?? 0) + 1);
  return b.contacts.map((contact) => ({ contact, owesUs: owesUs.get(contact.id) ?? 0n, weOwe: weOwe.get(contact.id) ?? 0n, documents: docs.get(contact.id) ?? 0 }));
}

function mustContact(b: Books, id: string) {
  const c = b.contacts.find((x) => x.id === id);
  if (!c) throw new Error(`No contact ${id}`);
  return c;
}

/** True while a document or bank rule names the contact: deleting it would leave them pointing at nothing. */
function inUse(b: Books, id: string) {
  return [...b.sales, ...b.purchases].some((d) => d.contactId === id) || (b.rules ?? []).some((r) => r.contactId === id);
}

/** Delete a contact nothing names; archive one that documents or bank rules still name. */
export function removeContact(b: Books, id: string): { id: string; outcome: "deleted" | "archived" } {
  const c = mustContact(b, id);
  if (c.archived) throw new Error(`${c.name} is already archived`);
  if (inUse(b, id)) {
    c.archived = true;
    return { id, outcome: "archived" };
  }
  b.contacts.splice(b.contacts.indexOf(c), 1);
  return { id, outcome: "deleted" };
}

/** Bring an archived contact back, so it can be picked on new documents again. */
export function restoreContact(b: Books, id: string): Contact {
  const c = mustContact(b, id);
  if (!c.archived) throw new Error(`${c.name} is not archived`);
  delete c.archived;
  return c;
}
