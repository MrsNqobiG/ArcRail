/**
 * POPIA controls: the minimum-data rule for contacts (s10), a data subject's export (s23), and erasure that
 * anonymises the person without breaking the ledger (s24, within the FIC Act s23 retention that s14 allows).
 * Pure. Controls in place; legal review required. Not legal advice, and not a claim that the product is compliant.
 */
import { nextId, type Books, type Contact } from "../books.ts";
import { evidenceRecords } from "./records.ts";
import { complianceOf, type Erasure } from "./state.ts";

/** The only contact fields ArcRail keeps. Anything else posted is dropped before it reaches the books. */
export const CONTACT_FIELDS = ["name", "kind", "email", "wallet"] as const;
const SA_ID = /(?<!\d)\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])\d{7}(?!\d)/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const WALLET = /^0x[0-9a-fA-F]{40}$/;

const str = (x: unknown, max: number) => String(x ?? "").trim().slice(0, max);

/** Checks a name, email and wallet under the minimum-data rule. Empty email or wallet means none. */
function checkFields(name: string, email: string, wallet: string) {
  if (!name) throw new Error("A contact needs a name");
  for (const v of [name, email]) if (SA_ID.test(v.replace(/\s/g, ""))) throw new Error("ArcRail does not collect ID numbers. Remove it and save again");
  if (email && !EMAIL.test(email)) throw new Error("That email address does not look right");
  if (wallet && !WALLET.test(wallet)) throw new Error("A wallet is a 0x address of 40 hex characters");
}

/** Build a contact from posted fields under the minimum-data rule: name, kind, email, wallet. No ID numbers. */
export function minimalContact(b: Books, input: { name?: unknown; kind?: unknown; email?: unknown; wallet?: unknown }): Contact {
  const name = str(input.name, 120), email = str(input.email, 200), wallet = str(input.wallet, 42);
  checkFields(name, email, wallet);
  return { id: nextId(b, "c"), name, kind: input.kind === "supplier" ? "supplier" : "customer", ...(email ? { email } : {}), ...(wallet ? { wallet: wallet.toLowerCase() } : {}) };
}

/**
 * Change a contact's name, email or wallet under the same minimum-data rules. A field left out is kept; an empty
 * email or wallet removes it. Kind and id never change (documents depend on them). Checked in full before anything
 * changes. An erased contact stays erased.
 */
export function updateContact(b: Books, id: string, input: { name?: unknown; email?: unknown; wallet?: unknown }): Contact {
  const c = mustContact(b, id);
  if (isErased(c)) throw new Error(`${id} was erased. Its details cannot be added back`);
  const name = input.name === undefined ? c.name : str(input.name, 120);
  const email = input.email === undefined ? c.email ?? "" : str(input.email, 200);
  const wallet = input.wallet === undefined ? c.wallet ?? "" : str(input.wallet, 42);
  checkFields(name, email, wallet);
  c.name = name;
  if (email) c.email = email; else delete c.email;
  if (wallet) c.wallet = wallet.toLowerCase(); else delete c.wallet;
  return c;
}

const ERASED = (id: string) => `Erased contact ${id}`;
const isErased = (c: Contact) => c.name === ERASED(c.id);

function mustContact(b: Books, id: string) {
  const c = b.contacts.find((x) => x.id === id);
  if (!c) throw new Error(`No contact ${id}`);
  return c;
}

/** The evidence records that belong to this contact: payments on their invoices or from their wallet, payments of their bills. */
function evidenceOf(b: Books, id: string) {
  const c = b.contacts.find((x) => x.id === id);
  const wallet = c?.wallet?.toLowerCase();
  const docs = new Set([...b.sales, ...b.purchases].filter((d) => d.contactId === id).map((d) => d.id));
  const intents = new Set(b.intents.filter((i) => i.invoiceId && docs.has(i.invoiceId)).map((i) => i.id));
  return evidenceRecords(b).filter((r) => (r.kind === "payment" && (intents.has(r.reference) || (!!wallet && r.from === wallet))) || (r.kind === "bill_payment" && docs.has(r.id)));
}

export interface ContactExport {
  notice: string; exportedAt: string;
  contact: Contact;
  documents: { id: string; kind: string; number: string; issueDate: string; dueDate: string; status: string; total: string; paid: string; reference?: string }[];
  payments: { txHash: string | null; from: string | null; amount: string; at: string | null; reference: string }[];
}

/** Everything held about one contact (POPIA s23), and nothing about anyone else. */
export function exportContact(b: Books, id: string, now = new Date()): ContactExport {
  const c = mustContact(b, id);
  const docs = [...b.sales, ...b.purchases].filter((d) => d.contactId === id);
  return {
    notice: "The personal information ArcRail holds for this contact on behalf of the merchant. To correct it, ask the merchant; to complain, contact the Information Regulator (inforegulator.org.za). Controls in place; legal review required.",
    exportedAt: now.toISOString(),
    contact: { ...c },
    documents: docs.map((d) => ({ id: d.id, kind: d.kind, number: d.number, issueDate: d.issueDate, dueDate: d.dueDate, status: d.status, total: d.total, paid: d.paid, ...("reference" in d && d.reference ? { reference: d.reference } : {}) })),
    payments: evidenceOf(b, id).map((r) => ({ txHash: r.txHash, from: r.from, amount: r.amount, at: r.settledAt, reference: r.reference })),
  };
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Erase a contact (POPIA s24): name, email and wallet go; the contact id, its documents, the ledger and the chain
 * evidence stay, because the FIC Act keeps transaction records for five years (POPIA s14(1)(a)). The name is also
 * removed from document references and ledger memos; amounts never change. Under the "hold" rule, refused while
 * any of the contact's records are still under retention. Logged without the erased values.
 */
export function eraseContact(b: Books, id: string, now = new Date()): Erasure {
  const c = mustContact(b, id);
  if (isErased(c)) throw new Error(`${id} is already erased`);
  const kept = evidenceOf(b, id);
  const today = now.toISOString().slice(0, 10);
  const c11 = complianceOf(b);
  if (c11.retention.erasure === "hold" && kept.some((r) => r.retainUntil >= today))
    throw new Error(`This contact has ${kept.length} transaction record(s) under retention until ${kept.map((r) => r.retainUntil).sort().at(-1)}. The erasure rule is "hold"; switch it to "anonymise" to erase the details now and keep only the transaction evidence`);
  const fields = (["name", "email", "wallet"] as const).filter((k) => c[k]);
  const name = c.name.trim();
  if (name.length >= 3) {
    const re = new RegExp(escape(name), "gi");
    for (const d of b.sales) if (d.reference) d.reference = d.reference.replace(re, ERASED(id));
    for (const e of b.entries) e.memo = e.memo.replace(re, ERASED(id));
    for (const t of c11.travelRecords) for (const p of [t.originator, t.beneficiary]) if (p) p.name = p.name.replace(re, ERASED(id));
  }
  c.name = ERASED(id);
  delete c.email;
  delete c.wallet;
  const er: Erasure = { id: nextId(b, "era"), contactId: id, at: now.toISOString(), fields: [...fields], mode: "anonymise", keptEvidence: kept.length };
  c11.erasures.push(er);
  return er;
}

/**
 * The privacy notice (POPIA s18), shown at /legal/privacy. Placeholders in [brackets] are for the business and its
 * counsel to fill in; ArcRail does not invent them. Draft: legal review required.
 */
export const PRIVACY_NOTICE = {
  status: "Draft for counsel. Controls in place; legal review required. This is not legal advice and not a statement of compliance or approval.",
  sections: [
    { title: "Who is responsible", body: "The merchant who sends you an invoice is the responsible party for your details in its books. ArcRail processes them for the merchant as its operator. Responsible party: [merchant legal name, registration number and address]. ArcRail's information officer: [name, email and phone; registration with the Information Regulator to be confirmed]." },
    { title: "What we collect and where it comes from", body: "Only what is needed to invoice and reconcile a payment: your name, an email address if the merchant adds one, and a wallet address if you pay in USDC. Payment records hold the amount, the time, the transaction hash and the paying wallet, read from the public Arc testnet. We do not ask for ID numbers, phone numbers or bank details, and the app refuses an ID number typed into a contact." },
    { title: "Why (purpose)", body: "To issue invoices, match payments to them, pay the merchant out, keep the merchant's books, and keep transaction records the law may require. Not for marketing, and not sold." },
    { title: "Voluntary or mandatory", body: "Giving your details is voluntary. Without a name the merchant cannot address an invoice to you; you can still pay a payment link without giving anything." },
    { title: "The law that applies", body: "The Protection of Personal Information Act 4 of 2013 (POPIA). Where ArcRail moves value for clients, the Financial Intelligence Centre Act 38 of 2001 requires transaction records to be kept for at least five years (s22A, s23). On testnet no real value moves; whether these duties apply is a question for counsel." },
    { title: "How long we keep it", body: "Transaction records: five years from the transaction (a setting can lengthen this, never shorten it). If you ask to be erased, your name, email and wallet are removed from the contact straight away; the transaction evidence (amount, time, hash, paying wallet as seen on chain) stays until its retention date." },
    { title: "Who sees it and where it goes", body: "The merchant, ArcRail's operators, and service providers the merchant switches on: Circle's address screening (only the wallet address is sent) and the blockchain explorer we read from. These may process data outside South Africa; POPIA s72 allows that only with adequate protection, your consent, or where a contract with you needs it. [List of providers, countries and safeguards to be confirmed by counsel.]" },
    { title: "Your rights", body: "You may ask what is held about you (the merchant can export it from ArcRail in one step), ask for it to be corrected or deleted, and object to processing. Ask the merchant first. You may complain to the Information Regulator: inforegulator.org.za [contact details to be confirmed by counsel]." },
    { title: "Security", body: "Signing keys stay on the server and the browser never receives them. Gap: the demo app has no login yet, so anyone who can reach a running copy can read its books. That must be closed before real personal information is stored." },
    { title: "Testnet", body: "This is a testnet demonstration. Testnet USDC has no value, is not money and is not legal tender." },
  ],
} as const;
