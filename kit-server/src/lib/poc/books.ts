/**
 * ArcRail books: a double-entry ledger plus sales, purchases, risk and reconciliation.
 * Pure functions over a plain state object, so it is testable and persists as JSON.
 * Debits are positive, credits negative. Every transaction sums to zero.
 */
import { MICRO, pct, w, ws, type Wei, fmtExact, ONE } from "./money.ts";
import { createSimulator } from "./fiat/simulator.ts";
import { usdcToZarCents } from "./fiat/fx.ts";
import { nextBusinessDay, sastDate } from "./fiat/calendar.ts";
import { expectedGas, instantPrice, paysForItself, TRANSFER_GAS, type GasQuote } from "./settlerules.ts";
import { localMaxFee } from "../arcrail/policy.ts";
import type { FiatMethod, FiatProvider, FiatState } from "./fiat/provider.ts";

export type AccountType = "asset" | "liability" | "equity" | "income" | "expense";
export interface Account { code: string; name: string; type: AccountType; live?: boolean }
/** `tracking`: Xero tracking on an income or expense line, category id → option id (see tracking.ts). */
export type Tracking = Record<string, string>;
export interface Entry { id: string; txn: string; date: string; account: string; amount: Wei; memo: string; ref?: string; tracking?: Tracking }

export interface Contact {
  id: string; name: string; kind: "customer" | "supplier"; email?: string; wallet?: string;
  /** Hidden from new documents; kept because documents or bank rules name it. */
  archived?: boolean;
}
/**
 * A document line. The quantity is qty4: the quantity × 10^4 as an integer string ("15000" = 1.5), never a float.
 * `qty` is the whole-number field of books saved before fractional quantities; migrateBooks converts it on load.
 */
export interface Line { description: string; qty4?: string; qty?: number; unit: Wei; vatBp: number; account: string; tracking?: Tracking }

/* ---------- quantities: up to 4 decimal places, held as exact integers × 10^4 ---------- */
export const QTY_ONE = 10_000n;
/** "1.5" → 15000n. A whole number (older callers) is accepted; a float with a fraction is not, so nothing is ever rounded. */
export function parseQty(raw: string | number): bigint {
  if (typeof raw === "number" && !Number.isSafeInteger(raw)) raw = String(raw);
  const m = /^(\d+)(?:\.(\d{1,4}))?$/.exec(String(raw).trim());
  if (!m) throw new Error("the quantity must be a number more than 0, with at most 4 decimal places");
  const q = BigInt(m[1]!) * QTY_ONE + BigInt((m[2] ?? "").padEnd(4, "0"));
  if (q <= 0n) throw new Error("the quantity must be a number more than 0, with at most 4 decimal places");
  return q;
}
/** 15000n → "1.5" */
export const fmtQty = (q4: bigint) => { const f = (q4 % QTY_ONE).toString().padStart(4, "0").replace(/0+$/, ""); return `${q4 / QTY_ONE}${f ? "." + f : ""}`; };
export const qty4Of = (l: Line): bigint => (l.qty4 !== undefined ? BigInt(l.qty4) : parseQty(l.qty ?? 0));
/** unit × qty, exact in wei (prices are whole micro-USDC, so the division by 10^4 never has a remainder). */
export function lineNet(l: Line): bigint {
  const p = w(l.unit) * qty4Of(l);
  if (p % QTY_ONE !== 0n) throw new Error(`${l.description}: the price and quantity do not give an exact amount`);
  return p / QTY_ONE;
}
/** Books saved before fractional quantities: each line's whole-number qty becomes qty4. Idempotent; amounts unchanged. */
export function migrateBooks(b: Books): Books {
  for (const d of [...b.sales, ...b.purchases]) for (const l of d.lines) if (l.qty4 === undefined) { l.qty4 = String(parseQty(l.qty ?? 0)); delete l.qty; }
  return b;
}

export type SalesKind = "invoice" | "quote" | "credit_note";
export type DocStatus = "draft" | "awaiting_approval" | "awaiting_payment" | "partly_paid" | "paid" | "overdue" | "void" | "accepted" | "invoiced";
export interface SalesDoc {
  id: string; kind: SalesKind; number: string; contactId: string; issueDate: string; dueDate: string;
  lines: Line[]; status: DocStatus; subtotal: Wei; vat: Wei; total: Wei; paid: Wei; credited: Wei;
  intentId?: string; repeating?: "monthly" | null; reference?: string; appliesTo?: string;
  /** A small balance written off as rounding (Dr 6000 / Cr 1100). */
  writtenOff?: Wei;
  repeatOf?: string; period?: string; // set on drafts generated from a repeating invoice (period = "YYYY-MM")
  shareToken?: string; // unguessable id for the public online invoice (/i/<token>)
  /** Invoiced in rand (SIMULATION): the ledger stays in USDC at the demo rate frozen here. Default USDC. */
  currency?: Ccy; zarRate?: string; zarTotalCents?: string;
  /** Settle this invoice's payments in this currency, instead of the merchant's default. */
  settleIn?: Ccy;
}
export type Ccy = "USDC" | "ZAR";
export type PurchaseKind = "bill" | "purchase_order";
export interface PurchaseDoc {
  id: string; kind: PurchaseKind; number: string; contactId: string; issueDate: string; dueDate: string;
  lines: Line[]; status: "draft" | "awaiting_approval" | "awaiting_payment" | "paid" | "void" | "billed";
  subtotal: Wei; vat: Wei; total: Wei; paid: Wei; payTo?: string; txHash?: string;
  /** The wallet account it was paid from: 1020 (the operating wallet) for live bills, 1000 before, 1010 demo history. */
  paidFrom?: "1000" | "1010" | "1020";
}
export interface Intent {
  id: string; invoiceId?: string; base: Wei; tag: number; amount: Wei; due: Wei; paid: Wei;
  status: "open" | "partly_paid" | "paid" | "overpaid" | "expired"; expiresAt: string; createdAt: string; label: string;
  /** Why it was closed early, e.g. "invoice voided". */
  closedReason?: string;
  /** The public pay link's secret (?s=). Never sent on chain; requests made before it existed have none and are not public. */
  secret?: string;
}
export type Outcome = "matched" | "policy" | "exception" | "held" | "blocked" | "outbound";
export interface Observed {
  txHash: string; block: number; from: string; to: string; amount: Wei; at: string;
  direction: "in" | "out"; gas?: Wei; outcome?: Outcome; rule?: string; intentId?: string;
  /** Arc Memo contract reference (memoId as UTF-8 text, or bytes32 hex). Names an intent id or invoice id. */
  memoId?: string;
  /** The bank rule that coded it (a receipt with no payment request). */
  ruleId?: string;
}
export interface Exception { id: string; txHash: string; reason: string; suggestions: string[]; at: string; resolvedAt?: string; resolution?: string }

export interface RiskRules {
  blocklist: string[]; reviewAbove: Wei; blockAbove: Wei; velocityCount: number; velocityWindowSec: number;
  payoutAllowlist: string[]; weights: { blocklist: number; amount: number; velocity: number; newPayee: number };
}
export interface RiskDecision { id: string; subject: string; kind: "inbound" | "payout"; decision: "allow" | "review" | "block"; score: number; reasons: string[]; at: string }
export interface Close { id: string; at: string; onChain: Wei; ledger: Wei; difference: Wei; ok: boolean }

export interface Books {
  org: { name: string; reportingCurrency: "ZAR"; rate: string; rateSource: string; collectionWallet: string };
  accounts: Account[]; entries: Entry[]; contacts: Contact[]; sales: SalesDoc[]; purchases: PurchaseDoc[];
  intents: Intent[]; observed: Observed[]; exceptions: Exception[]; risk: RiskRules; decisions: RiskDecision[];
  closes: Close[]; seq: number; cursor: number | null;
  /** Instant settlement to the merchant, net of a fee. Off (undefined) until enableSettlement. */
  settlement?: {
    feeBp: number; wallet: string;
    /** The live fee per gas (Circle's low max fee, or the local estimate), refreshed on sync. Decides instant or batched. */
    gasQuote?: GasQuote;
    /** An open batch is paid at the latest this long after it opened (default 900 s). */
    batchIntervalSec?: number;
    /** The operator confirmed the testnet notice for paying due batches without a click. */
    autoBatchPayouts?: boolean;
  };
  /** Small payouts gathered into one transfer each (user: "Batch small payouts"). */
  batches?: PayoutBatch[];
  settlements?: Settlement[];
  /** Duplicate payouts being sent back from the merchant wallet to the collection wallet. */
  refunds?: Refund[];
  /** The merchant's own money moved from the operating wallet (1020) back to the collection wallet (1000). */
  transfers?: InternalTransfer[];
  /** Set once the one-off correction moved past payout gas off the merchant's ledger. */
  payoutGasCorrected?: boolean;
  /** Rand rails, SIMULATED: no real rand moves. Off (undefined) until enableFiat. */
  fiat?: FiatBooks;
  rules?: BankRule[]; // optional: stores written before bank rules have none
  items?: import("./xero.ts").Item[]; // products and services (optional, as above)
  compliance?: import("./compliance/state.ts").ComplianceState; // compliance controls (optional, as above)
  tracking?: import("./tracking.ts").TrackingCategory[]; // Xero tracking categories, at most two (optional, as above)
  budgets?: import("./budgets.ts").Budget[]; // monthly budgets per income or expense account (optional, as above)
  history?: import("./approvals.ts").HistoryEvent[]; // who did what to a document, and notes (optional, as above)
}

/** Rand rails state (SIMULATION). Kept apart from observed/settlements/batches so nothing here can trigger a USDC send. */
export interface FiatBooks {
  /** The merchant's default settlement currency. */
  settleIn: Ccy;
  bankAccount: string;
  /** The provider's own records (today the simulator's). */
  provider: FiatState;
  payments: RandPayment[];
  randSettlements: RandSettlement[];
  /** Rule 3: one simulated EFT per business day carries all of that day's rand payouts to the merchant. */
  efts: RandEft[];
  /** Rand held in suspense (2150): an unknown reference, or a deposit for a voided invoice. */
  unmatched: { id: string; reference: string; amountCents: string; at: string; amount: Wei; reason?: string }[];
}
/** A customer's rand payment on an invoice. pending (bank transfer, waiting for the deposit) → paid. */
export interface RandPayment {
  id: string; requestId: string; collectionId: string; invoiceId: string; intentId?: string; method: FiatMethod; reference: string;
  amountCents: string; gross: Wei; fee: Wei; net: Wei; status: "pending" | "paid"; settleIn: Ccy;
  createdAt: string; paidAt?: string;
  randSettlementId?: string;
  /** Rand in, USDC out: the USDC drawn from the on-ramp float is paid out by this settlement, like a USDC receipt. */
  settlementId?: string;
  /** Why some or all of it was not applied to the invoice (voided: suspense; beyond what was owed: customer credit). */
  heldReason?: string;
}
/** A rand payout to the merchant's (simulated) bank, value date T+1. From a rand payment or a USDC receipt settled in rand. */
export interface RandSettlement {
  id: string; source: "rand" | "usdc"; sourceId: string; invoiceId?: string;
  gross: Wei; fee: Wei; net: Wei; netCents: string; eftId: string; valueDate: string;
  status: "scheduled" | "paid"; createdAt: string; paidAt?: string;
}

/** One off-ramp EFT: the day's rand payouts, sent as one (simulated) bank payout on its value date. */
export interface RandEft {
  id: string; valueDate: string; settlementIds: string[]; netCents: string; net: Wei;
  status: "scheduled" | "paid"; payoutId?: string; paidAt?: string;
}

/**
 * A merchant's USDC settlement off-ramped to rand (SIMULATED), value date T+1. It joins that day's EFT (rule 3), so the
 * merchant gets one bank payout per business day, whatever the number of payments.
 */
export function scheduleRandSettlement(b: Books, r: Omit<RandSettlement, "id" | "eftId" | "valueDate" | "status" | "createdAt">, now: Date): RandSettlement {
  const fiat = b.fiat!;
  fiat.efts ??= [];
  const valueDate = nextBusinessDay(sastDate(now));
  let eft = fiat.efts.find((x) => x.valueDate === valueDate && x.status === "scheduled" && !x.payoutId);
  if (!eft) { eft = { id: nextId(b, "eft"), valueDate, settlementIds: [], netCents: "0", net: "0", status: "scheduled" }; fiat.efts.push(eft); }
  const rs: RandSettlement = { ...r, id: nextId(b, "rst"), eftId: eft.id, valueDate, status: "scheduled", createdAt: now.toISOString() };
  fiat.randSettlements.push(rs);
  eft.settlementIds.push(rs.id);
  eft.netCents = (BigInt(eft.netCents) + BigInt(rs.netCents)).toString();
  eft.net = ws(w(eft.net) + w(rs.net));
  return rs;
}

/** The rand provider over the books' stored state. Today the simulator; a partner implementation slots in here. */
export function fiatProvider(b: Books): FiatProvider {
  if (!b.fiat) throw new Error("Rand payments are not switched on");
  const prov = createSimulator({ id: () => nextId(b, "fiat"), state: b.fiat.provider });
  b.fiat.provider = prov.state();
  return prov;
}
export const settleInOf = (b: Books, invoiceId?: string): Ccy =>
  (invoiceId ? b.sales.find((s) => s.id === invoiceId)?.settleIn : undefined) ?? b.fiat?.settleIn ?? "USDC";
/** USDC kept in the collection wallet for receipts settled in rand (fee and net): on chain, but credited off 1000. */
export const usdcHeldForRand = (b: Books) => (b.fiat?.randSettlements ?? []).filter((x) => x.source === "usdc").reduce((t, x) => t + w(x.gross), 0n);
export const settledInRand = (b: Books, receiptTx: string) => (b.fiat?.randSettlements ?? []).some((x) => x.source === "usdc" && x.sourceId === receiptTx);

/** Operating wallet → collection wallet. sending (saved first) → done, or refused (nothing booked). */
export interface InternalTransfer {
  id: string; requestId: string; amount: Wei; memo: string; status: "sending" | "done" | "refused";
  /** "float": a top-up of the on-ramp float (booked to 1060, not to the merchant's collection balance 1000). */
  kind?: "float";
  sendingAt: string; txHash?: string; doneAt?: string; reason?: string;
  /** The engine's gas for it, booked Dr 6100 / Cr 1020 (the operating wallet is not synced from the chain). */
  gas?: Wei;
}

/** A payout that went out twice: the extra transfer, and its refund. due → sending (saved first) → refunded. */
export interface Refund {
  id: string; duplicateTx: string; excId: string; settlementId?: string; amount: Wei;
  status: "due" | "sending" | "refunded";
  reason?: string; requestId?: string; sendingAt?: string; attempts?: number; txHash?: string; refundedAt?: string;
  /** Gas on the duplicate payout transfer: ArcRail's cost. */
  gas?: Wei;
}

/** One matched receipt's payout to the merchant: gross received, fee kept, net sent. */
export interface Settlement {
  id: string; receiptTx: string; intentId?: string; invoiceId?: string;
  /** Set instead of intentId for a receipt coded by a bank rule. */
  ruleId?: string;
  /** queued → sending (saved before the engine is called) → settled. A refusal returns it to queued. */
  gross: Wei; fee: Wei; net: Wei; status: "queued" | "sending" | "settled";
  /** Why it is still queued (the engine's refusal in plain words). */
  reason?: string; txHash?: string; queuedAt: string; settledAt?: string;
  /** The engine request id of the send in flight, and when it began. */
  requestId?: string; sendingAt?: string;
  /** Sends that ended dropped or reverted: the next send needs a fresh request id. */
  attempts?: number;
  /** Gas on the payout transfer: ArcRail's cost, never posted to the merchant's ledger. */
  gas?: Wei;
  /** The batch this payout travels in (one whose fee does not cover its own gas). */
  batchId?: string;
  /** The flat fee the merchant paid to take it out of its batch and send it now (rule 4), included in fee. */
  instantFee?: Wei;
}

/** One transfer carrying several small payouts. open -> sending (saved first) -> settled; a refusal returns it to open. */
export interface PayoutBatch {
  id: string; settlementIds: string[]; net: Wei; status: "open" | "sending" | "settled";
  openedAt: string;
  /** Full: no more payments join; due now. */
  sealed?: boolean;
  requestId?: string; sendingAt?: string; attempts?: number; reason?: string; txHash?: string; settledAt?: string;
  /** Gas on the batch transfer: ArcRail's cost. */
  gas?: Wei;
}

export const CHART: Account[] = [
  { code: "1000", name: "Collection wallet (Arc testnet)", type: "asset", live: true },
  { code: "1010", name: "Operating wallet (demo history)", type: "asset" },
  { code: "1100", name: "Accounts receivable", type: "asset" },
  { code: "1300", name: "VAT input", type: "asset" },
  { code: "2000", name: "Accounts payable", type: "liability" },
  { code: "2100", name: "VAT output", type: "liability" },
  { code: "2150", name: "Suspense: unidentified receipts", type: "liability" },
  { code: "2160", name: "Held for risk review", type: "liability" },
  { code: "2200", name: "Customer credits and overpayments", type: "liability" },
  { code: "3000", name: "Owner's equity", type: "equity" },
  { code: "4000", name: "Sales", type: "income" },
  { code: "4100", name: "Other income", type: "income" },
  { code: "5000", name: "Cost of sales", type: "expense" },
  { code: "6000", name: "Operating expenses", type: "expense" },
  { code: "6100", name: "Network fees (gas)", type: "expense" },
  { code: "6200", name: "Software and subscriptions", type: "expense" },
];

export const DEFAULT_RISK: RiskRules = {
  blocklist: ["0x098b716b8aaf21512996dc57eb0615e2383e2f96", "0xbad0000000000000000000000000000000000bad"],
  reviewAbove: ws(5n * 10n ** 17n), // 0.5 USDC on testnet
  blockAbove: ws(10n ** 18n), // 1 USDC: the desk's per-transfer cap
  velocityCount: 4, velocityWindowSec: 600,
  payoutAllowlist: [],
  weights: { blocklist: 100, amount: 40, velocity: 35, newPayee: 30 },
};

export function emptyBooks(collectionWallet: string): Books {
  return {
    org: { name: "Novatechnology Co", reportingCurrency: "ZAR", rate: "18.10", rateSource: "Demo fixed rate (replace with a live feed)", collectionWallet: collectionWallet.toLowerCase() },
    accounts: CHART.map((a) => ({ ...a })), entries: [], contacts: [], sales: [], purchases: [], intents: [], observed: [],
    exceptions: [], risk: structuredClone(DEFAULT_RISK), decisions: [], closes: [], seq: 1, cursor: null,
  };
}

export const nextId = (b: Books, p: string) => `${p}_${(b.seq++).toString().padStart(5, "0")}`;
const today = (d = new Date()) => d.toISOString().slice(0, 10);

/* ---------- ledger ---------- */
export function post(b: Books, memo: string, lines: { account: string; amount: bigint; tracking?: Tracking }[], ref?: string, date = today()): string {
  const sum = lines.reduce((s, l) => s + l.amount, 0n);
  if (sum !== 0n) throw new Error(`Unbalanced transaction "${memo}": off by ${sum}`);
  for (const l of lines) if (!b.accounts.some((a) => a.code === l.account)) throw new Error(`Unknown account ${l.account}`);
  const txn = nextId(b, "txn");
  for (const l of lines) if (l.amount !== 0n) b.entries.push({ id: nextId(b, "ent"), txn, date, account: l.account, amount: ws(l.amount), memo, ref, ...(l.tracking && Object.keys(l.tracking).length ? { tracking: { ...l.tracking } } : {}) });
  return txn;
}
/** Wallets on chain (the chain is their record) and the receivable/payable controls (their documents are). Never hand-posted. */
export const MANUAL_BLOCKED = new Set(["1000", "1020", "1100", "2000", "1030", "1040", "1060"]);
/** A manual journal: balanced, at least two lines, none on a wallet or control account. Tagged ref "manual". */
export function manualJournal(b: Books, narration: string, lines: { account: string; amount: bigint; tracking?: Tracking }[], date?: string): string {
  const used = lines.filter((l) => l.amount !== 0n);
  for (const l of used) checkTracking(b, l.tracking, l.account);
  if (used.length < 2) throw new Error("A journal needs at least two lines with amounts");
  const bad = used.find((l) => MANUAL_BLOCKED.has(l.account));
  if (bad) throw new Error(`${bad.account} cannot take a manual journal: it follows the chain or its documents`);
  return post(b, narration.trim() || "Manual journal", used, "manual", date);
}
/**
 * Tracking on a line must name known categories and their options (at most two categories, Xero's limit), and only on
 * an income or expense account. Empty options are dropped.
 */
export function checkTracking(b: Books, t: Tracking | undefined, account: string): void {
  if (!t) return;
  for (const k of Object.keys(t)) if (!t[k]) delete t[k];
  const keys = Object.keys(t);
  if (!keys.length) return;
  if (keys.length > 2) throw new Error("A line takes at most two tracking categories");
  const type = b.accounts.find((a) => a.code === account)?.type;
  if (type !== "income" && type !== "expense") throw new Error(`Tracking goes on income and expense lines, not ${account}`);
  for (const k of keys) {
    const c = b.tracking?.find((x) => x.id === k);
    if (!c) throw new Error(`Unknown tracking category ${k}`);
    if (!c.options.some((o) => o.id === t[k])) throw new Error(`${c.name} has no option ${t[k]}`);
  }
}
export const balance = (b: Books, account: string, to?: string) =>
  b.entries.filter((e) => e.account === account && (!to || e.date <= to)).reduce((s, e) => s + w(e.amount), 0n);

/* ---------- documents ---------- */
export function totals(lines: Line[]) {
  let subtotal = 0n, vat = 0n;
  for (const l of lines) {
    const net = lineNet(l);
    subtotal += net;
    vat += pct(net, l.vatBp);
  }
  return { subtotal, vat, total: subtotal + vat };
}

/** What a draft must satisfy before it is saved: a known contact of the right kind, a due date, and lines that make sense. */
function checkDoc(b: Books, side: "customer" | "supplier", d: { contactId: string; dueDate: string; lines: Line[] }) {
  const c = b.contacts.find((x) => x.id === d.contactId);
  if (!c || c.kind !== side) throw new Error(`Choose a ${side}`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.dueDate) || Number.isNaN(Date.parse(d.dueDate))) throw new Error("Enter a due date");
  if (!d.lines.length) throw new Error("Add at least one line");
  const want = side === "customer" ? "income" : "expense";
  d.lines.forEach((l, i) => {
    const n = `Line ${i + 1}`;
    try { l.qty4 = String(qty4Of(l)); delete l.qty; } catch (e) { throw new Error(`${n}: ${(e as Error).message}`); }
    if (w(l.unit) < 0n) throw new Error(`${n}: the price cannot be negative`);
    if (l.vatBp !== 0 && l.vatBp !== 1500) throw new Error(`${n}: VAT must be 15% or zero-rated`);
    if (b.accounts.find((a) => a.code === l.account)?.type !== want) throw new Error(`${n}: use an ${want} account`);
    try { checkTracking(b, l.tracking, l.account); } catch (e) { throw new Error(`${n}: ${(e as Error).message}`); }
  });
  if (totals(d.lines).total <= 0n) throw new Error("The total must be more than zero");
}

/** The invoice a credit note may reduce: approved, same customer, and owing at least the credit note's total. */
function creditTarget(b: Books, cn: { contactId: string; appliesTo?: string; number?: string }, total: bigint): SalesDoc {
  if (!cn.appliesTo) throw new Error("Choose the invoice this credit note applies to");
  const inv = b.sales.find((x) => x.id === cn.appliesTo);
  if (!inv || inv.kind !== "invoice" || !["awaiting_payment", "partly_paid", "overdue"].includes(inv.status)) throw new Error("A credit note applies to an approved invoice that is still owing");
  if (inv.contactId !== cn.contactId) throw new Error("A credit note applies to an invoice for the same customer");
  if (total > outstanding(inv)) throw new Error(`The credit note is more than ${inv.number} still owes`);
  return inv;
}

export function createSales(b: Books, d: { kind: SalesKind; contactId: string; lines: Line[]; dueDate: string; issueDate?: string; reference?: string; repeating?: "monthly" | null; appliesTo?: string }): SalesDoc {
  if (!["invoice", "quote", "credit_note"].includes(d.kind)) throw new Error("Unknown document type");
  checkDoc(b, "customer", d);
  const t = totals(d.lines);
  if (d.kind === "credit_note") creditTarget(b, d, t.total);
  const prefix = d.kind === "invoice" ? "INV" : d.kind === "quote" ? "QU" : "CN";
  const count = b.sales.filter((s) => s.kind === d.kind).length + 1;
  const doc: SalesDoc = {
    id: nextId(b, d.kind), kind: d.kind, number: `${prefix}-${String(count).padStart(4, "0")}`, contactId: d.contactId,
    issueDate: d.issueDate ?? today(), dueDate: d.dueDate, lines: d.lines, status: "draft",
    subtotal: ws(t.subtotal), vat: ws(t.vat), total: ws(t.total), paid: "0", credited: "0",
    repeating: d.repeating ?? null, reference: d.reference, appliesTo: d.appliesTo,
  };
  b.sales.push(doc);
  return doc;
}

/** Approve: posts the invoice (Dr AR, Cr sales, Cr VAT) or applies a credit note. Quotes post nothing. */
export function approveSales(b: Books, id: string, date?: string): SalesDoc {
  const d = mustSales(b, id);
  if (d.status !== "draft" && d.status !== "awaiting_approval") throw new Error(`${d.number} is already ${d.status}`);
  if (d.kind === "quote") { d.status = "awaiting_payment"; return d; }
  const lines = d.lines.map((l) => ({ account: l.account, amount: -lineNet(l), tracking: l.tracking }));
  if (d.kind === "invoice") {
    post(b, `${d.number} issued`, [{ account: "1100", amount: w(d.total) }, ...lines, { account: "2100", amount: -w(d.vat) }], d.id, date ?? d.issueDate);
    d.status = "awaiting_payment";
  } else {
    const target = creditTarget(b, d, w(d.total));
    post(b, `${d.number} credit note`, [{ account: "1100", amount: -w(d.total) }, ...lines.map((l) => ({ ...l, amount: -l.amount })), { account: "2100", amount: w(d.vat) }], d.id, date ?? d.issueDate);
    target.credited = ws(w(target.credited) + w(d.total)); refreshStatus(b, target);
    d.status = "paid";
  }
  return d;
}

export function convertQuote(b: Books, id: string, dueDate: string): SalesDoc {
  const q = mustSales(b, id);
  if (q.kind !== "quote") throw new Error("Not a quote");
  if (q.status === "invoiced") throw new Error(`${q.number} is already invoiced`);
  if (q.status !== "awaiting_payment" && q.status !== "accepted") throw new Error(`Approve ${q.number} before converting it (it is ${q.status})`);
  q.status = "invoiced";
  return createSales(b, { kind: "invoice", contactId: q.contactId, lines: q.lines, dueDate, reference: q.number });
}

/**
 * Void an invoice. An approved one is reversed on the date it was posted, so it leaves every report like Xero's void.
 * Refused: anything but an invoice, a second void, a payment received, or a credit note applied (remove those first).
 */
export function voidSales(b: Books, id: string): SalesDoc {
  const d = mustSales(b, id);
  if (d.kind !== "invoice") throw new Error("Only invoices can be voided");
  if (d.status === "void") throw new Error(`${d.number} is already void`);
  if (w(d.paid) > 0n) throw new Error("Paid invoices cannot be voided");
  if (w(d.credited) > 0n) throw new Error(`${d.number} has a credit note applied: it cannot be voided`);
  const issued = b.entries.find((e) => e.ref === d.id && e.account === "1100");
  if (issued) post(b, `${d.number} voided`, [{ account: "1100", amount: -w(d.total) }, ...d.lines.map((l) => ({ account: l.account, amount: lineNet(l), tracking: l.tracking })), { account: "2100", amount: w(d.vat) }], d.id, issued.date);
  d.status = "void";
  return d;
}

export const outstanding = (d: SalesDoc | PurchaseDoc) => w(d.total) - w(d.paid) - ("credited" in d ? w(d.credited) : 0n) - ("writtenOff" in d && d.writtenOff ? w(d.writtenOff) : 0n);

export function refreshStatus(b: Books, d: SalesDoc, now = today()) {
  if (d.kind !== "invoice" || d.status === "void" || d.status === "draft" || d.status === "awaiting_approval") return;
  const due = outstanding(d);
  if (due <= 0n) d.status = "paid";
  else if (w(d.paid) > 0n) d.status = "partly_paid";
  else d.status = d.dueDate < now ? "overdue" : "awaiting_payment";
  void b;
}

export function createPurchase(b: Books, d: { kind: PurchaseKind; contactId: string; lines: Line[]; dueDate: string; issueDate?: string; payTo?: string }): PurchaseDoc {
  if (d.kind !== "bill" && d.kind !== "purchase_order") throw new Error("Unknown document type");
  checkDoc(b, "supplier", d);
  const t = totals(d.lines);
  const prefix = d.kind === "bill" ? "BILL" : "PO";
  const count = b.purchases.filter((s) => s.kind === d.kind).length + 1;
  const doc: PurchaseDoc = {
    id: nextId(b, d.kind), kind: d.kind, number: `${prefix}-${String(count).padStart(4, "0")}`, contactId: d.contactId,
    issueDate: d.issueDate ?? today(), dueDate: d.dueDate, lines: d.lines, status: "draft",
    subtotal: ws(t.subtotal), vat: ws(t.vat), total: ws(t.total), paid: "0", payTo: d.payTo?.toLowerCase(),
  };
  b.purchases.push(doc);
  return doc;
}

export function approvePurchase(b: Books, id: string, date?: string): PurchaseDoc {
  const d = mustPurchase(b, id);
  if (d.status !== "draft" && d.status !== "awaiting_approval") throw new Error(`${d.number} is already ${d.status}`);
  if (d.kind === "purchase_order") { d.status = "awaiting_payment"; return d; }
  const lines = d.lines.map((l) => ({ account: l.account, amount: lineNet(l), tracking: l.tracking }));
  post(b, `${d.number} received`, [...lines, { account: "1300", amount: w(d.vat) }, { account: "2000", amount: -w(d.total) }], d.id, date ?? d.issueDate);
  d.status = "awaiting_payment";
  return d;
}

export function convertPo(b: Books, id: string, dueDate: string): PurchaseDoc {
  const po = mustPurchase(b, id);
  if (po.kind !== "purchase_order") throw new Error("Not a purchase order");
  if (po.status === "billed") throw new Error(`${po.number} is already billed`);
  if (po.status !== "awaiting_payment") throw new Error(`Approve ${po.number} before converting it (it is ${po.status})`);
  po.status = "billed";
  return createPurchase(b, { kind: "bill", contactId: po.contactId, lines: po.lines, dueDate, payTo: po.payTo });
}

/** Why a purchase document cannot be paid now, in plain words; null when it is an approved bill awaiting payment. */
export function billNotPayable(d: PurchaseDoc): string | null {
  if (d.kind !== "bill") return `${d.number} is a purchase order. Convert it to a bill and approve it before paying. Nothing was sent.`;
  if (d.status === "awaiting_payment") return null;
  if (d.status === "draft" || d.status === "awaiting_approval") return `${d.number} is a draft. Approve it first, then pay. Nothing was sent.`;
  if (d.status === "paid") return `${d.number} is already paid. Nothing was sent.`;
  if (d.status === "void") return `${d.number} is void. Nothing was sent.`;
  return `${d.number} is ${d.status.replace(/_/g, " ")}, not awaiting payment. Nothing was sent.`;
}

/** Record a bill payment that has been signed and broadcast (or a historical one from the demo wallet). */
export function recordBillPayment(b: Books, id: string, amount: bigint, wallet: "1000" | "1010" | "1020", txHash?: string, date?: string, gasWei = 0n) {
  const d = mustPurchase(b, id);
  post(b, `${d.number} paid`, [{ account: "2000", amount }, { account: wallet, amount: -amount }], d.id, date);
  // The operating wallet is not synced from the chain, so its gas is booked from the engine's receipt here.
  if (gasWei > 0n) post(b, `${d.number} payment gas`, [{ account: "6100", amount: gasWei }, { account: wallet, amount: -gasWei }], txHash ?? d.id, date);
  d.paidFrom = wallet;
  d.paid = ws(w(d.paid) + amount);
  if (txHash) d.txHash = txHash;
  if (outstanding(d) <= 0n) d.status = "paid";
}

/** "Mark paid (demo)": settle what an approved bill still owes from the demo operating wallet (1010). No chain transfer. */
export function markBillPaidDemo(b: Books, id: string): PurchaseDoc {
  const d = mustPurchase(b, id);
  if (d.kind !== "bill") throw new Error("Only bills can be paid");
  if (d.status === "paid") throw new Error(`${d.number} is already paid`);
  if (d.status !== "awaiting_payment") throw new Error(`Approve ${d.number} before paying it (it is ${d.status})`);
  recordBillPayment(b, d.id, outstanding(d), "1010");
  return d;
}

/* ---------- payment intents (unique amount tags) ---------- */
/** amount = base + tag micro-USDC. The tag (1..9999) is the payment reference; base is whole cents. */
/** A reference tag (1..9999) not used by any open or partly paid request. */
function freeTag(b: Books): number {
  const used = new Set(b.intents.filter((i) => i.status === "open" || i.status === "partly_paid").map((i) => i.tag));
  let tag = 0;
  for (let n = 0; n < 50 && (!tag || used.has(tag)); n++) tag = 1 + Math.floor(Math.random() * 9999);
  if (used.has(tag)) throw new Error("No free tag");
  return tag;
}

/**
 * A pay link for an amount owed: the tag is drawn first, then the smallest whole-cent base so that
 * base + tag covers what is owed. The customer never sends less than the invoice, and less than a cent more.
 */
export function createIntentCovering(b: Books, owed: bigint, label: string, invoiceId?: string, ttlSec = 3600, now = new Date()): Intent {
  const tag = freeTag(b);
  const cent = MICRO * 10000n;
  const rest = owed - BigInt(tag) * MICRO;
  const base = rest <= 0n ? 0n : ((rest + cent - 1n) / cent) * cent;
  return createIntent(b, base, label, invoiceId, ttlSec, now, tag);
}

/** Random base-36 characters (rejection sampling, so every character is equally likely). */
const unguessable = (n: number) => {
  let out = "";
  while (out.length < n) for (const x of globalThis.crypto.getRandomValues(new Uint8Array(n))) if (x < 252 && out.length < n) out += "0123456789abcdefghijklmnopqrstuvwxyz"[x % 36];
  return out;
};
/**
 * A public read of a payment request must carry its link secret. The id rides on chain as the payment's memo, so the
 * secret is kept apart from it. No secret given = the keyed merchant (the gate lets public reads through only with one).
 */
export function intentSecretOk(i: { secret?: string }, given: string | undefined): boolean {
  if (given === undefined) return true;
  return !!i.secret && given.length === i.secret.length && given === i.secret;
}
export function createIntent(b: Books, base: bigint, label: string, invoiceId?: string, ttlSec = 3600, now = new Date(), fixedTag?: number): Intent {
  if (base % (MICRO * 10000n) !== 0n) throw new Error("Base must be whole cents");
  const tag = fixedTag ?? freeTag(b);
  const intent: Intent = {
    id: nextId(b, "pi"), secret: unguessable(24), invoiceId, base: ws(base), tag, amount: ws(base + BigInt(tag) * MICRO), due: ws(base + BigInt(tag) * MICRO), paid: "0",
    status: "open", expiresAt: new Date(now.getTime() + ttlSec * 1000).toISOString(), createdAt: now.toISOString(), label,
  };
  b.intents.push(intent);
  if (invoiceId) mustSales(b, invoiceId).intentId = intent.id;
  return intent;
}
export const tagOf = (amount: bigint) => Number((amount / MICRO) % 10000n);

/* ---------- risk ---------- */
/** An external screening verdict (see compliance.server.ts). It can only tighten the local decision. */
export interface Screening { source: string; verdict: "approved" | "review" | "denied" | "unavailable"; detail: string }
export function assess(b: Books, m: { kind: "inbound" | "payout"; counterparty: string; amount: bigint; subject: string; at?: string; screen?: Screening }): RiskDecision {
  const r = b.risk, reasons: string[] = [];
  let score = 0, block = false;
  const cp = m.counterparty.toLowerCase();
  const sc = m.screen;
  if (sc) {
    reasons.push(sc.verdict === "unavailable" ? `Screening: ${sc.source} decides (${sc.detail})` : `Screening by ${sc.source}: ${sc.verdict}${sc.detail ? ` (${sc.detail})` : ""}`);
    if (sc.verdict === "denied") { score += r.weights.blocklist; block = true; } else if (sc.verdict === "review") score += 30;
  }
  if (r.blocklist.map((x) => x.toLowerCase()).includes(cp)) { score += r.weights.blocklist; block = true; reasons.push("Counterparty is on the blocklist"); }
  if (m.amount > w(r.blockAbove)) { score += r.weights.amount; block = true; reasons.push("Amount is above the block limit"); }
  else if (m.amount > w(r.reviewAbove)) { score += r.weights.amount; reasons.push("Amount is above the review threshold"); }
  if (m.kind === "inbound") {
    const since = Date.parse(m.at ?? new Date().toISOString()) - r.velocityWindowSec * 1000;
    const recent = b.observed.filter((o) => o.direction === "in" && o.from === cp && Date.parse(o.at) >= since).length;
    if (recent > r.velocityCount) { score += r.weights.velocity; reasons.push(`${recent} payments from this wallet in ${r.velocityWindowSec / 60} min`); }
  } else if (r.payoutAllowlist.length && !r.payoutAllowlist.map((x) => x.toLowerCase()).includes(cp)) {
    score += r.weights.newPayee; reasons.push("Payee is not on the payout allowlist");
  }
  const decision: RiskDecision["decision"] = block ? "block" : score >= 30 ? "review" : "allow";
  const d: RiskDecision = { id: nextId(b, "risk"), subject: m.subject, kind: m.kind, decision, score, reasons: reasons.length ? reasons : ["No rules triggered"], at: new Date().toISOString() };
  b.decisions.push(d);
  return d;
}

/* ---------- reconciliation ---------- */
/** Record a transfer seen on chain. Returns false if already known (idempotent). */
export function observe(b: Books, o: Omit<Observed, "outcome" | "rule" | "intentId">): boolean {
  if (b.observed.some((x) => x.txHash === o.txHash)) return false;
  b.observed.push({ ...o, from: o.from.toLowerCase(), to: o.to.toLowerCase() });
  return true;
}

/**
 * Split a receipt against an intent: the receivable (capped at both the intent's remaining
 * amount and the invoice's outstanding), the reference tag's rounding (4100) and any true
 * overpayment (2200). Returns the credit lines; the caller adds the debit side.
 */
function splitReceipt(b: Books, i: Intent, amount: bigint) {
  const remaining = w(i.due) - w(i.paid);
  const inv = i.invoiceId ? mustSales(b, i.invoiceId) : null;
  const intentPart = amount <= remaining ? amount : remaining; // what this intent expected
  const credit = amount - intentPart; // true overpayment or duplicate
  const invDue = inv ? outstanding(inv) : intentPart;
  const toAr = intentPart <= invDue ? intentPart : invDue;
  const rounding = intentPart - toAr; // the reference tag's micro-USDC on top of the invoice total
  const lines = [{ account: inv ? "1100" : "4000", amount: -toAr }];
  if (rounding > 0n) lines.push({ account: "4100", amount: -rounding });
  if (credit > 0n) lines.push({ account: "2200", amount: -credit });
  return { inv, remaining, toAr, credit, lines };
}

function applyToIntent(b: Books, i: Intent, amount: bigint, o: Observed): { rule: string; credit: bigint } {
  const { inv, remaining, toAr, credit, lines: credits } = splitReceipt(b, i, amount);
  const lines = [{ account: "1000", amount }, ...credits];
  post(b, `Payment ${o.txHash.slice(0, 10)} for ${inv?.number ?? i.label}`, lines, o.txHash, o.at.slice(0, 10));
  i.paid = ws(w(i.paid) + amount);
  if (inv) { inv.paid = ws(w(inv.paid) + toAr); refreshStatus(b, inv); }
  const rule = credit > 0n ? (remaining > 0n ? "overpaid: excess held as customer credit" : "duplicate: held as customer credit for refund") : amount < remaining ? "underpaid: intent stays partly paid" : "exact match";
  i.status = w(i.paid) > w(i.due) ? "overpaid" : w(i.paid) === w(i.due) ? "paid" : "partly_paid";
  closeIfInvoicePaid(i, inv);
  return { rule, credit };
}

/** A request whose invoice is fully paid is done, even if less than its tagged amount arrived (a round amount matched by hand). */
function closeIfInvoicePaid(i: Intent, inv: SalesDoc | null | undefined) {
  if (inv && i.status === "partly_paid" && outstanding(inv) <= 0n) i.status = "paid";
}

/** Close every partly paid request whose invoice is already fully paid (records from before closeIfInvoicePaid). Returns how many. */
export function closePaidRequests(b: Books): number {
  let n = 0;
  for (const i of b.intents) {
    if (i.status !== "partly_paid" || !i.invoiceId) continue;
    closeIfInvoicePaid(i, b.sales.find((s) => s.id === i.invoiceId));
    if (i.status !== "partly_paid") n++;
  }
  return n;
}

/** The most a write-off may clear: one US cent. */
export const WRITE_OFF_LIMIT = MICRO * 10000n;

/** Close an open or partly paid payment request early, with the reason; "Get pay link" then issues a fresh one. */
export function expireIntent(b: Books, id: string, reason: string) {
  const i = b.intents.find((x) => x.id === id);
  if (!i) throw new Error(`No payment request ${id}`);
  if (i.status !== "open" && i.status !== "partly_paid") throw new Error(`${id} is ${i.status}, not open`);
  i.status = "expired"; i.closedReason = reason;
  return i;
}

/** Write off what is still owed on an approved invoice, if it is 0.01 USDC or less: Dr 6000 rounding / Cr 1100. */
export function writeOffSmallBalance(b: Books, id: string, limit = WRITE_OFF_LIMIT) {
  const d = mustSales(b, id);
  if (d.kind !== "invoice") throw new Error(`${d.number} is not an invoice`);
  if (d.status === "draft" || d.status === "awaiting_approval") throw new Error(`${d.number} is a draft: approve or delete it instead`);
  if (d.status === "void") throw new Error(`${d.number} is void`);
  const owed = outstanding(d);
  if (owed <= 0n) throw new Error(`${d.number} has nothing owed`);
  if (owed > limit) throw new Error(`Only a balance of ${fmtExact(limit)} USDC or less can be written off; ${d.number} owes ${fmtExact(owed)}`);
  post(b, `${d.number} small balance written off (rounding)`, [{ account: "6000", amount: owed }, { account: "1100", amount: -owed }], d.id);
  d.writtenOff = ws(w(d.writtenOff ?? "0") + owed);
  refreshStatus(b, d);
  for (const i of b.intents) if (i.invoiceId === d.id && (i.status === "open" || i.status === "partly_paid")) { i.status = "expired"; i.closedReason = "balance written off"; }
  return d;
}

/** Write-ahead: record the transfer as sending under its request id. The caller saves the books, then calls the engine. */
export function beginTransfer(b: Books, t: { requestId: string; amount: bigint; memo: string; kind?: "float" }, at = new Date()): InternalTransfer {
  if ((b.transfers ?? []).some((x) => x.requestId === t.requestId && x.status !== "refused")) throw new Error(`Transfer ${t.requestId} already exists`);
  const rec: InternalTransfer = { id: nextId(b, "xfr"), requestId: t.requestId, amount: ws(t.amount), memo: t.memo, status: "sending", sendingAt: at.toISOString(), ...(t.kind ? { kind: t.kind } : {}) };
  (b.transfers ??= []).push(rec);
  return rec;
}

/** The engine sent it: Dr 1000 collection wallet (or 1060 on-ramp float for a float top-up) / Cr 1020 operating wallet. */
export function recordTransfer(b: Books, id: string, txHash: string, at = new Date(), gasWei?: bigint) {
  const t = (b.transfers ?? []).find((x) => x.id === id);
  if (!t) throw new Error(`No transfer ${id}`);
  if (t.status === "done") throw new Error(`${id} is already done`);
  post(b, t.memo, [{ account: t.kind === "float" ? "1060" : "1000", amount: w(t.amount) }, { account: "1020", amount: -w(t.amount) }], txHash, at.toISOString().slice(0, 10));
  t.status = "done"; t.txHash = txHash; t.doneAt = at.toISOString(); t.reason = undefined;
  if (gasWei !== undefined) bookTransferGas(b, t.id, gasWei);
}

/** Book a sent transfer's gas once (Dr 6100 / Cr 1020). Returns false if it was already booked or the transfer is not done. */
export function bookTransferGas(b: Books, id: string, gasWei: bigint): boolean {
  const t = (b.transfers ?? []).find((x) => x.id === id);
  if (!t || t.status !== "done" || t.gas !== undefined) return false;
  if (gasWei > 0n) post(b, `${t.memo} (network fee)`, [{ account: "6100", amount: gasWei }, { account: "1020", amount: -gasWei }], t.txHash, (t.doneAt ?? new Date().toISOString()).slice(0, 10));
  t.gas = ws(gasWei);
  return true;
}

export function refuseTransfer(b: Books, id: string, reason: string) {
  const t = (b.transfers ?? []).find((x) => x.id === id);
  if (t && t.status === "sending") { t.status = "refused"; t.reason = reason; }
}

/** Voiding an invoice expires its open pay links, so nothing more is collected against it. */
export function expireIntentsOfVoided(b: Books, invoiceId: string) {
  for (const i of b.intents) {
    if (i.invoiceId === invoiceId && (i.status === "open" || i.status === "partly_paid")) { i.status = "expired"; i.closedReason = "invoice voided"; }
  }
}

/** The intent a receipt pays: the one its memo names (intent id or invoice id) first, else the one its amount tag names. */
function pickIntent(b: Books, o: Observed, tag: number): { live?: Intent; note?: string } {
  const pick = (xs: Intent[]) => {
    const s = xs.sort((a, c) => c.createdAt.localeCompare(a.createdAt));
    return s.find((i) => i.status === "open" || i.status === "partly_paid") ?? s[0];
  };
  const byTag = pick(b.intents.filter((i) => i.tag === tag && tag !== 0));
  const byMemo = o.memoId ? pick(b.intents.filter((i) => i.id === o.memoId || i.invoiceId === o.memoId)) : undefined;
  if (byMemo) return { live: byMemo, note: byTag && byTag !== byMemo ? `memo ${o.memoId} wins over the amount tag (${byTag.id})` : `memo ${o.memoId}` };
  // The last part of a split is exactly what is left on one partly paid request (it cannot carry the tag and still
  // sum to the amount due). Only when exactly one request is left with that amount, and the tag does not already name
  // a request that this amount finishes.
  const amount = w(o.amount);
  const left = (i: Intent) => w(i.due) - w(i.paid);
  const byRest = b.intents.filter((i) => i.status === "partly_paid" && left(i) === amount);
  if (byRest.length === 1 && byRest[0] !== byTag && !(byTag && (byTag.status === "open" || byTag.status === "partly_paid") && left(byTag) === amount)) {
    return { live: byRest[0], note: "exact remaining amount" };
  }
  return { live: byTag, note: o.memoId && byTag ? `memo ${o.memoId} not recognised; matched by amount tag` : undefined };
}

/** Match every unprocessed inbound transfer. Idempotent: processed transfers are skipped. */
export function reconcile(b: Books, now = new Date(), skipRisk = new Set<string>(), screens: Record<string, Screening> = {}): Observed[] {
  const screenOf = (a: string) => Object.entries(screens).find(([k]) => k.toLowerCase() === a.toLowerCase())?.[1];
  const done: Observed[] = [];
  for (const i of b.intents) if (i.status === "open" && Date.parse(i.expiresAt) < now.getTime()) i.status = "expired";
  for (const o of b.observed) {
    if (o.outcome) continue;
    const amount = w(o.amount);
    if (o.direction === "out") {
      // A batch transfer carries several payouts: one expected outbound, its gas ArcRail's.
      let batch = b.batches?.find((x) => x.txHash === o.txHash);
      const batchInFlight = batch ? undefined : b.batches?.find((x) => x.status === "sending" && o.from === b.org.collectionWallet.toLowerCase() && o.to === b.settlement?.wallet && amount === w(x.net) && near(x.sendingAt, o.at));
      if (batchInFlight) { recordBatch(b, batchInFlight.id, o.txHash, new Date(o.at)); batch = batchInFlight; }
      if (batch) {
        batch.gas = ws(w(o.gas ?? "0"));
        o.outcome = "outbound";
        o.rule = "batch payout of " + batch.settlementIds.length + " payments to merchant (gas is ArcRail's cost)" + (batchInFlight ? "; matched to the batch in flight by wallet, amount and time" : "");
        done.push(o);
        continue;
      }
      let payout = b.settlements?.find((s) => s.txHash === o.txHash);
      // A payout whose request was cut off after signing: the chain shows its transfer before the engine answered us.
      const inFlight = payout ? undefined : b.settlements?.find((s) => s.status === "sending" && looksLikePayout(b, s, o, s.sendingAt));
      if (inFlight) { recordSettlement(b, inFlight.id, o.txHash, new Date(o.at)); payout = inFlight; }
      if (payout) {
        // The net was posted when it was sent. Its gas is ArcRail's cost (user: "ArcRail pays it"): tracked on the
        // settlement and netted against ArcRail's retained fees, never posted to the merchant's ledger.
        payout.gas = ws(w(o.gas ?? "0"));
        o.outcome = "outbound";
        o.rule = `settlement of ${payout.receiptTx.slice(0, 10)} to merchant (gas is ArcRail's cost)${inFlight ? "; matched to the payout in flight by wallet, amount and time" : ""}`;
        done.push(o);
        continue;
      }
      const dup = b.settlements?.find((s) => s.status === "settled" && looksLikePayout(b, s, o, s.settledAt));
      if (dup) {
        post(b, `Duplicate payout ${o.txHash.slice(0, 10)}`, [{ account: "2150", amount: amount + w(o.gas ?? "0") }, { account: "1000", amount: -(amount + w(o.gas ?? "0")) }], o.txHash, o.at.slice(0, 10));
        o.outcome = "exception";
        o.rule = `duplicate payout of ${dup.id}`;
        b.exceptions.push({ id: nextId(b, "exc"), txHash: o.txHash, reason: `Duplicate payout: settlement ${dup.id} for receipt ${dup.receiptTx.slice(0, 10)} was already paid by ${dup.txHash!.slice(0, 10)}`, suggestions: [], at: now.toISOString() });
        done.push(o);
        continue;
      }
      const bill = b.purchases.find((p) => p.txHash === o.txHash);
      post(b, `Outbound ${o.txHash.slice(0, 10)}${bill ? ` for ${bill.number}` : ""}`, bill ? [{ account: "6100", amount: w(o.gas ?? "0") }, { account: "1000", amount: -w(o.gas ?? "0") }] : [{ account: "2150", amount: amount + w(o.gas ?? "0") }, { account: "1000", amount: -(amount + w(o.gas ?? "0")) }], o.txHash, o.at.slice(0, 10));
      o.outcome = bill ? "outbound" : "exception";
      o.rule = bill ? `payment of ${bill.number} (gas recorded)` : "outbound transfer not created by ArcRail";
      if (!bill) b.exceptions.push({ id: nextId(b, "exc"), txHash: o.txHash, reason: "Money left the collection wallet without an ArcRail instruction", suggestions: [], at: now.toISOString() });
      done.push(o);
      continue;
    }
    // The merchant's own money moved back from the operating wallet: already booked (Dr 1000 / Cr 1020) when sent.
    let xfer = b.transfers?.find((t) => t.txHash === o.txHash);
    const xferInFlight = xfer ? undefined : b.transfers?.find((t) => t.status === "sending" && o.from === b.settlement?.wallet && o.to === b.org.collectionWallet.toLowerCase() && amount === w(t.amount) && near(t.sendingAt, o.at));
    if (xferInFlight) { recordTransfer(b, xferInFlight.id, o.txHash, new Date(o.at)); xfer = xferInFlight; }
    if (xfer) {
      o.outcome = "matched";
      o.rule = `transfer from the operating wallet: ${xfer.memo}`;
      done.push(o);
      continue;
    }
    // A bill paid from the operating wallet: on testnet its only allowed destination is the collection wallet.
    // Already booked (Dr AP / Cr 1020) when it was sent; it is not a customer receipt.
    const billIn = b.purchases.find((p) => p.txHash === o.txHash && p.paidFrom === "1020");
    if (billIn) {
      o.outcome = "matched";
      o.rule = `bill ${billIn.number} paid from the operating wallet (testnet routing into the collection wallet)`;
      done.push(o);
      continue;
    }
    // A refund of a duplicate payout coming back from the merchant wallet: already booked, not a customer receipt.
    let refund = b.refunds?.find((r) => r.txHash === o.txHash);
    const refundInFlight = refund ? undefined : b.refunds?.find((r) => r.status === "sending" && o.from === b.settlement?.wallet && o.to === b.org.collectionWallet.toLowerCase() && amount === w(r.amount) && near(r.sendingAt, o.at));
    if (refundInFlight) { recordRefund(b, refundInFlight.id, o.txHash, new Date(o.at)); refund = refundInFlight; }
    if (refund) {
      o.outcome = "matched";
      o.rule = `refund of duplicate payout ${refund.duplicateTx.slice(0, 10)}`;
      done.push(o);
      continue;
    }
    const risk = skipRisk.has(o.txHash) ? null : assess(b, { kind: "inbound", counterparty: o.from, amount, subject: o.txHash, at: o.at, screen: screenOf(o.from) });
    if (risk && risk.decision !== "allow") {
      post(b, `${risk.decision === "block" ? "Blocked" : "Held"} receipt ${o.txHash.slice(0, 10)}`, [{ account: "1000", amount }, { account: "2160", amount: -amount }], o.txHash, o.at.slice(0, 10));
      o.outcome = risk.decision === "block" ? "blocked" : "held";
      o.rule = risk.reasons.join("; ");
      done.push(o);
      continue;
    }
    const tag = tagOf(amount);
    const { live, note } = pickIntent(b, o, tag);
    const voided = live?.invoiceId ? b.sales.find((s) => s.id === live.invoiceId && s.status === "void") : undefined;
    const bankRule = live ? undefined : matchBankRule(b, o);
    if (voided) {
      // Never to AR or a payout: the invoice no longer exists. Suspense, for a person to refund or reallocate.
      post(b, `Receipt ${o.txHash.slice(0, 10)} for voided ${voided.number}`, [{ account: "1000", amount }, { account: "2150", amount: -amount }], o.txHash, o.at.slice(0, 10));
      b.exceptions.push({ id: nextId(b, "exc"), txHash: o.txHash, reason: `Paid to a voided invoice (${voided.number}). Refund the customer or allocate it to another invoice.`, suggestions: [], at: now.toISOString() });
      o.outcome = "exception";
      o.rule = `paid to voided ${voided.number}`;
    } else if (live) {
      const wasExpired = live.status === "expired";
      if (wasExpired) live.status = "open";
      const r = applyToIntent(b, live, amount, o);
      o.outcome = r.rule === "exact match" ? "matched" : "policy";
      o.rule = wasExpired ? `late payment: expired intent reopened; ${r.rule}` : r.rule;
      o.intentId = live.id;
      if (note) o.rule = `${note}; ${o.rule}`;
      queueSettlement(b, o, { intent: live }, now);
    } else if (bankRule) {
      codeByRule(b, o, bankRule, "1000", now);
    } else {
      post(b, `Unidentified receipt ${o.txHash.slice(0, 10)}`, [{ account: "1000", amount }, { account: "2150", amount: -amount }], o.txHash, o.at.slice(0, 10));
      const ranked = b.intents.filter((i) => i.status === "open" || i.status === "partly_paid")
        .sort((a, c) => Number(abs(w(a.due) - w(a.paid) - amount) - abs(w(c.due) - w(c.paid) - amount))).slice(0, 3).map((i) => i.id);
      b.exceptions.push({ id: nextId(b, "exc"), txHash: o.txHash, reason: "No payment reference matched this amount", suggestions: ranked, at: now.toISOString() });
      o.outcome = "exception";
      o.rule = "no reference matched";
    }
    done.push(o);
  }
  return done;
}
const abs = (x: bigint) => (x < 0n ? -x : x);

/** Resolve an exception by allocating the receipt to an intent (moves it out of suspense). */
export function resolveException(b: Books, excId: string, intentId: string | null, note = "Allocated by user") {
  const ex = b.exceptions.find((e) => e.id === excId);
  if (!ex || ex.resolvedAt) throw new Error("Exception not open");
  const o = b.observed.find((x) => x.txHash === ex.txHash)!;
  if (intentId && o.direction === "in") {
    const i = b.intents.find((x) => x.id === intentId)!;
    const amount = w(o.amount);
    const { inv, toAr, lines } = splitReceipt(b, i, amount);
    post(b, `Allocate ${o.txHash.slice(0, 10)} to ${inv?.number ?? i.label}`, [{ account: "2150", amount }, ...lines], o.txHash);
    i.paid = ws(w(i.paid) + amount);
    i.status = w(i.paid) > w(i.due) ? "overpaid" : w(i.paid) === w(i.due) ? "paid" : "partly_paid";
    if (inv) { inv.paid = ws(w(inv.paid) + toAr); refreshStatus(b, inv); }
    closeIfInvoicePaid(i, inv);
    o.outcome = "policy"; o.intentId = i.id; o.rule = `allocated by user to ${inv?.number ?? i.label}`;
    queueSettlement(b, o, { intent: i }, new Date());
  }
  ex.resolvedAt = new Date().toISOString();
  ex.resolution = intentId ? `Allocated to ${intentId}` : note;
}

/** Release a held receipt after review: moves it from 'held' into normal matching. */
export function releaseHeld(b: Books, txHash: string) {
  const o = b.observed.find((x) => x.txHash === txHash);
  if (!o || o.outcome !== "held") throw new Error("Not held");
  post(b, `Released ${txHash.slice(0, 10)} after review`, [{ account: "2160", amount: w(o.amount) }, { account: "1000", amount: -w(o.amount) }], txHash);
  o.outcome = undefined; o.rule = undefined;
  reconcile(b, new Date(), new Set([txHash]));
}

/* ---------- instant settlement (Yoco-style payout, net of a fee) ---------- */
/** Demo rate, not a price. */
export const DEMO_FEE_BP = 150;
const SETTLEMENT_ACCOUNTS: Account[] = [
  { code: "1020", name: "Merchant settlement wallet", type: "asset" },
  { code: "6300", name: "Processing fees", type: "expense" },
];

/** Switch settlement on: adds the two accounts and the demo rate. Idempotent; keeps an existing rate. */
export function enableSettlement(b: Books, merchantWallet: string, feeBp = DEMO_FEE_BP) {
  for (const a of SETTLEMENT_ACCOUNTS) if (!b.accounts.some((x) => x.code === a.code)) b.accounts.push({ ...a });
  b.settlement = {
    feeBp: b.settlement?.feeBp ?? feeBp, wallet: merchantWallet.toLowerCase(),
    ...(b.settlement?.gasQuote ? { gasQuote: b.settlement.gasQuote } : {}), batchIntervalSec: b.settlement?.batchIntervalSec ?? 900,
  };
  b.settlements ??= [];
  b.batches ??= [];
}

/** fee = feeBp of gross (floored to micro-USDC); net = gross − fee, kept to whole micro-USDC so the engine can send it. */
export function feeSplit(gross: bigint, feeBp: number): { fee: bigint; net: bigint } {
  const net = ((gross - pct(gross, feeBp)) / MICRO) * MICRO;
  return { fee: gross - net, net };
}

/** After a receipt is matched: post the fee and queue the payout. Once per receipt. */
function queueSettlement(b: Books, o: Observed, owner: { intent?: Intent; ruleId?: string }, now: Date) {
  const i = owner.intent;
  if (!b.settlement || !b.settlements) return;
  if (b.settlements.some((s) => s.receiptTx === o.txHash) || settledInRand(b, o.txHash)) return;
  if (b.fiat && settleInOf(b, i?.invoiceId) === "ZAR") return queueRandFromUsdc(b, o, i, now);
  const gross = w(o.amount);
  const { fee, net } = feeSplit(gross, b.settlement.feeBp);
  if (fee > 0n) post(b, `Processing fee on ${o.txHash.slice(0, 10)}`, [{ account: "6300", amount: fee }, { account: "1000", amount: -fee }], o.txHash, o.at.slice(0, 10));
  const st: Settlement = { id: nextId(b, "stl"), receiptTx: o.txHash, intentId: i?.id, invoiceId: i?.invoiceId, ...(owner.ruleId ? { ruleId: owner.ruleId } : {}), gross: ws(gross), fee: ws(fee), net: ws(net), status: "queued", queuedAt: now.toISOString() };
  b.settlements.push(st);
  if (!paysForItself(fee, payoutGasNow(b))) addToBatch(b, st, now); // rule 1, else rule 2
}

/**
 * USDC in, rand out (SIMULATION): the fee as usual, the net "converted" at the demo rate into rand clearing (1030), and a
 * rand payout for the next business day. No USDC leaves the wallet, so the close subtracts this receipt (usdcHeldForRand).
 */
function queueRandFromUsdc(b: Books, o: Observed, i: Intent | undefined, now: Date) {
  const gross = w(o.amount);
  const { fee, net } = feeSplit(gross, b.settlement!.feeBp);
  const netCents = usdcToZarCents(net, b.org.rate);
  const ref = o.txHash.slice(0, 10);
  post(b, `Processing fee on ${ref}`, [{ account: "6300", amount: fee }, { account: "1000", amount: -fee }], o.txHash, o.at.slice(0, 10));
  post(b, `${ref} off-ramped to rand at the demo rate ${b.org.rate} (SIMULATED)`, [{ account: "1030", amount: net }, { account: "1000", amount: -net }], o.txHash, o.at.slice(0, 10));
  scheduleRandSettlement(b, { source: "usdc", sourceId: o.txHash, invoiceId: i?.invoiceId, gross: ws(gross), fee: ws(fee), net: ws(net), netCents: netCents.toString() }, now);
}

/**
 * Rand in, USDC out: USDC drawn from the on-ramp float is now in the collection wallet as the merchant's, so it is
 * settled exactly like a USDC receipt (fee, then instant or batched). Keyed by the rand payment's id.
 */
export function queueFloatSettlement(b: Books, ref: string, amount: bigint, at: Date, invoiceId: string, intent?: Intent): Settlement | undefined {
  queueSettlement(b, { txHash: ref, block: 0, from: "", to: "", amount: ws(amount), at: at.toISOString(), direction: "in" }, { intent }, at);
  const st = b.settlements?.find((s) => s.receiptTx === ref);
  if (st) st.invoiceId ??= invoiceId;
  return st;
}
/** USDC in the collection wallet that is the on-ramp float (ArcRail's liquidity), not the merchant's receipts. */
export const floatBalance = (b: Books) => balance(b, "1060");

/** The per-transfer cap a batch may never exceed (1 USDC; the engine refuses more anyway). */
const BATCH_CAP = ONE;

/** A payout below the threshold joins the open batch; one that would push it over the cap seals it and opens another. */
function addToBatch(b: Books, st: Settlement, now: Date) {
  b.batches ??= [];
  let open = b.batches.find((x) => x.status === "open" && !x.sealed);
  if (open && w(open.net) + w(st.net) > BATCH_CAP) { open.sealed = true; open = undefined; }
  if (!open) { open = { id: nextId(b, "bat"), settlementIds: [], net: "0", status: "open", openedAt: now.toISOString() }; b.batches.push(open); }
  open.settlementIds.push(st.id);
  open.net = ws(w(open.net) + w(st.net));
  st.batchId = open.id;
}

/** Open batches to pay now: sealed, at or over the threshold, or open for the interval. */
export function dueBatches(b: Books, now = new Date()): PayoutBatch[] {
  const interval = (b.settlement?.batchIntervalSec ?? 900) * 1000;
  const gas = payoutGasNow(b);
  return (b.batches ?? []).filter((x) => x.status === "open" && w(x.net) > 0n && (x.sealed || paysForItself(batchFees(b, x), gas) || now.getTime() - Date.parse(x.openedAt) >= interval));
}

/** ArcRail's fees on a batch's payments: once they cover three times its gas, the batch pays for itself. */
export const batchFees = (b: Books, x: PayoutBatch) => (b.settlements ?? []).filter((s) => x.settlementIds.includes(s.id)).reduce((t, s) => t + w(s.fee), 0n);

/** Expected gas for one payout now: 21,000 at the live fee, or the local floor estimate before the first quote. */
export const payoutGasNow = (b: Books) => (b.settlement?.gasQuote ? expectedGas(b.settlement.gasQuote) : TRANSFER_GAS * localMaxFee(null)!);

/**
 * Rule 4: the merchant pays a flat fee (the gas at today's fee) to take one batched payout out of its batch and send it now.
 * The quoted price must still cover the gas, and the payout must stay above it. Posted Dr 6300 / Cr 1000 like any fee.
 */
export function instantPayout(b: Books, id: string, price: bigint, now = new Date()): Settlement {
  const s = mustSettlement(b, id);
  const batch = s.batchId ? (b.batches ?? []).find((x) => x.id === s.batchId) : undefined;
  if (s.status !== "queued" || !batch || batch.status !== "open") throw new Error(`${id} is not waiting in a batch`);
  const need = instantPrice(payoutGasNow(b));
  if (price < need) throw new Error(`The instant payout price is now ${fmtExact(need)} USDC (gas at today's fee). Nothing was charged.`);
  if (w(s.net) <= price) throw new Error(`This payout (${fmtExact(s.net)} USDC) is too small to carry the ${fmtExact(price)} USDC instant fee. It stays in its batch.`);
  post(b, `Instant payout fee on ${s.receiptTx.slice(0, 10)}`, [{ account: "6300", amount: price }, { account: "1000", amount: -price }], s.receiptTx, now.toISOString().slice(0, 10));
  batch.settlementIds = batch.settlementIds.filter((x) => x !== s.id);
  batch.net = ws(w(batch.net) - w(s.net));
  if (!batch.settlementIds.length) b.batches = (b.batches ?? []).filter((x) => x.id !== batch.id);
  delete s.batchId;
  s.fee = ws(w(s.fee) + price);
  s.net = ws(w(s.net) - price);
  s.instantFee = ws(price);
  return s;
}

export const nextBatchRequestId = (x: PayoutBatch) => (x.attempts ? "batch-" + x.id + "-r" + x.attempts : "batch-" + x.id);
function mustBatch(b: Books, id: string) { const x = b.batches?.find((y) => y.id === id); if (!x) throw new Error("No batch " + id); return x; }

/** Write-ahead: the caller saves the books after this and before calling the engine. Never twice. */
export function beginBatch(b: Books, id: string, requestId: string, at = new Date()) {
  const x = mustBatch(b, id);
  if (x.status !== "open") throw new Error(id + " is " + x.status + "; only an open batch can be sent");
  x.status = "sending"; x.sealed = true; x.requestId = requestId; x.sendingAt = at.toISOString(); x.reason = undefined;
  for (const sid of x.settlementIds) {
    const st = b.settlements?.find((y) => y.id === sid);
    if (st && st.status === "queued") { st.status = "sending"; st.requestId = requestId; st.sendingAt = x.sendingAt; st.reason = undefined; }
  }
}

/** The batch transfer settled: each payout's share posted Dr 1020 / Cr 1000, all with the one transaction. */
export function recordBatch(b: Books, id: string, txHash: string, at = new Date()) {
  const x = mustBatch(b, id);
  if (x.status === "settled") throw new Error(id + " is already settled");
  for (const sid of x.settlementIds) {
    const st = b.settlements?.find((y) => y.id === sid);
    if (st && st.status !== "settled") recordSettlement(b, st.id, txHash, at);
  }
  x.status = "settled"; x.txHash = txHash; x.settledAt = at.toISOString(); x.reason = undefined;
}

/** Not sent: back to open with the plain reason (its payouts back to queued). After dropped/reverted, a fresh attempt id. */
export function refuseBatch(b: Books, id: string, reason: string, failedAfterSign = false) {
  const x = mustBatch(b, id);
  if (x.status === "settled") return;
  x.status = "open"; x.reason = reason; x.requestId = undefined; x.sendingAt = undefined;
  if (failedAfterSign) x.attempts = (x.attempts ?? 0) + 1;
  for (const sid of x.settlementIds) {
    const st = b.settlements?.find((y) => y.id === sid);
    if (st && st.status === "sending") { st.status = "queued"; st.requestId = undefined; st.sendingAt = undefined; st.reason = reason; }
  }
}

/** A payout's share of its batch, for the statement. */
export function batchShare(b: Books, st: Settlement): { batchId: string; share: bigint; batchNet: bigint; payments: number; status: PayoutBatch["status"] } | null {
  const x = st.batchId ? b.batches?.find((y) => y.id === st.batchId) : undefined;
  return x ? { batchId: x.id, share: w(st.net), batchNet: w(x.net), payments: x.settlementIds.length, status: x.status } : null;
}

/**
 * Payouts missed because a receipt was matched before settlement was switched on: queue them now, through the same
 * path (same fee rule and accounts). Once per receipt; re-running does nothing. With `receiptTx`, only that receipt.
 */
export function backfillSettlements(b: Books, receiptTx?: string, now = new Date()): Settlement[] {
  if (!b.settlement || !b.settlements) return [];
  const eligible = (o: Observed) => o.direction === "in" && (!!o.intentId || isRuleCoded(o)) && (o.outcome === "matched" || o.outcome === "policy");
  const pick = receiptTx ? b.observed.filter((o) => o.txHash === receiptTx) : b.observed.filter(eligible);
  if (receiptTx && !pick.some(eligible)) throw new Error(`${receiptTx.slice(0, 10)}… is not a matched receipt`);
  const added: Settlement[] = [];
  for (const o of pick) {
    if (b.settlements.some((s) => s.receiptTx === o.txHash) || settledInRand(b, o.txHash)) continue;
    const i = o.intentId ? b.intents.find((x) => x.id === o.intentId) : undefined;
    if (!i && !isRuleCoded(o)) continue;
    const before = b.settlements.length;
    queueSettlement(b, o, i ? { intent: i } : { ruleId: o.ruleId ?? "rule" }, now);
    if (b.settlements.length > before) added.push(b.settlements.at(-1)!);
  }
  return added;
}

export function mustSettlement(b: Books, id: string) { const s = b.settlements?.find((x) => x.id === id); if (!s) throw new Error(`No settlement ${id}`); return s; }

/** The payout was signed and settled: Dr merchant settlement wallet / Cr collection wallet, net. */
export function recordSettlement(b: Books, id: string, txHash: string, at = new Date()) {
  const s = mustSettlement(b, id);
  if (s.status === "settled") throw new Error(`${id} is already settled`);
  post(b, `Settlement of ${s.receiptTx.slice(0, 10)} to merchant`, [{ account: "1020", amount: w(s.net) }, { account: "1000", amount: -w(s.net) }], txHash, at.toISOString().slice(0, 10));
  s.status = "settled"; s.txHash = txHash; s.settledAt = at.toISOString(); s.reason = undefined;
}

/** The engine request id for a payout's next send: stable, with an attempt suffix only after a dropped or reverted send. */
export const nextSettlementRequestId = (s: Settlement) => (s.attempts ? `settle-${s.receiptTx}-r${s.attempts}` : `settle-${s.receiptTx}`);

/** Write-ahead: mark the payout as sending under this request id. The caller saves the books before calling the engine. */
export function beginSettlement(b: Books, id: string, requestId: string, at = new Date()) {
  const s = mustSettlement(b, id);
  if (s.status !== "queued") throw new Error(`${id} is ${s.status}; only a queued payout can be sent`);
  s.status = "sending"; s.requestId = requestId; s.sendingAt = at.toISOString(); s.reason = undefined;
}

/**
 * The engine did not pay it: back to queued with the plain reason. `failedAfterSign` (dropped or reverted) means the
 * engine will not reuse that request id, so the next send takes an attempt suffix.
 */
export function markSettlementRefused(b: Books, id: string, reason: string, failedAfterSign = false) {
  const s = mustSettlement(b, id);
  if (s.status === "settled") return;
  s.status = "queued"; s.reason = reason; s.requestId = undefined; s.sendingAt = undefined;
  if (failedAfterSign) s.attempts = (s.attempts ?? 0) + 1;
}

/* ---------- duplicate payouts: mark, then refund from the merchant wallet ---------- */

/**
 * An outbound exception to the merchant wallet is a payout sent twice. Move it out of suspense (Dr 1020 merchant wallet,
 * Dr 6100 its gas / Cr 2150) and open a refund. The exception stays open until the refund lands.
 */
export function markDuplicatePayout(b: Books, excId: string): Refund {
  const ex = b.exceptions.find((e) => e.id === excId);
  if (!ex || ex.resolvedAt) throw new Error("Exception not open");
  if ((b.refunds ?? []).some((r) => r.excId === excId)) throw new Error("This transfer is already marked as a duplicate payout");
  const o = b.observed.find((x) => x.txHash === ex.txHash);
  if (!o || o.direction !== "out" || !b.settlement || o.to !== b.settlement.wallet) throw new Error("Only an outbound transfer to the merchant settlement wallet can be a duplicate payout");
  const amount = w(o.amount), gas = w(o.gas ?? "0");
  const st = (b.settlements ?? []).find((s) => s.status === "settled" && s.txHash !== o.txHash && w(s.net) === amount);
  // The duplicated amount sits with the merchant until refunded; its gas is ArcRail's cost, so it goes back to 1000.
  post(b, `Duplicate payout ${o.txHash.slice(0, 10)} (to be refunded)`, [{ account: "1020", amount }, ...(gas > 0n ? [{ account: "1000", amount: gas }] : []), { account: "2150", amount: -(amount + gas) }], o.txHash);
  o.rule = `duplicate payout${st ? ` of ${st.id}` : ""}; refund due`;
  b.refunds ??= [];
  const r: Refund = { id: nextId(b, "rfd"), duplicateTx: o.txHash, excId, settlementId: st?.id, amount: ws(amount), status: "due", gas: ws(gas) };
  b.refunds.push(r);
  return r;
}

export function mustRefund(b: Books, id: string) { const r = b.refunds?.find((x) => x.id === id); if (!r) throw new Error(`No refund ${id}`); return r; }
export const nextRefundRequestId = (r: Refund) => (r.attempts ? `refund-${r.duplicateTx}-r${r.attempts}` : `refund-${r.duplicateTx}`);
/** send: hand it to the engine. in_flight / done: never send (a second click or a re-run must not pay twice). */
export const refundStep = (r: Refund): "send" | "in_flight" | "done" => (r.status === "due" ? "send" : r.status === "sending" ? "in_flight" : "done");

/** Write-ahead: the caller saves the books after this and before calling the engine. */
export function beginRefund(b: Books, id: string, requestId: string, at = new Date()) {
  const r = mustRefund(b, id);
  if (r.status !== "due") throw new Error(`${id} is ${r.status}; only a due refund can be sent`);
  r.status = "sending"; r.requestId = requestId; r.sendingAt = at.toISOString(); r.reason = undefined;
}

/** The refund landed: Dr collection wallet / Cr merchant wallet, and the duplicate's exception is closed. */
export function recordRefund(b: Books, id: string, txHash: string, at = new Date()) {
  const r = mustRefund(b, id);
  if (r.status === "refunded") throw new Error(`${id} is already refunded`);
  post(b, `Refund of duplicate payout ${r.duplicateTx.slice(0, 10)}`, [{ account: "1000", amount: w(r.amount) }, { account: "1020", amount: -w(r.amount) }], txHash, at.toISOString().slice(0, 10));
  r.status = "refunded"; r.txHash = txHash; r.refundedAt = at.toISOString(); r.reason = undefined;
  const ex = b.exceptions.find((e) => e.id === r.excId);
  if (ex && !ex.resolvedAt) { ex.resolvedAt = at.toISOString(); ex.resolution = `duplicate payout refunded, tx ${txHash}`; }
  const o = b.observed.find((x) => x.txHash === r.duplicateTx);
  if (o) o.rule = `duplicate payout${r.settlementId ? ` of ${r.settlementId}` : ""}; refunded by ${txHash.slice(0, 10)}`;
}

export function markRefundRefused(b: Books, id: string, reason: string, failedAfterSign = false) {
  const r = mustRefund(b, id);
  if (r.status === "refunded") return;
  r.status = "due"; r.reason = reason; r.requestId = undefined; r.sendingAt = undefined;
  if (failedAfterSign) r.attempts = (r.attempts ?? 0) + 1;
}

const HOUR_MS = 60 * 60 * 1000;
const near = (a: string | undefined, b: string) => !!a && Math.abs(Date.parse(a) - Date.parse(b)) <= HOUR_MS;
/** An outbound from the collection wallet to the merchant wallet for exactly this payout's net, within the hour. */
function looksLikePayout(b: Books, s: Settlement, o: Observed, at: string | undefined) {
  return o.from === b.org.collectionWallet.toLowerCase() && o.to === b.settlement?.wallet && w(o.amount) === w(s.net) && near(at, o.at);
}

/** Fees ArcRail keeps: still on chain in the collection wallet, no longer the merchant's. */
/** Bill money paid from the operating wallet that testnet routing landed in the collection wallet. Not the merchant's collections. */
export const routedBills = (b: Books) => b.purchases.filter((p) => p.paidFrom === "1020").reduce((t, p) => t + w(p.paid), 0n);

export const retainedFees = (b: Books) => (b.settlements ?? []).reduce((t, s) => t + w(s.fee), 0n);

/** Gas ArcRail paid on payouts and duplicate payouts: its own cost, out of its retained fees. */
export const payoutGas = (b: Books) =>
  (b.settlements ?? []).reduce((t, s) => t + w(s.gas ?? "0"), 0n) + (b.refunds ?? []).reduce((t, r) => t + w(r.gas ?? "0"), 0n)
  + (b.batches ?? []).reduce((t, x) => t + w(x.gas ?? "0"), 0n);

/**
 * Payouts already on chain whose network fee the wallet sync has not recorded yet (it trails the tip by a few blocks).
 * Until it has, ArcRail's net fees are overstated by that fee, so a close would show a false mismatch.
 */
export const payoutsAwaitingGas = (b: Books) =>
  (b.settlements ?? []).filter((s) => s.status === "settled" && !s.batchId && s.gas === undefined).length
  + (b.batches ?? []).filter((x) => x.status === "settled" && x.gas === undefined).length;

/** ArcRail's net fees: fees kept less payout gas. The collection wallet holds the merchant's ledger 1000 plus this. */
export const arcrailNetFees = (b: Books) => retainedFees(b) - payoutGas(b);

/**
 * One-off: payout gas booked to the merchant before "ArcRail pays it" (Dr 6100 / Cr 1000 per payout, and the 6100 line
 * on marked duplicate payouts) is reversed in one journal and recorded as ArcRail's on each settlement or refund.
 * Idempotent. Returns the amount moved.
 */
export function correctPastPayoutGas(b: Books): bigint {
  if (b.payoutGasCorrected) return 0n;
  let total = 0n, count = 0;
  for (const e of b.entries) {
    if (e.account !== "6100" || !e.ref) continue;
    const settled = /^Outbound 0x[0-9a-fA-F]{8} settlement gas$/.test(e.memo) ? b.settlements?.find((s) => s.txHash === e.ref) : undefined;
    const dup = /^Duplicate payout 0x[0-9a-fA-F]{8} (to be refunded)$/.test(e.memo) ? b.refunds?.find((r) => r.duplicateTx === e.ref) : undefined;
    const owner = settled ?? dup;
    if (!owner) continue;
    owner.gas = ws(w(owner.gas ?? "0") + w(e.amount));
    total += w(e.amount); count++;
  }
  if (total !== 0n) post(b, `Correction: payout gas is ArcRail's cost, not the merchant's (reverses gas booked on ${count} payout${count === 1 ? "" : "s"})`, [{ account: "1000", amount: total }, { account: "6100", amount: -total }], "payout-gas-correction");
  b.payoutGasCorrected = true;
  return total;
}


/* ---------- daily close ---------- */
export function runClose(b: Books, onChain: bigint): Close {
  const ledger = balance(b, "1000");
  const c: Close = { id: nextId(b, "close"), at: new Date().toISOString(), onChain: ws(onChain), ledger: ws(ledger), difference: ws(onChain - ledger), ok: onChain === ledger };
  b.closes.push(c);
  return c;
}

export function mustSales(b: Books, id: string) { const d = b.sales.find((s) => s.id === id); if (!d) throw new Error(`No sales document ${id}`); return d; }
export function mustPurchase(b: Books, id: string) { const d = b.purchases.find((s) => s.id === id); if (!d) throw new Error(`No purchase document ${id}`); return d; }

/* ---------- bank rules (auto-match receipts that carry no payment reference) ---------- */
export interface BankRule { id: string; name: string; from?: string; min?: Wei; max?: Wei; account: string; contactId?: string }
const RULE_BLOCKED = new Set(["1000", "1010", "1020", "1100", "1300", "2000", "2100", "2150", "2160"]); // wallets, control and tax accounts

export function addBankRule(b: Books, r: Omit<BankRule, "id">): BankRule {
  if (!r.from && r.min === undefined && r.max === undefined) throw new Error("A bank rule needs a wallet or an amount range");
  if (!b.accounts.some((a) => a.code === r.account)) throw new Error(`Unknown account ${r.account}`);
  if (RULE_BLOCKED.has(r.account)) throw new Error(`A bank rule cannot code to ${r.account}: it is a wallet, control or tax account`);
  if (r.min !== undefined && r.max !== undefined && w(r.min) > w(r.max)) throw new Error("The minimum is above the maximum");
  const rule: BankRule = { id: nextId(b, "rule"), name: r.name.trim() || "Bank rule", from: r.from?.trim().toLowerCase() || undefined, min: r.min, max: r.max, account: r.account, contactId: r.contactId || undefined };
  (b.rules ??= []).push(rule);
  return rule;
}

/** First rule whose wallet and amount range both match an inbound receipt. */
export function matchBankRule(b: Books, o: Observed): BankRule | undefined {
  if (o.direction !== "in") return undefined;
  const amount = w(o.amount), from = o.from.toLowerCase();
  return (b.rules ?? []).find((r) => (!r.from || r.from === from) && (r.min === undefined || amount >= w(r.min)) && (r.max === undefined || amount <= w(r.max)));
}

/** A receipt with no payment request that a bank rule coded. */
export const isRuleCoded = (o: Observed) => o.direction === "in" && !o.intentId && o.outcome === "policy" && (!!o.ruleId || (o.rule ?? "").startsWith("bank rule:"));

function codeByRule(b: Books, o: Observed, r: BankRule, source: "1000" | "2150", now = new Date()) {
  const who = r.contactId ? b.contacts.find((c) => c.id === r.contactId)?.name : undefined;
  post(b, `Bank rule "${r.name}": ${o.txHash.slice(0, 10)}${who ? ` from ${who}` : ""}`, [{ account: source, amount: w(o.amount) }, { account: r.account, amount: -w(o.amount) }], o.txHash, o.at.slice(0, 10));
  o.outcome = "policy";
  o.rule = `bank rule: ${r.name} (coded to ${r.account}${who ? `, ${who}` : ""})`;
  o.ruleId = r.id;
  // The merchant's money like any other receipt: paid out net of the fee (user: "Yes, pay them out").
  queueSettlement(b, o, { ruleId: r.id }, now);
}

/** Apply the rules to receipts already sitting in suspense. Returns how many were cleared. */
export function applyBankRules(b: Books): number {
  let done = 0;
  for (const ex of b.exceptions) {
    if (ex.resolvedAt) continue;
    const o = b.observed.find((x) => x.txHash === ex.txHash);
    if (!o || o.direction !== "in" || o.outcome !== "exception" || o.intentId) continue;
    const r = matchBankRule(b, o);
    if (!r) continue;
    codeByRule(b, o, r, "2150");
    ex.resolvedAt = new Date().toISOString();
    ex.resolution = `Bank rule ${r.name}`;
    done++;
  }
  return done;
}

/** How much the collection wallet's ledger needs so it stays at zero or above after the payouts already queued. */
export function shortfallAfterQueued(collection: bigint, queuedNet: bigint): bigint {
  const after = collection - queuedNet;
  return after < 0n ? -after : 0n;
}
