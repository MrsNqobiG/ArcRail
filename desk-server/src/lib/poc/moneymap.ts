/**
 * Where the money is: a treasury view for the merchant, built only from the books.
 *
 * moneyMap: every unit in each wallet, as at the end of any day, split into named parts with a plain reason
 * (waiting to be paid out, held for review, unidentified, owed back to customers, yours and free, ArcRail's fees).
 * The parts add up exactly to what the collection wallet should hold on chain; pass the chain balance and it says
 * whether they tie, and by how much they differ.
 *
 * followMoney: for one invoice, bill or transaction, where every part of its money went and where it is now.
 *
 * Pure: no clock, no network. Ledger lines carry a date, so "as at" means the end of that day.
 */
import { outstanding, type Books, type Observed, type PurchaseDoc, type SalesDoc, type Settlement } from "./books.ts";
import { fmtExact, w } from "./money.ts";
import { owedSummary } from "./insights.ts";

export type PartKey = "payouts_waiting" | "held" | "suspense" | "credits" | "yours_free" | "arcrail_fees" | "routed_bills";
/** `txs`: the Arc transactions that put this money here, so anyone can check it on the explorer. */
export interface Part { key: PartKey; label: string; amount: bigint; owner: "you" | "your customers" | "ArcRail" | "to be decided"; why: string; txs: string[] }
export interface Waiting { what: string; amount: bigint; status: "queued" | "sending"; since: string; note?: string; receiptTx: string }

const onOrBefore = (iso: string | undefined, day: string) => !!iso && iso.slice(0, 10) <= day;
const bal = (b: Books, code: string, day: string) => b.entries.filter((e) => e.account === code && e.date <= day).reduce((s, e) => s + w(e.amount), 0n);
const docName = (b: Books, s: Settlement) => (s.invoiceId ? b.sales.find((d) => d.id === s.invoiceId)?.number : undefined) ?? (s.ruleId ? "a receipt coded by a bank rule" : s.receiptTx.slice(0, 10) + "…");

/** What a payout was doing at the end of `day`: not yet queued, waiting (queued or sending), or settled. */
export function payoutStateAt(s: Settlement, day: string): "none" | "queued" | "sending" | "settled" {
  if (!onOrBefore(s.queuedAt, day)) return "none";
  if (s.status === "settled" && onOrBefore(s.settledAt, day)) return "settled";
  return s.status === "sending" && onOrBefore(s.sendingAt, day) ? "sending" : "queued";
}

export function moneyMap(b: Books, day: string, onChain: { collection?: bigint; operating?: bigint } = {}) {
  const stls = b.settlements ?? [];
  const waiting: Waiting[] = stls.flatMap((s) => {
    const st = payoutStateAt(s, day);
    return st === "queued" || st === "sending" ? [{ what: `Payout for ${docName(b, s)}`, amount: w(s.net), status: st, since: (st === "sending" ? s.sendingAt : s.queuedAt)!, receiptTx: s.receiptTx, ...(s.reason ? { note: s.reason } : {}) }] : [];
  });
  const merchantLedger = bal(b, "1000", day);
  const payoutsWaiting = waiting.reduce((t, x) => t + x.amount, 0n);
  const held = -bal(b, "2160", day), suspense = -bal(b, "2150", day), credits = -bal(b, "2200", day);
  // ArcRail's fees stay in the collection wallet; payout gas (its own cost) comes out of them.
  const fees = stls.filter((s) => onOrBefore(s.queuedAt, day)).reduce((t, s) => t + w(s.fee), 0n)
    - stls.filter((s) => onOrBefore(s.settledAt, day)).reduce((t, s) => t + w(s.gas ?? "0"), 0n)
    - (b.refunds ?? []).filter((r) => onOrBefore(r.refundedAt ?? r.sendingAt, day)).reduce((t, r) => t + w(r.gas ?? "0"), 0n);
  // Testnet routing: bills paid from the operating wallet land in the collection wallet. Not the merchant's collections.
  const routed = b.entries.filter((e) => e.account === "1020" && e.date <= day && e.memo.endsWith(" paid") && b.purchases.some((p) => p.id === e.ref && p.paidFrom === "1020")).reduce((t, e) => t - w(e.amount), 0n);
  // The Arc transactions behind each part, as at the day.
  const seen = (o: Observed) => o.at.slice(0, 10) <= day;
  const txIn = (pred: (o: Observed) => boolean) => b.observed.filter((o) => seen(o) && pred(o)).map((o) => o.txHash);
  const openExc = new Set(b.exceptions.filter((e) => !e.resolvedAt || e.resolvedAt.slice(0, 10) > day).map((e) => e.txHash));
  const txs: Record<PartKey, string[]> = {
    payouts_waiting: waiting.map((x) => x.receiptTx),
    held: txIn((o) => (o.outcome === "held" || o.outcome === "blocked") && w(o.amount) > 0n),
    suspense: txIn((o) => openExc.has(o.txHash)),
    credits: [...new Set(b.entries.filter((e) => e.account === "2200" && e.date <= day && e.ref?.startsWith("0x")).map((e) => e.ref!))],
    yours_free: (b.transfers ?? []).filter((t) => t.status === "done" && onOrBefore(t.doneAt, day)).map((t) => t.txHash!),
    arcrail_fees: stls.filter((s) => onOrBefore(s.queuedAt, day) && w(s.fee) > 0n).map((s) => s.receiptTx),
    routed_bills: b.purchases.filter((p) => p.paidFrom === "1020" && p.txHash && b.entries.some((e) => e.ref === p.id && e.account === "1020" && e.date <= day)).map((p) => p.txHash!),
  };
  const parts: Part[] = ([
    { key: "payouts_waiting", label: "Waiting to be paid out to you", amount: payoutsWaiting, owner: "you", why: "Customer payments already matched; the payout to your operating wallet has not gone yet" },
    { key: "held", label: "Held for risk review", amount: held, owner: "to be decided", why: "Received, but a risk rule stopped it until someone reviews it" },
    { key: "suspense", label: "Unidentified or under investigation", amount: suspense, owner: "to be decided", why: "Received with no payment reference, or a duplicate payout being refunded" },
    { key: "credits", label: "Owed back to customers", amount: credits, owner: "your customers", why: "Overpayments and duplicates held as customer credit" },
    { key: "yours_free", label: "Yours, kept in the collection wallet", amount: merchantLedger - payoutsWaiting - held - suspense - credits, owner: "you", why: "Your money with nothing pending on it, e.g. moved back to cover payouts" },
    { key: "arcrail_fees", label: "ArcRail's fees", amount: fees, owner: "ArcRail", why: "Processing fees kept from settled receipts, less the payout gas ArcRail paid" },
    { key: "routed_bills", label: "Bill payments routed here (testnet)", amount: routed, owner: "you", why: "On testnet, bills paid from your operating wallet arrive in this wallet instead of the supplier's" },
  ] as Omit<Part, "txs">[]).map((p) => ({ ...p, txs: txs[p.key] }));
  const expectedOnChain = parts.reduce((t, p) => t + p.amount, 0n);
  const tie = (ledger: bigint, chain?: bigint) => (chain === undefined ? { onChain: undefined, difference: undefined, ties: undefined } : { onChain: chain, difference: chain - ledger, ties: chain === ledger });
  const ar = owedSummary(b, "receivables", day), ap = owedSummary(b, "payables", day);
  const operating = bal(b, "1020", day), demo = bal(b, "1010", day);
  const inFlight = [
    ...(b.transfers ?? []).filter((t) => t.status === "sending" && onOrBefore(t.sendingAt, day)).map((t) => ({ what: `Transfer to the collection wallet: ${t.memo}`, amount: w(t.amount), since: t.sendingAt })),
    ...(b.refunds ?? []).filter((r) => r.status !== "refunded" && onOrBefore(r.sendingAt, day)).map((r) => ({ what: `Refund of duplicate payout ${r.duplicateTx.slice(0, 10)}…`, amount: w(r.amount), since: r.sendingAt! })),
  ];
  return {
    day,
    /** Where to look on Arc: the collection wallet customers pay into, and the operating wallet payouts land in. */
    wallets: { collection: b.org.collectionWallet, operating: b.settlement?.wallet },
    collection: { merchantLedger, parts, expectedOnChain, ...tie(expectedOnChain, onChain.collection) },
    operating: { ledger: operating, ...tie(operating, onChain.operating) },
    demo: { ledger: demo },
    waiting, inFlight,
    owedToYou: { total: ar.total, overdue: ar.overdue },
    youOwe: { total: ap.total, overdue: ap.overdue },
    /** The merchant's own USDC on Arc, as the ledger has it: its share of the collection wallet plus the operating wallet. Demo history (1010) is not on chain. */
    yoursOnChain: merchantLedger + operating,
  };
}
export type MoneyMap = ReturnType<typeof moneyMap>;

/* ---------- follow one set of money ---------- */
export interface Trail { label: string; amount: bigint; at?: string; tx?: string }
export interface ReceiptTrail { tx: string; at: string; amount: bigint; towardDoc: bigint; extra: bigint; fee: bigint; status: string; payout?: { status: Settlement["status"]; net: bigint; tx?: string; at?: string; reason?: string } }
export interface Followed { kind: "invoice" | "bill" | "receipt" | "payout" | "transfer"; title: string; amount: bigint; parts: Trail[]; receipts: ReceiptTrail[]; summary: string }

const WALLET: Record<string, string> = { "1000": "the collection wallet", "1010": "the operating wallet (demo history)", "1020": "the operating wallet" };

function receiptTrail(b: Books, o: Observed, docId?: string): ReceiptTrail {
  const s = (b.settlements ?? []).find((x) => x.receiptTx === o.txHash);
  const toDoc = b.entries.filter((e) => e.ref === o.txHash && e.account === "1100").reduce((t, e) => t - w(e.amount), 0n);
  const status = o.outcome === "held" ? "Held for risk review" : o.outcome === "blocked" ? "Blocked by risk rules" : o.outcome === "exception" ? "No payment reference: in suspense until it is matched" : !o.outcome ? "Not processed yet" : s ? (s.status === "settled" ? "Paid out to your operating wallet" : "Matched; waiting to be paid out") : "Matched; kept in the collection wallet";
  void docId;
  return {
    tx: o.txHash, at: o.at, amount: w(o.amount), towardDoc: toDoc, extra: w(o.amount) - toDoc, fee: s ? w(s.fee) : 0n, status,
    ...(s ? { payout: { status: s.status, net: w(s.net), ...(s.txHash ? { tx: s.txHash } : {}), ...(s.settledAt ? { at: s.settledAt } : {}), ...(s.reason ? { reason: s.reason } : {}) } } : {}),
  };
}

function followInvoice(b: Books, d: SalesDoc): Followed {
  const who = b.contacts.find((c) => c.id === d.contactId)?.name ?? d.contactId;
  const receipts = b.observed.filter((o) => o.direction === "in" && o.intentId && b.intents.find((i) => i.id === o.intentId)?.invoiceId === d.id).map((o) => receiptTrail(b, o, d.id));
  const parts: Trail[] = [];
  const paid = receipts.reduce((t, r) => t + r.towardDoc, 0n);
  if (paid) parts.push({ label: "Paid", amount: paid });
  for (const cn of b.sales.filter((x) => x.kind === "credit_note" && x.appliesTo === d.id && x.status === "paid")) parts.push({ label: `Credited by ${cn.number}`, amount: w(cn.total), at: cn.issueDate });
  if (d.writtenOff && w(d.writtenOff)) parts.push({ label: "Written off (rounding)", amount: w(d.writtenOff) });
  const other = w(d.paid) - paid; // e.g. payments recorded before receipts were tracked
  if (other) parts.push({ label: "Paid (recorded without a receipt)", amount: other });
  const owed = d.status === "void" ? 0n : outstanding(d);
  if (d.status === "void") parts.push({ label: "Voided", amount: w(d.total) - paid });
  parts.push({ label: "Still owed", amount: owed });
  const waiting = receipts.filter((r) => r.payout && r.payout.status !== "settled");
  const settled = receipts.filter((r) => r.payout?.status === "settled");
  const bits = [
    paid ? `${fmtExact(paid)} USDC paid` : "nothing paid yet",
    settled.length ? `${fmtExact(settled.reduce((t, r) => t + r.payout!.net, 0n))} USDC paid out to your operating wallet after ${fmtExact(settled.reduce((t, r) => t + r.fee, 0n))} USDC fees` : "",
    waiting.length ? `${fmtExact(waiting.reduce((t, r) => t + r.payout!.net, 0n))} USDC waiting to be paid out` : "",
    owed ? `${fmtExact(owed)} USDC still owed by ${who}` : "",
  ].filter(Boolean);
  return { kind: "invoice", title: `${d.number} to ${who}`, amount: w(d.total), parts, receipts, summary: `${d.number}: ${bits.join("; ")}.` };
}

function followBill(b: Books, d: PurchaseDoc): Followed {
  const who = b.contacts.find((c) => c.id === d.contactId)?.name ?? d.contactId;
  const paid = w(d.paid);
  const pay = b.entries.find((e) => e.ref === d.id && e.account === "2000" && w(e.amount) > 0n);
  const parts: Trail[] = [];
  if (paid) parts.push({ label: `Paid from ${WALLET[d.paidFrom ?? "1010"]}`, amount: paid, at: pay?.date, tx: d.txHash });
  parts.push({ label: "Still owed", amount: d.status === "void" ? 0n : outstanding(d) });
  const confirmed = d.txHash && b.observed.some((o) => o.txHash === d.txHash);
  return { kind: "bill", title: `${d.number} from ${who}`, amount: w(d.total), parts, receipts: [], summary: `${d.number}: ${paid ? `${fmtExact(paid)} USDC paid from ${WALLET[d.paidFrom ?? "1010"]}${d.txHash ? (confirmed ? ", confirmed on chain" : ", waiting for chain confirmation") : ""}` : "not paid yet"}; ${fmtExact(outstanding(d))} USDC still owed to ${who}.` };
}

/** Follow an invoice or bill (by id or number) or a transaction hash. Null when nothing in the books matches. */
export function followMoney(b: Books, query: string): Followed | null {
  const q = query.trim();
  const sale = b.sales.find((d) => d.id === q || d.number.toLowerCase() === q.toLowerCase());
  if (sale) return followInvoice(b, sale);
  const bill = b.purchases.find((d) => d.id === q || d.number.toLowerCase() === q.toLowerCase());
  if (bill) return followBill(b, bill);
  const h = q.toLowerCase();
  const s = (b.settlements ?? []).find((x) => x.txHash?.toLowerCase() === h);
  if (s) {
    const name = docName(b, s);
    return { kind: "payout", title: `Payout for ${name}`, amount: w(s.net), parts: [{ label: "Paid out to your operating wallet", amount: w(s.net), at: s.settledAt, tx: s.txHash }], receipts: [], summary: `Payout of ${fmtExact(s.net)} USDC to your operating wallet for ${name}: the receipt of ${fmtExact(s.gross)} USDC less ArcRail's fee of ${fmtExact(s.fee)} USDC.` };
  }
  const paidBill = b.purchases.find((d) => d.txHash?.toLowerCase() === h);
  if (paidBill) return followBill(b, paidBill);
  const t = (b.transfers ?? []).find((x) => x.txHash?.toLowerCase() === h);
  if (t) return { kind: "transfer", title: "Transfer to the collection wallet", amount: w(t.amount), parts: [{ label: "Moved from your operating wallet to the collection wallet", amount: w(t.amount), at: t.doneAt, tx: t.txHash }], receipts: [], summary: `Your own money moved from the operating wallet to the collection wallet: ${t.memo}.` };
  const o = b.observed.find((x) => x.txHash.toLowerCase() === h);
  if (!o) return null;
  const r = receiptTrail(b, o);
  const inv = o.intentId ? b.sales.find((d) => d.id === b.intents.find((i) => i.id === o.intentId)?.invoiceId) : undefined;
  const parts: Trail[] = [];
  if (r.payout) parts.push({ label: "ArcRail's fee", amount: r.fee }, { label: r.payout.status === "settled" ? "Paid out to your operating wallet" : "Waiting to be paid out", amount: r.payout.net, at: r.payout.at, tx: r.payout.tx });
  else parts.push({ label: r.status, amount: r.amount });
  const dir = o.direction === "out" ? `Outbound ${fmtExact(o.amount)} USDC from the collection wallet${o.rule ? `: ${o.rule}` : ""}` : `${fmtExact(o.amount)} USDC received${inv ? ` for ${inv.number}` : ""}. ${r.status}${r.payout?.reason ? ` (${r.payout.reason})` : ""}`;
  return { kind: "receipt", title: inv ? `Receipt for ${inv.number}` : o.direction === "out" ? "Outbound transfer" : "Receipt", amount: r.amount, parts, receipts: [r], summary: `${dir}.` };
}
