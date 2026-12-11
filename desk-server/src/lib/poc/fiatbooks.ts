/**
 * Rand in the books (SIMULATION: no real rand moves; every record and memo says so). Customers pay invoices by instant
 * EFT, card or bank transfer through the FiatProvider; the merchant is settled in rand T+1 or, simulated, in USDC.
 * The ledger stays in USDC wei at the labelled demo rate. Nothing here touches b.observed, b.settlements or b.batches,
 * so a rand payment can never start a USDC send.
 */
import {
  DEMO_FEE_BP, fiatProvider, floatBalance, queueFloatSettlement, scheduleRandSettlement, type RandEft, mustSales, nextId, outstanding, post, refreshStatus, settleInOf,
  type Account, type Books, type Ccy, type RandPayment, type SalesDoc,
} from "./books.ts";
import { fmtZar, usdcToZarCents, zarCentsToUsdc } from "./fiat/fx.ts";
import { sastDate } from "./fiat/calendar.ts";
import type { FiatMethod } from "./fiat/provider.ts";
import { fmtExact, ws, w } from "./money.ts";

const FIAT_ACCOUNTS: Account[] = [
  { code: "1030", name: "Rand clearing (SIMULATED)", type: "asset" },
  { code: "1040", name: "Merchant bank account (SIMULATED)", type: "asset" },
  { code: "1060", name: "On-ramp float (USDC in the collection wallet)", type: "asset" },
];
export const SIM_BANK = "Merchant bank account (SIMULATED)";

/** Switch rand rails on (idempotent): accounts, the simulator's state, and the merchant's settlement currency. */
export function enableFiat(b: Books, settleIn: Ccy = b.fiat?.settleIn ?? "USDC") {
  for (const a of FIAT_ACCOUNTS) if (!b.accounts.some((x) => x.code === a.code)) b.accounts.push({ ...a });
  b.fiat ??= { settleIn, bankAccount: SIM_BANK, provider: { collections: [], payouts: [] }, payments: [], randSettlements: [], efts: [], unmatched: [] };
  b.fiat.efts ??= [];
  b.fiat.settleIn = settleIn;
}

const mustFiat = (b: Books) => { if (!b.fiat) throw new Error("Rand payments are not switched on"); return b.fiat; };

/** Invoice in rand: freeze today's demo rate and the rand total. Only before anything is paid. */
export function makeZarInvoice(b: Books, invoiceId: string): SalesDoc {
  const d = mustSales(b, invoiceId);
  if (d.kind !== "invoice") throw new Error("Only invoices can be in rand");
  if (w(d.paid) > 0n) throw new Error(`${d.number} already has payments; its currency cannot change`);
  d.currency = "ZAR";
  d.zarRate = b.org.rate;
  d.zarTotalCents = usdcToZarCents(w(d.total), d.zarRate).toString();
  return d;
}

/** Merchant default (invoiceId omitted) or one invoice's settlement currency. */
export function setSettleIn(b: Books, invoiceId: string | null, ccy: Ccy) {
  if (ccy !== "USDC" && ccy !== "ZAR") throw new Error("Settle in USDC or ZAR");
  if (!invoiceId) { mustFiat(b).settleIn = ccy; return; }
  mustSales(b, invoiceId).settleIn = ccy;
}

const rateOf = (b: Books, d: SalesDoc) => d.zarRate ?? b.org.rate;
/** What is still owed, in rand cents, at the invoice's frozen rate (USDC invoices: today's demo rate). */
export const randOutstanding = (b: Books, d: SalesDoc) => usdcToZarCents(outstanding(d), rateOf(b, d));
/** Owed in rand, less bank transfers still waiting for their deposit (they will pay it). */
export function randOwed(b: Books, d: SalesDoc): bigint {
  const pending = (b.fiat?.payments ?? []).filter((p) => p.invoiceId === d.id && p.status === "pending").reduce((t, p) => t + BigInt(p.amountCents), 0n);
  return randOutstanding(b, d) - pending;
}
const refOf = (d: SalesDoc, k: number) => `ARC-${d.number.replace(/\W/g, "")}-${k}`;

/**
 * A customer pays (part of) an invoice in rand. One request id is one payment, ever. Card and instant EFT are paid at
 * once; a bank transfer waits for its deposit (randDeposit). Never more than what is still owed.
 */
export function payInRand(b: Books, req: { invoiceId: string; method: FiatMethod; amountCents: bigint; requestId: string }, now = new Date()): RandPayment {
  const fiat = mustFiat(b);
  const rid = req.requestId.trim();
  if (!/^[\w-]{1,80}$/.test(rid)) throw new Error("A request id (up to 80 letters, digits, - or _) is required");
  const seen = fiat.payments.find((p) => p.requestId === rid);
  if (seen) return seen;
  if (!["instant_eft", "card", "bank_transfer"].includes(req.method)) throw new Error("Pay by instant EFT, card or bank transfer");
  const d = mustSales(b, req.invoiceId);
  if (d.kind !== "invoice" || !["awaiting_payment", "partly_paid", "overdue"].includes(d.status)) throw new Error(`${d.number} is not open for payment`);
  const owed = randOwed(b, d);
  const pendingCents = randOutstanding(b, d) - owed;
  if (req.amountCents <= 0n) throw new Error("The amount must be more than R0.00");
  if (req.amountCents > owed) throw new Error(`That is more than the ${fmtZar(owed)} still owed on ${d.number}${pendingCents ? " (bank transfers awaiting deposit count as owed)" : ""}`);
  if (settleInOf(b, d.id) === "USDC") {
    const need = zarCentsToUsdc(req.amountCents, rateOf(b, d));
    if (floatBalance(b) < need) throw new Error(`The on-ramp float holds ${fmtExact(floatBalance(b))} USDC; this payment needs ${fmtExact(need)} USDC. Ask the merchant to top it up (Reconcile → Top up float), then pay again. Nothing was charged.`);
  }
  const k = fiat.payments.filter((p) => p.invoiceId === d.id).length + 1;
  const c = fiatProvider(b).collect({ method: req.method, amountCents: req.amountCents, reference: refOf(d, k) }, now);
  const pay: RandPayment = {
    id: nextId(b, "rnd"), requestId: rid, collectionId: c.id, invoiceId: d.id, intentId: d.intentId, method: req.method, reference: c.reference,
    amountCents: req.amountCents.toString(), gross: "0", fee: "0", net: "0", status: "pending", settleIn: settleInOf(b, d.id), createdAt: now.toISOString(),
  };
  fiat.payments.push(pay);
  if (c.status === "paid") bookRandPayment(b, pay, now);
  return pay;
}

/**
 * Post a paid rand payment: Dr rand clearing / Cr AR (and customer credit for anything beyond what is owed), the fee,
 * then settle in rand (T+1) or simulated USDC. Checked when the money arrives, not when the transfer was started: a
 * bank deposit can land after the invoice was paid another way, credited or voided. Returns why it was held, if it was.
 */
function bookRandPayment(b: Books, pay: RandPayment, now: Date): string | undefined {
  const fiat = b.fiat!;
  const d = mustSales(b, pay.invoiceId);
  const cents = BigInt(pay.amountCents);
  const rate = rateOf(b, d);
  const feeBp = b.settlement?.feeBp ?? DEMO_FEE_BP;
  const date = now.toISOString().slice(0, 10);
  const received = zarCentsToUsdc(cents, rate);
  pay.status = "paid";
  pay.paidAt = now.toISOString();
  if (d.status === "void") {
    // Never to AR or a payout: the invoice no longer exists. Suspense, for a person to return or reallocate.
    pay.gross = ws(received);
    pay.heldReason = `${d.number} was voided before the money arrived: held in suspense (2150) to return or reallocate`;
    post(b, `Rand deposit ${pay.reference} for voided ${d.number} (SIMULATED)`, [{ account: "1030", amount: received }, { account: "2150", amount: -received }], pay.id, date);
    fiat.unmatched.push({ id: nextId(b, "dep"), reference: pay.reference, amountCents: pay.amountCents, at: now.toISOString(), amount: ws(received), reason: `${d.number} was voided` });
    return pay.heldReason;
  }
  const owed = outstanding(d) > 0n ? outstanding(d) : 0n;
  // The payment that clears the invoice posts exactly what is owed, so rounding at the demo rate never leaves AR behind.
  const gross = owed > 0n && cents === randOutstanding(b, d) ? owed : received;
  const toAr = gross < owed ? gross : owed;
  const credit = gross - toAr; // paid meanwhile in USDC, credited or written off: held for the customer, as USDC overpayments are
  const label = `${pay.method.replace("_", " ")} ${pay.reference} for ${d.number}`;
  post(b, `Rand payment (SIMULATED) ${label}: ${fmtZar(cents)} at the demo rate ${rate}`,
    [{ account: "1030", amount: gross }, { account: "1100", amount: -toAr }, ...(credit > 0n ? [{ account: "2200", amount: -credit }] : [])], pay.id, date);
  d.paid = ws(w(d.paid) + toAr);
  refreshStatus(b, d);
  const intent = pay.intentId ? b.intents.find((i) => i.id === pay.intentId) : undefined;
  if (intent && (intent.status === "open" || intent.status === "partly_paid")) {
    intent.paid = ws(w(intent.paid) + toAr);
    intent.status = w(intent.paid) >= w(intent.due) || outstanding(d) <= 0n ? "paid" : "partly_paid";
  }
  pay.gross = ws(gross);
  if (credit > 0n) pay.heldReason = `${fmtExact(credit)} USDC beyond what ${d.number} still owed is held as customer credit (2200)`;
  if (pay.settleIn === "ZAR") {
    const feeCents = (cents * BigInt(feeBp)) / 10_000n;
    const netCents = cents - feeCents;
    const net = gross < zarCentsToUsdc(netCents, rate) ? gross : zarCentsToUsdc(netCents, rate);
    const fee = gross - net;
    pay.fee = ws(fee); pay.net = ws(net);
    if (fee > 0n) post(b, `Processing fee on rand payment ${pay.reference} (SIMULATED)`, [{ account: "6300", amount: fee }, { account: "1030", amount: -fee }], pay.id, date);
    pay.randSettlementId = scheduleRandSettlement(b, { source: "rand", sourceId: pay.id, invoiceId: d.id, gross: ws(gross), fee: ws(fee), net: ws(net), netCents: netCents.toString() }, now).id;
  } else {
    // The on-ramp: the USDC for this rand comes from the float, already in the collection wallet; then the usual settlement.
    post(b, `On-ramp (SIMULATED rand): ${fmtZar(cents)} → ${fmtExact(gross)} USDC from the float at the demo rate ${rate} (${b.org.rateSource})`, [{ account: "1000", amount: gross }, { account: "1060", amount: -gross }], pay.id, date);
    const st = queueFloatSettlement(b, pay.id, gross, now, d.id, intent);
    if (st) { pay.settlementId = st.id; pay.fee = st.fee; pay.net = st.net; }
  }
  return pay.heldReason;
}

/**
 * A deposit on the (simulated) bank statement. Matched by reference to a bank transfer waiting for it, then booked.
 * Otherwise it is never dropped: Dr rand clearing / Cr suspense, listed for a person to allocate or return.
 */
export function randDeposit(b: Books, dep: { reference: string; amountCents: bigint }, now = new Date()): { payment: RandPayment | null; reason?: string } {
  const fiat = mustFiat(b);
  if (dep.amountCents <= 0n) throw new Error("The deposit must be more than R0.00");
  const r = fiatProvider(b).deposit(dep, now);
  const pay = r.matched ? fiat.payments.find((p) => p.collectionId === r.matched!.id) : undefined;
  if (pay) { const held = bookRandPayment(b, pay, now); return held ? { payment: pay, reason: held } : { payment: pay }; }
  const amount = zarCentsToUsdc(dep.amountCents, b.org.rate);
  const id = nextId(b, "dep");
  post(b, `Unmatched rand deposit ${dep.reference.trim() || "(no reference)"} ${fmtZar(dep.amountCents)} (SIMULATED)`, [{ account: "1030", amount }, { account: "2150", amount: -amount }], id, now.toISOString().slice(0, 10));
  fiat.unmatched.push({ id, reference: dep.reference.trim(), amountCents: dep.amountCents.toString(), at: now.toISOString(), amount: ws(amount) });
  return { payment: null, reason: r.reason };
}

/**
 * Rule 3: each EFT whose value date has come goes to the (simulated) bank as one payout and posts one line,
 * Dr merchant bank / Cr rand clearing, for all its payments. Each once.
 */
export function releaseRandPayouts(b: Books, now = new Date()): RandEft[] {
  if (!b.fiat) return [];
  const fiat = b.fiat;
  const today = sastDate(now);
  const prov = fiatProvider(b);
  for (const e of (fiat.efts ?? []).filter((x) => x.status === "scheduled" && !x.payoutId && x.valueDate <= today)) {
    e.payoutId = prov.schedulePayout({ amountCents: BigInt(e.netCents), accountName: fiat.bankAccount, reference: e.id, valueDate: e.valueDate }, now).id;
  }
  const done: RandEft[] = [];
  for (const po of prov.releaseDue(now)) {
    const e = (fiat.efts ?? []).find((x) => x.payoutId === po.id && x.status === "scheduled");
    if (!e) continue;
    post(b, `Rand EFT ${e.id}: ${fmtZar(BigInt(e.netCents))} to ${fiat.bankAccount} for ${e.settlementIds.length} payment(s), value date ${e.valueDate} (SIMULATED)`, [{ account: "1040", amount: w(e.net) }, { account: "1030", amount: -w(e.net) }], e.id, e.valueDate);
    e.status = "paid"; e.paidAt = now.toISOString();
    for (const id of e.settlementIds) { const s = fiat.randSettlements.find((x) => x.id === id); if (s) { s.status = "paid"; s.paidAt = e.paidAt; } }
    done.push(e);
  }
  return done;
}
