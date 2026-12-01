/**
 * What the public pay page may see of the books: one payment request, nothing else.
 * Pure. No contact names, no other invoices, no ledger.
 */
import { outstanding, type Books, type Ccy, type Intent, type Outcome } from "./books.ts";
import { usdcToZarCents } from "./fiat/fx.ts";
import type { FiatMethod } from "./fiat/provider.ts";

export interface IntentView {
  id: string;
  merchant: string;
  label: string;
  invoiceNumber: string | null;
  invoiceStatus: string | null;
  /** Line descriptions of the invoice, e.g. "Flat white". */
  items: string[];
  amount: string;
  due: string;
  paid: string;
  tag: number;
  wallet: string;
  status: Intent["status"];
  expiresAt: string;
  last: { txHash: string; outcome: Outcome | null; rule: string | null; at: string } | null;
  /** The merchant's processing fee in basis points, shown before payment (it comes out of the merchant's payout). */
  feeBp: number;
  /** The payout to the merchant for the last receipt, net of the fee. */
  settlement: { gross: string; fee: string; net: string; feeBp: number; status: "queued" | "sending" | "settled"; txHash: string | null; reason: string | null } | null;
  /** Paying this invoice in rand: SIMULATION, no real rand moves. Null when rand is off or there is no invoice. */
  rand: {
    simulated: true; currency: Ccy; totalCents: string; owedCents: string; rate: string; rateSource: string; settleIn: Ccy; feeBp: number;
    waiting: { reference: string; amountCents: string }[];
    last: { method: FiatMethod; amountCents: string; status: "pending" | "paid"; settleIn: Ccy; valueDate: string | null; usdcPayout: "queued" | "sending" | "settled" | null; held: string | null } | null;
  } | null;
}

export function intentView(b: Books, id: string): IntentView | null {
  const i = b.intents.find((x) => x.id === id);
  if (!i) return null;
  const inv = i.invoiceId ? b.sales.find((s) => s.id === i.invoiceId) : undefined;
  const seen = b.observed.filter((o) => o.intentId === i.id).sort((a, c) => c.at.localeCompare(a.at))[0];
  const st = seen ? b.settlements?.find((s) => s.receiptTx === seen.txHash) : undefined;
  return {
    id: i.id,
    merchant: b.org.name,
    label: i.label,
    invoiceNumber: inv?.number ?? null,
    invoiceStatus: inv?.status ?? null,
    items: inv ? inv.lines.map((l) => l.description) : [],
    amount: i.amount,
    due: i.due,
    paid: i.paid,
    tag: i.tag,
    wallet: b.org.collectionWallet,
    status: i.status,
    expiresAt: i.expiresAt,
    feeBp: b.settlement?.feeBp ?? 0,
    last: seen ? { txHash: seen.txHash, outcome: seen.outcome ?? null, rule: seen.rule ?? null, at: seen.at } : null,
    rand: randView(b, inv),
    settlement: st ? { gross: st.gross, fee: st.fee, net: st.net, feeBp: b.settlement?.feeBp ?? 0, status: st.status, txHash: st.txHash ?? null, reason: st.reason ?? null } : null,
  };
}

function randView(b: Books, inv: Books["sales"][number] | undefined): IntentView["rand"] {
  if (!b.fiat || !inv || inv.kind !== "invoice") return null;
  const rate = inv.zarRate ?? b.org.rate;
  const pays = b.fiat.payments.filter((x) => x.invoiceId === inv.id);
  const waiting = pays.filter((x) => x.status === "pending").map((x) => ({ reference: x.reference, amountCents: x.amountCents }));
  const owed = usdcToZarCents(outstanding(inv), rate) - waiting.reduce((t, x) => t + BigInt(x.amountCents), 0n);
  const last = pays.at(-1);
  const rs = last?.randSettlementId ? b.fiat.randSettlements.find((x) => x.id === last.randSettlementId) : undefined;
  return {
    simulated: true, currency: inv.currency ?? "USDC", totalCents: inv.zarTotalCents ?? usdcToZarCents(BigInt(inv.total), rate).toString(),
    owedCents: (owed > 0n ? owed : 0n).toString(), rate, rateSource: b.org.rateSource, settleIn: inv.settleIn ?? b.fiat.settleIn,
    feeBp: b.settlement?.feeBp ?? 0, waiting,
    last: last ? { method: last.method, amountCents: last.amountCents, status: last.status, settleIn: last.settleIn, valueDate: rs?.valueDate ?? null, usdcPayout: (last.settlementId ? b.settlements?.find((x) => x.id === last.settlementId)?.status : undefined) ?? null, held: last.heldReason ?? null } : null,
  };
}
