/** /api/poc/*: the merchant app's API. Money moves only through the desk's eight-stage engine (sendTestnet). */
import { sendTestnet, sendTestnetMemo, treasuryStatus, type SendResult } from "@/lib/arcrail/treasury.server";
import { sameOrigin } from "@/lib/arcrail/origin";
import { memoPart, memoRequestId, nextPart, operatingAvailable, restDue, roomFreesAt } from "./caps.ts";
import { needsNewAttempt, payRequestId, riskUpdate, scrub } from "./apiguard.ts";
import { intentView } from "./payview.ts";
import { paymentPipeline } from "./pipeline.ts";
import { pocGate } from "./guard.ts";
import { MAX_TRANSFER_WEI, formatUsdc, localMaxFee } from "@/lib/arcrail/policy";
import { DATA_DIR, VIEW_ONLY, addresses, circleSetting } from "@/lib/arcrail/keystore.server";
import { ARC_TESTNET_NATIVE_USDC, readCircleLowFee } from "@/lib/arcrail/circle";
import { circleApi } from "@/lib/arcrail/circle.server";
import { healthyRpc } from "@/lib/arcrail/rpc";
import { gasReserve, instantPrice, type GasQuote } from "./settlerules.ts";
import { enableFiat, makeZarInvoice, payInRand, randDeposit, randOwed, releaseRandPayouts, setSettleIn } from "./fiatbooks.ts";
import { zarCents, zarCentsToUsdc } from "./fiat/fx.ts";
import type { FiatMethod } from "./fiat/provider.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { engineOutcome, journalRecord } from "./payouts.ts";
import { capMessage } from "./caps.ts";
import { payoutsAwaitingGas, intentSecretOk,
  assess, balance, convertPo, convertQuote, createIntent, createPurchase, createSales, mustPurchase, mustSales,
  beginRefund, markDuplicatePayout, markRefundRefused, mustRefund, nextRefundRequestId, recordRefund, refundStep,
  arcrailNetFees, backfillSettlements, beginBatch, beginSettlement, dueBatches, nextBatchRequestId, recordBatch, refuseBatch, correctPastPayoutGas, beginTransfer, bookTransferGas, recordTransfer, refuseTransfer, expireIntent, writeOffSmallBalance, billNotPayable, expireIntentsOfVoided, routedBills, closePaidRequests, createIntentCovering, enableSettlement, markSettlementRefused, nextSettlementRequestId, recordSettlement, type Settlement, observe, outstanding, reconcile, recordBillPayment, refreshStatus, resolveException, runClose, voidSales, markBillPaidDemo, parseQty, manualJournal, type Books, type Line, usdcHeldForRand, floatBalance, instantPayout, payoutGasNow, type Ccy,
} from "./books.ts";
import { aged, balanceSheet, cashSummary, dashboard, trialBalance, vat201 } from "./reports.ts";
import { archiveStamp } from "./archive.server.ts";
import { archivedBooks, archives, load, mutate, persist, ready, resetBooks, startFreshBooks } from "./store.server.ts";
import { networkStatus, onChainBalance, syncWallet } from "./chain.server.ts";
import { MICRO, usdc, w } from "./money.ts";
import { screener } from "./compliance.server.ts";
import { kitAction, kitStatus } from "./kits.server.ts";
import { archiveBeforeReset, complianceAction } from "./compliance/actions.server.ts";
import { minimalContact, updateContact } from "./compliance/privacy.ts";
import { removeContact, restoreContact } from "./contacts.ts";
import { decideReview, reviewCleared } from "./compliance/review.ts";

/** Screen unprocessed inbound senders (Circle Compliance Engine or local fallback), then reconcile. */
async function screenedReconcile(b: Books) {
  return reconcile(b, new Date(), new Set(), await screener.screenMany(b.observed.filter((o) => !o.outcome && o.direction === "in").map((o) => o.from)));
}
import { NOT_MINE, publicInvoice, xeroAction } from "./xero.ts";
import { insights } from "./insights.ts";
import { cashForecast } from "./cashflow.ts";
import { thingsToDo } from "./actions.ts";
import { approvalAction, logCreated } from "./approvals.ts";
import { followMoney, moneyMap } from "./moneymap.ts";
import { balancesAtEndOfDay } from "./chainproof.server.ts";
import { budgetAction, budgetVsActual } from "./budgets.ts";
import { generalLedgerTracked, parseTrackingFilter, profitLossByTracking, profitLossTracked, trackingAction } from "./tracking.ts";

const json = (v: unknown, status = 200) =>
  new Response(JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x)), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

let lastSync = 0;

/**
 * Due batches are paid without a click only if the operator switched on automatic batch payouts (confirming the testnet
 * notice). Checked every minute; one timer per server, replaced on reload. Every send keeps write-ahead and never-twice.
 */
const BATCH_TIMER = Symbol.for("arcrail.poc.batchTimer");
const g = globalThis as unknown as Record<symbol, ReturnType<typeof setInterval> | undefined>;
if (g[BATCH_TIMER]) clearInterval(g[BATCH_TIMER]);
if (!VIEW_ONLY && process.env.NODE_ENV !== "test") {
  g[BATCH_TIMER] = setInterval(() => {
    void mutate(async (b) => { if (b.settlement?.autoBatchPayouts && dueBatches(b).length) await settleBatches(b, true); }).catch(() => undefined);
  }, 60_000);
  g[BATCH_TIMER].unref?.();
}
async function autoSync(b: Books) {
  enableSettlement(b, addresses().desk);
  enableFiat(b);
  releaseRandPayouts(b); // SIMULATED rand payouts whose value date (T+1) has come
  correctPastPayoutGas(b);
  closePaidRequests(b);
  resolveSending(b);
  if (Date.now() - lastSync < 15_000) return; // the live tracker polls every 3 s; a full chain sync at most every 15 s keeps RPC load down (Sync now is immediate)
  lastSync = Date.now();
  await refreshGasQuote(b);
  try { await syncWallet(b); await screenedReconcile(b); } catch { /* explorer or RPC down: the books stay as they are */ }
}

/** Memo payment: the intent id rides as the Memo contract's memoId. Same stable-id rule as sendStable. */
async function sendMemoStable(intentId: string, paidWei: bigint, amount: bigint, ack: boolean): Promise<SendResult> {
  let r: SendResult | undefined;
  for (let attempt = 0; attempt < 4; attempt++) {
    r = await sendTestnetMemo({ from: "desk", amount: formatUsdc(amount), memoId: intentId, requestId: memoRequestId(intentId, paidWei, attempt), ack });
    if (!needsNewAttempt(r)) return r;
  }
  return r!;
}

/**
 * One engine send per subject and amount already paid. A retry reuses the request id, so the engine replays a settled
 * transfer instead of signing a second one; a fresh id is used only after the engine reports DROPPED or REVERTED.
 */
async function sendStable(subjectId: string, paidWei: bigint, amount: bigint, from: "desk" | "receiver", ack: boolean): Promise<SendResult> {
  let r: SendResult | undefined;
  for (let attempt = 0; attempt < 4; attempt++) {
    r = await sendTestnet({ from, amount: formatUsdc(amount), requestId: payRequestId(subjectId, paidWei, attempt), ack });
    if (!needsNewAttempt(r)) return r;
  }
  return r!;
}

/**
 * Pay out queued settlements: net, from the collection wallet to the merchant settlement wallet (on testnet the desk's
 * other locked wallet), one engine send each with a stable id. A refusal leaves it queued with the plain reason.
 */
/**
 * The live fee per gas for a payout: Circle's current low max fee when the Circle signer is active, else the local
 * max fee from the latest base fee. Stored on the books so instant-or-batch is decided at the fee of the moment.
 * Unreadable: the last quote stays (or, before any, the local floor estimate).
 */
async function refreshGasQuote(b: Books): Promise<GasQuote | undefined> {
  if (!b.settlement) return undefined;
  try {
    const { client } = await healthyRpc();
    const circle = circleSetting();
    const q: GasQuote = circle.mode === "on"
      ? { perGas: (await readCircleLowFee(circleApi(circle.config), { chainId: await client.getChainId(), tokenId: ARC_TESTNET_NATIVE_USDC })).maxFeePerGas.toString(), source: "circle", at: new Date().toISOString() }
      : { perGas: String(localMaxFee((await client.getBlock()).baseFeePerGas) ?? ""), source: "local", at: new Date().toISOString() };
    if (/^\d+$/.test(q.perGas)) b.settlement.gasQuote = q;
  } catch { /* RPC or Circle down: keep the last quote */ }
  return b.settlement.gasQuote;
}

/**
 * Rule 5: before a payout or batch is sent, the collection wallet must hold it plus gas at the live fee (never less than
 * the fixed reserve). Otherwise it stays queued with the plain reason; nothing is signed.
 */
async function reserveShort(b: Books, amount: bigint): Promise<string | null> {
  const reserve = gasReserve(b.settlement?.gasQuote);
  const held = await onChainBalance(b.org.collectionWallet).catch(() => null);
  if (held === null || held >= amount + reserve) return null; // unreadable: the engine's own dry run still checks
  return `The collection wallet holds ${formatUsdc(held)} USDC; this payout needs ${formatUsdc(amount)} plus ${formatUsdc(reserve)} kept back for gas at today's fee. It stays queued and goes once the wallet holds enough.`;
}

async function settleQueued(b: Books, ack: boolean, receiptTx?: string): Promise<Settlement[]> {
  resolveSending(b);
  const todo = (b.settlements ?? []).filter((x) => x.status === "queued" && !x.batchId && (!receiptTx || x.receiptTx === receiptTx));
  for (const st of todo) {
    const short = await reserveShort(b, w(st.net));
    if (short) { markSettlementRefused(b, st.id, short); continue; }
    for (let attempt = 0; attempt < 4 && st.status === "queued"; attempt++) {
      // Write-ahead: the books say "sending" on disk before the engine can sign, so a cut-off request never re-queues it.
      beginSettlement(b, st.id, nextSettlementRequestId(st));
      await persist(b);
      const r = await sendTestnet({ from: "receiver", amount: formatUsdc(w(st.net)), requestId: st.requestId!, ack });
      if (r.ok && r.settlement) recordSettlement(b, st.id, r.settlement.txHash);
      else if (needsNewAttempt(r)) markSettlementRefused(b, st.id, `The payout transfer ended ${r.code?.toLowerCase()}.`, true);
      else { markSettlementRefused(b, st.id, capMessage(refusalOf(r), { amountWei: w(st.net) }).text); break; }
    }
  }
  return todo;
}

/**
 * Pay due batches (or every open batch with `all`): one engine send per batch, desk's receiver -> merchant, request id
 * batch-<id>, saved as "sending" before the engine is called and never sent twice. A refusal leaves the batch open.
 */
async function settleBatches(b: Books, ack: boolean, all = false, now = new Date()) {
  resolveSending(b);
  const todo = all ? (b.batches ?? []).filter((x) => x.status === "open" && w(x.net) > 0n) : dueBatches(b, now);
  for (const x of todo) {
    const short = await reserveShort(b, w(x.net));
    if (short) { refuseBatch(b, x.id, short); continue; }
    for (let attempt = 0; attempt < 4 && x.status === "open"; attempt++) {
      beginBatch(b, x.id, nextBatchRequestId(x), now);
      await persist(b);
      const r = await sendTestnet({ from: "receiver", amount: formatUsdc(w(x.net)), requestId: x.requestId!, ack });
      if (r.ok && r.settlement) recordBatch(b, x.id, r.settlement.txHash);
      else if (needsNewAttempt(r)) refuseBatch(b, x.id, `The batch transfer ended ${r.code?.toLowerCase()}.`, true);
      else { refuseBatch(b, x.id, capMessage(refusalOf(r), { amountWei: w(x.net) }).text); break; }
    }
  }
  return todo;
}

/**
 * Payouts left "sending" by a cut-off request: ask the engine's journal what happened to that request id.
 * Never sends. Settled → recorded; dropped/reverted → queued for a fresh attempt; signed/pending/unknown → left for chain sync.
 */
function resolveSending(b: Books) {
  const open = (b.settlements ?? []).filter((x) => x.status === "sending" && x.requestId && !x.batchId);
  const refunds = (b.refunds ?? []).filter((x) => x.status === "sending" && x.requestId);
  const xfers = (b.transfers ?? []).filter((x) => x.status === "sending" || (x.status === "done" && x.gas === undefined));
  const sendingBatches = (b.batches ?? []).filter((x) => x.status === "sending" && x.requestId);
  if (!open.length && !refunds.length && !xfers.length && !sendingBatches.length) return;
  let text = "";
  try { text = readFileSync(join(DATA_DIR, "journal.jsonl"), "utf8"); } catch { return; }
  for (const st of open) {
    const out = engineOutcome(journalRecord(text, st.requestId!));
    if (out.kind === "settled") recordSettlement(b, st.id, out.txHash);
    else if (out.kind === "failed") markSettlementRefused(b, st.id, out.reason, true);
  }
  for (const r of refunds) {
    const out = engineOutcome(journalRecord(text, r.requestId!));
    if (out.kind === "settled") recordRefund(b, r.id, out.txHash);
    else if (out.kind === "failed") markRefundRefused(b, r.id, out.reason.replace("payout", "refund"), true);
  }
  for (const x of sendingBatches) {
    const out = engineOutcome(journalRecord(text, x.requestId!));
    if (out.kind === "settled") recordBatch(b, x.id, out.txHash);
    else if (out.kind === "failed") refuseBatch(b, x.id, out.reason.replace("payout", "batch"), true);
  }
  for (const t of xfers) {
    const rec = journalRecord(text, t.requestId);
    const gas = rec?.gasUsdc ? usdc(rec.gasUsdc) : undefined;
    if (t.status === "done") { if (gas !== undefined && rec?.txHash === t.txHash) bookTransferGas(b, t.id, gas); continue; }
    const out = engineOutcome(rec);
    if (out.kind === "settled") recordTransfer(b, t.id, out.txHash, new Date(), gas);
    else if (out.kind === "failed") refuseTransfer(b, t.id, out.reason.replace("payout", "transfer"));
  }
}

/**
 * Move the merchant's own money from the operating wallet back to the collection wallet: one engine send, desk →
 * receiver (the desk's only allowed destination), saved as "sending" first and never sent twice for a request id.
 */
async function transferToCollection(b: Books, body: Body) {
  const requestId = s(body.requestId).slice(0, 80);
  const memo = s(body.memo).slice(0, 200);
  if (!requestId || !memo) throw new Error("A transfer needs a request id and a memo");
  const amount = usdc(s(body.amount));
  if (amount <= 0n) throw new Error("The amount must be more than zero");
  resolveSending(b);
  const prior = (b.transfers ?? []).find((x) => x.requestId === requestId && x.status !== "refused");
  if (prior) return { transfer: prior, sent: false, note: prior.status === "done" ? "Already sent." : "In flight; not sent again." };
  const free = operatingAvailable(balance(b, "1020"), await onChainBalance(addresses().desk));
  if (amount > free) return { refused: { code: "OPERATING_FUNDS", stage: "policy", detail: `Not enough in the merchant's operating wallet: ${formatUsdc(free)} USDC available, ${formatUsdc(amount)} needed. Nothing was signed.` } };
  const t = beginTransfer(b, { requestId, amount, memo, ...(body.kind === "float" ? { kind: "float" as const } : {}) });
  await persist(b);
  const r = await sendTestnet({ from: "desk", amount: formatUsdc(amount), requestId, ack: body.ack === true });
  if (r.ok && r.settlement) recordTransfer(b, t.id, r.settlement.txHash, new Date(), r.settlement.gasUsdc ? usdc(r.settlement.gasUsdc) : undefined);
  else refuseTransfer(b, t.id, capMessage(refusalOf(r), { amountWei: amount }).text);
  return { transfer: t, sent: !!r.ok };
}

/**
 * Send a duplicate payout back: desk (merchant settlement wallet) → collection wallet, one engine send with a stable id.
 * Saved as "sending" before the engine is called; a refund already sending or refunded is never sent again.
 */
async function refundDuplicate(b: Books, id: string, ack: boolean) {
  resolveSending(b);
  const r = mustRefund(b, id);
  const step = refundStep(r);
  if (step !== "send") return { refund: r, sent: false, note: step === "done" ? "Already refunded." : "A refund for this payout is in flight; it was not sent again." };
  beginRefund(b, r.id, nextRefundRequestId(r));
  await persist(b);
  const res = await sendTestnet({ from: "desk", amount: formatUsdc(w(r.amount)), requestId: r.requestId!, ack });
  if (res.ok && res.settlement) recordRefund(b, r.id, res.settlement.txHash);
  else markRefundRefused(b, r.id, needsNewAttempt(res) ? `The refund transfer ended ${res.code?.toLowerCase()}.` : capMessage(refusalOf(res), { amountWei: w(r.amount) }).text, needsNewAttempt(res));
  return { refund: r, sent: !!res.ok };
}

function refusalOf(r: SendResult) {
  const failed = [...r.trace].reverse().find((t) => t.level === "fail");
  return { code: r.code ?? "FAILED", stage: failed?.stage, detail: scrub(r.error ?? "The transfer did not settle") };
}

type Body = Record<string, unknown>;
const s = (x: unknown) => String(x ?? "");
/** A line quantity typed as text ("1.5") → qty × 10^4 as an integer string; never parsed through a float. */
const qtyIn = (q: unknown, i: number) => { try { return String(parseQty(typeof q === "number" ? q : s(q ?? "1") || "1")); } catch (e) { throw new Error(`Line ${i + 1}: ${(e as Error).message}`); } };
/** Tracking typed on a line: { categoryId: optionId } with string values only (books.ts checks they exist). */
const trackingIn = (x: unknown) => (x && typeof x === "object" ? Object.fromEntries(Object.entries(x as Body).filter(([, v]) => typeof v === "string" && v).slice(0, 2)) as Record<string, string> : undefined);
const lines = (x: unknown): Line[] => (Array.isArray(x) ? x : []).map((l: Body, i) => ({ description: s(l.description), qty4: qtyIn(l.qty, i), unit: usdc(s(l.unit || "0")).toString(), vatBp: Number(l.vatBp ?? 1500), account: s(l.account || "4000"), tracking: trackingIn(l.tracking) }));

const ccy = (x: unknown): Ccy => { if (x !== "USDC" && x !== "ZAR") throw new Error("Settle in USDC or ZAR"); return x; };
/** Rand prices ("45.50") → USDC wei at the demo rate, never through a float. */
const zarLines = (x: unknown, rate: string): Line[] => lines((Array.isArray(x) ? x : []).map((l: Body, i) => {
  try { return { ...l, unit: formatUsdc(zarCentsToUsdc(zarCents(s(l.unit || "0")), rate)) }; } catch (e) { throw new Error(`Line ${i + 1}: ${(e as Error).message}`); }
}));

async function act(body: Body) {
  const t = s(body.type);
  return mutate(async (b) => {
    enableSettlement(b, addresses().desk);
    enableFiat(b);
    const mine = xeroAction(b, t, body); // bank rules, recode, repeating invoices, items
    if (mine !== NOT_MINE) return mine;
    const kept = complianceAction(b, t, body); // audit file, retention, data-subject requests, reviews, travel rule
    if (kept !== NOT_MINE) return kept;
    const trk = trackingAction(b, t, body); // tracking categories and options
    if (trk !== NOT_MINE) return trk;
    const bud = budgetAction(b, t, body); // monthly budgets
    if (bud !== NOT_MINE) return bud;
    const flow = approvalAction(b, t, body); // submit, approve (with who), return to draft, notes
    if (flow !== NOT_MINE) return flow;
    switch (t) {
      case "sync": { const r = await syncWallet(b); const done = await screenedReconcile(b); return { ...r, processed: done.length }; }
      case "contact.create": { const c = minimalContact(b, body); b.contacts.push(c); return c; } // POPIA minimum-data rule
      case "contact.update": return updateContact(b, s(body.id), { name: body.name, email: body.email, wallet: body.wallet }); // same rule on edits
      case "contact.remove": return removeContact(b, s(body.id)); // archived, not deleted, once documents or bank rules name it
      case "contact.restore": return restoreContact(b, s(body.id));
      case "sales.create": {
        // A rand invoice (SIMULATION): prices typed in rand, kept in USDC at the demo rate frozen on the invoice.
        const zar = body.currency === "ZAR";
        if (zar && (body.kind ?? "invoice") !== "invoice") throw new Error("Only invoices can be in rand");
        const ls = zar ? zarLines(body.lines, b.org.rate) : lines(body.lines);
        const d = createSales(b, { kind: (body.kind as "invoice" | "quote" | "credit_note") ?? "invoice", contactId: s(body.contactId), dueDate: s(body.dueDate), lines: ls, reference: s(body.reference) || undefined, repeating: body.repeating ? "monthly" : null, appliesTo: s(body.appliesTo) || undefined });
        if (zar) makeZarInvoice(b, d.id);
        if (body.settleIn) setSettleIn(b, d.id, ccy(body.settleIn));
        return logCreated(b, d, s(body.by) || "Merchant");
      }
      // Rand rails, SIMULATION: no real rand moves.
      case "fiat.settings": setSettleIn(b, null, ccy(body.settleIn)); return { settleIn: b.fiat!.settleIn };
      case "sales.settleIn": setSettleIn(b, s(body.id), ccy(body.settleIn)); return mustSales(b, s(body.id));
      case "rand.pay": {
        const i = body.intentId ? b.intents.find((x) => x.id === s(body.intentId)) : undefined;
        const invoiceId = i?.invoiceId ?? s(body.invoiceId);
        if (!invoiceId) throw new Error("Paying in rand needs an invoice");
        const d = mustSales(b, invoiceId);
        const owed = randOwed(b, d);
        const mode = s(body.mode || "exact");
        const cents = mode === "half" ? owed / 2n : mode === "amount" ? zarCents(s(body.amount)) : owed;
        return payInRand(b, { invoiceId, method: s(body.method) as FiatMethod, amountCents: cents, requestId: s(body.requestId) });
      }
      case "rand.deposit": return randDeposit(b, { reference: s(body.reference), amountCents: /^\d{1,15}$/.test(s(body.amountCents)) ? BigInt(s(body.amountCents)) : zarCents(s(body.amount)) });
      case "rand.release": return releaseRandPayouts(b);
      case "sales.convert": return convertQuote(b, s(body.id), s(body.dueDate) || new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10));
      case "sales.void": { const d = voidSales(b, s(body.id)); expireIntentsOfVoided(b, d.id); return d; }
      case "transfer.toCollection": return transferToCollection(b, body);
      case "sales.writeOff": return writeOffSmallBalance(b, s(body.id));
      // Close a request early (e.g. "superseded"); "Get pay link" then issues a fresh one for what is owed.
      case "intent.expire": return expireIntent(b, s(body.id), s(body.reason) || "superseded");
      case "sales.payLink": {
        const d = mustSales(b, s(body.id));
        const due = outstanding(d);
        if (due <= 0n) throw new Error("Nothing outstanding");
        const live = d.intentId && b.intents.find((i) => i.id === d.intentId && (i.status === "open" || i.status === "partly_paid"));
        if (live) return live;
        // Tag first, then the smallest whole-cent base: covers the invoice, under a cent over.
        return createIntentCovering(b, due, d.number, d.id, 24 * 3600);
      }
      case "intent.create": return createIntent(b, usdc(s(body.amount)), s(body.label) || "Quick sale", undefined, 3600);
      case "pay.simulate": {
        const i = b.intents.find((x) => x.id === s(body.intentId));
        if (!i) throw new Error("No such payment request");
        if (i.invoiceId && b.sales.some((x) => x.id === i.invoiceId && x.status === "void")) throw new Error("This invoice was voided. Nothing was sent.");
        const tag = BigInt(i.tag) * MICRO, base = w(i.base);
        const mode = s(body.mode || "exact");
        const rest = restDue(w(i.due), w(i.paid));
        const amount = mode === "half" ? (base / 2n / (MICRO * 10000n)) * (MICRO * 10000n) + tag
          : mode === "over" ? w(i.amount) + usdc("0.05")
          : mode === "unknown" ? base
          : mode === "part" ? nextPart(w(i.due), w(i.paid), i.tag)
          : mode === "memo" ? memoPart(w(i.due), w(i.paid))
          : rest;
        if (amount === null) throw new Error("Nothing left to pay on this request");
        // Refusals come back as data (code, stage, detail) so the page can say exactly which rule stopped it.
        if (VIEW_ONLY) return { refused: { code: "VIEW_ONLY", stage: "notice", detail: "This is a view-only copy. Signing is off: it holds no keys." }, amountWei: amount };
        const r = mode === "memo" ? await sendMemoStable(i.id, w(i.paid), amount, body.ack === true) : await sendStable(i.id, w(i.paid), amount, "desk", body.ack === true);
        if (!r.ok || !r.settlement) {
          const refused = refusalOf(r);
          if (refused.code !== "HOUR_CAP") return { refused, amountWei: amount };
          const st = await treasuryStatus(true).catch(() => null);
          const spent = st ? usdc(st.caps.spentThisHour) : undefined;
          const freesAt = st && spent !== undefined ? roomFreesAt(st.settlements, spent, amount, Date.now()) : null;
          return { refused, amountWei: amount, spentThisHourWei: spent, freesAt };
        }
        const rec = r.settlement;
        // A memo payment carries the intent id on chain (Memo event); record it so the memo-first match sees it now, not only after sync.
        observe(b, { txHash: rec.txHash, block: Number(rec.blockNumber ?? 0), from: rec.from, to: rec.to, amount: rec.amountWei, at: rec.at, direction: "in", ...(rec.call?.memo ? { memoId: i.id } : {}) });
        await refreshGasQuote(b);
        const out = await screenedReconcile(b);
        const [settlement] = await settleQueued(b, body.ack === true, rec.txHash);
        if (body.ack === true) await settleBatches(b, true);
        return { txHash: rec.txHash, explorerUrl: rec.explorerUrl, amountWei: amount, result: out.find((o) => o.txHash === rec.txHash), settlement };
      }
      case "purchase.create": return logCreated(b, createPurchase(b, { kind: (body.kind as "bill" | "purchase_order") ?? "bill", contactId: s(body.contactId), dueDate: s(body.dueDate), lines: lines(body.lines), payTo: s(body.payTo) || undefined }), s(body.by) || "Merchant");
      case "purchase.convert": return convertPo(b, s(body.id), s(body.dueDate) || new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10));
      case "purchase.pay": {
        // Bills are paid from the merchant's operating wallet (1020: the desk wallet on testnet, where payouts land),
        // never from the collection wallet ArcRail settles from. On testnet the only allowed destination is the
        // desk's other wallet (the collection wallet), never the supplier: testnet routing. One bill's refusal is
        // reported for that bill; bills already paid stay recorded.
        const ids = Array.isArray(body.ids) ? body.ids.map(s) : [s(body.id)];
        const results: unknown[] = [];
        let free: bigint | null = null; // what the operating wallet may spend, read once per batch
        for (const id of ids) {
          try {
            const d = mustPurchase(b, id);
            // The server checks approval itself; the page hiding the button is not the guard.
            const notPayable = billNotPayable(d);
            if (notPayable) { results.push({ id, refused: { code: "NOT_PAYABLE", stage: "policy", detail: notPayable } }); continue; }
            const due = outstanding(d);
            if (due > MAX_TRANSFER_WEI) {
              results.push({ id, refused: { code: "AMOUNT_CAP", stage: "policy", detail: `This bill is ${formatUsdc(due)} USDC. The desk signs at most ${formatUsdc(MAX_TRANSFER_WEI)} USDC per transfer. Nothing was signed.` } });
              continue;
            }
            // Only the merchant's own money: the 1020 balance, and no more than the wallet holds on chain less gas.
            if (free === null) {
              try { free = operatingAvailable(balance(b, "1020"), await onChainBalance(addresses().desk)); }
              catch { results.push({ id, refused: { code: "RPC", stage: "balance", detail: capMessage({ code: "RPC", detail: "" }).text } }); continue; }
            }
            if (due > free) {
              results.push({ id, refused: { code: "OPERATING_FUNDS", stage: "policy", detail: `Not enough in the merchant's operating wallet: ${formatUsdc(free)} USDC available, ${formatUsdc(due)} needed. Nothing was signed.` } });
              continue;
            }
            const risk = assess(b, { kind: "payout", counterparty: d.payTo ?? "desk", amount: due, subject: d.id, screen: await screener.screen(d.payTo ?? "desk") });
            if (risk.decision === "block" || (risk.decision === "review" && !reviewCleared(b, d.id))) { results.push({ id, held: true, risk }); continue; } // a person can release a review
            const r = await sendStable(id, w(d.paid), due, "desk", body.ack === true);
            if (!r.ok || !r.settlement) { results.push({ id, refused: refusalOf(r) }); continue; }
            const gas = r.settlement.gasUsdc ? usdc(r.settlement.gasUsdc) : 0n;
            recordBillPayment(b, id, w(r.settlement.amountWei), "1020", r.settlement.txHash, undefined, gas);
            free -= gas;
            free -= w(r.settlement.amountWei);
            results.push({ id, txHash: r.settlement.txHash, explorerUrl: r.settlement.explorerUrl });
          } catch (e) {
            results.push({ id, refused: { code: "FAILED", detail: scrub(e instanceof Error ? e.message : "Failed") } });
          }
        }
        await syncWallet(b).catch(() => undefined); await screenedReconcile(b);
        return results;
      }
      case "purchase.payDemo": return markBillPaidDemo(b, s(body.id));
      case "exception.resolve": resolveException(b, s(body.id), body.intentId ? s(body.intentId) : null, s(body.note) || undefined); return { ok: true };
      case "held.release": decideReview(b, { subject: s(body.txHash), outcome: "released", reason: s(body.reason) || "Approved and released from Reconcile", by: s(body.by) || "merchant (no login yet)" }); return { ok: true }; // logged review
      case "risk.update": b.risk = riskUpdate(b.risk, body.rules); return b.risk;
      case "journal.create": { const ls = (body.lines as Body[]).map((l) => ({ account: s(l.account), amount: usdc(s(l.debit || "0")) - usdc(s(l.credit || "0")), tracking: trackingIn(l.tracking) })); return { txn: manualJournal(b, s(body.narration), ls) }; }
      // The collection wallet also holds ArcRail's retained fees; the merchant's ledger is compared with the rest.
      case "close.run": {
        await syncWallet(b).catch(() => undefined); await screenedReconcile(b);
        // A payout sent seconds ago: wait for the sync to see it (and its network fee) rather than report a false mismatch.
        for (let i = 0; i < 5 && payoutsAwaitingGas(b) > 0; i++) { await new Promise((r) => setTimeout(r, 3000)); await syncWallet(b).catch(() => undefined); await screenedReconcile(b); }
        if (payoutsAwaitingGas(b) > 0) throw new Error("A payout sent moments ago is not visible on chain yet. Run the close again in a minute.");
        return runClose(b, (await onChainBalance(b.org.collectionWallet)) - arcrailNetFees(b) - routedBills(b) - usdcHeldForRand(b) - floatBalance(b)); }
      case "payout.markDuplicate": return markDuplicatePayout(b, s(body.excId));
      case "payout.refund": return refundDuplicate(b, s(body.refundId), body.ack === true);
      // Payouts missed for receipts matched before settlement was on: queued once (fee posted once). Sending stays "Settle queued now".
      case "settle.backfill": return backfillSettlements(b, body.receiptTx ? s(body.receiptTx) : undefined);
      case "settle.queued": {
        await refreshGasQuote(b);
        const instant = await settleQueued(b, body.ack === true, body.receiptTx ? s(body.receiptTx) : undefined);
        const batches = body.receiptTx ? [] : await settleBatches(b, body.ack === true);
        return [...instant, ...batches.flatMap((x) => (b.settlements ?? []).filter((st) => st.batchId === x.id))];
      }
      // Rule 4: the price of sending one batched payout now (gas at today's fee), shown before the merchant confirms.
      case "payout.instantQuote": { await refreshGasQuote(b); return { price: instantPrice(payoutGasNow(b)).toString(), quote: b.settlement?.gasQuote ?? null }; }
      // Rule 4: confirmed at the quoted price (refused if today's gas now costs more); then sent like any instant payout.
      case "payout.instant": {
        await refreshGasQuote(b);
        const st = instantPayout(b, s(body.id), usdc(s(body.price)));
        await persist(b);
        const [sent] = await settleQueued(b, body.ack === true, st.receiptTx);
        return sent ?? st;
      }
      // Pay every open batch now, due or not.
      case "batch.payNow": return settleBatches(b, body.ack === true, true);
      // Batch settings; automatic batch payouts need the testnet notice confirmed once, here.
      case "settlement.update": {
        if (!b.settlement) throw new Error("Settlement is not switched on");
        if (body.batchIntervalSec !== undefined) {
          const n = Number(body.batchIntervalSec);
          if (!Number.isInteger(n) || n < 60 || n > 86_400) throw new Error("The batch interval must be a whole number of seconds from 60 to 86400");
          b.settlement.batchIntervalSec = n;
        }
        if (body.autoBatchPayouts !== undefined) {
          if (body.autoBatchPayouts === true && body.ack !== true) throw new Error("Confirm the testnet notice to pay batches automatically");
          b.settlement.autoBatchPayouts = body.autoBatchPayouts === true;
        }
        return b.settlement;
      }
      case "refresh": { for (const d of b.sales) refreshStatus(b, d); return { ok: true }; }
      default: throw new Error(`Unknown action ${t}`);
    }
  });
}

export async function handlePocApi(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const route = url.pathname.split("/").filter(Boolean).slice(2);
  try {
    await ready();
    if (request.method === "GET") {
      if (route[0] === "public-invoice") { try { return json(publicInvoice(load(), route[1] ?? "")); } catch { return json({ error: "No such invoice" }, 404); } } // public, read-only: one invoice's printable fields
      const b = load();
      if (route[0] === "books") { await mutate(async (x) => { await autoSync(x); for (const d of x.sales) refreshStatus(x, d); }); return json(load()); }
      if (route[0] === "intent") {
        // The public pay page's only read: one request, no other books.
        await mutate(async (x) => { await autoSync(x); });
        const s = url.searchParams.get("s") ?? undefined; // the gate lets public reads through only with a secret
        const found = load().intents.find((x) => x.id === (route[1] ?? ""));
        const v = found && intentSecretOk(found, s) ? intentView(load(), found.id) : null;
        return v ? json(v) : json({ error: "This payment request does not exist." }, 404);
      }
      if (route[0] === "pipeline") {
        // The live tracker's only read: sync (throttled), then one row per payment; not the whole books.
        await mutate(async (x) => { await autoSync(x); });
        return json({ at: new Date().toISOString(), rows: paymentPipeline(load()) });
      }
      if (route[0] === "archive") {
        // Archived books: read-only copies kept when fresh books were started. Never changed from here.
        if (!route[1]) return json({ archives: archives() });
        const old = archivedBooks(route[1]);
        return old ? json(old) : json({ error: "No such archive" }, 404);
      }
      if (route[0] === "dashboard") return json(dashboard(b));
      if (route[0] === "wallets") {
        // Arc balances of the collection and operating wallets for the money map's tie-out: live, or with ?day= at that
        // day's last block (read from an operator that still keeps the state; an error says so, never a guess).
        const day = url.searchParams.get("day");
        if (day && day < new Date().toISOString().slice(0, 10)) {
          const addrs = [b.org.collectionWallet, b.settlement?.wallet].filter((a): a is string => !!a);
          const r = await balancesAtEndOfDay(day, addrs);
          const pick = (a?: string) => (a ? r.balances[a] : undefined);
          return json({ day, block: r.block, blockTime: r.blockTime, collection: pick(b.org.collectionWallet)?.balance ?? null, operating: pick(b.settlement?.wallet)?.balance ?? null, error: pick(b.org.collectionWallet)?.error ?? (r.block === null ? "Arc had no blocks yet at the end of that day." : undefined) });
        }
        const read = async (a?: string) => (a ? await onChainBalance(a).catch(() => null) : null);
        return json({ at: new Date().toISOString(), collection: await read(b.org.collectionWallet), operating: await read(b.settlement?.wallet) });
      }
      if (route[0] === "moneymap") {
        const today = new Date().toISOString().slice(0, 10), day = url.searchParams.get("day") || today;
        // Today: live balances. A past day: balances at that day's last Arc block.
        let chain: { collection?: bigint; operating?: bigint } = {};
        if (day >= today) chain = { collection: (await onChainBalance(b.org.collectionWallet).catch(() => undefined)) ?? undefined, operating: b.settlement?.wallet ? (await onChainBalance(b.settlement.wallet).catch(() => undefined)) ?? undefined : undefined };
        else { const r = await balancesAtEndOfDay(day, [b.org.collectionWallet, ...(b.settlement?.wallet ? [b.settlement.wallet] : [])]).catch(() => null); chain = { collection: r?.balances[b.org.collectionWallet]?.balance, operating: b.settlement?.wallet ? r?.balances[b.settlement.wallet]?.balance : undefined }; }
        return json(moneyMap(b, day, chain));
      }
      if (route[0] === "follow") { const f = followMoney(b, url.searchParams.get("q") ?? ""); return f ? json(f) : json({ error: "Nothing in the books matches that invoice, bill or transaction" }, 404); }
      if (route[0] === "actions") return json(thingsToDo(b, url.searchParams.get("asOf") || new Date().toISOString().slice(0, 10), url.origin));
      if (route[0] === "cashflow") return json(cashForecast(b, url.searchParams.get("asOf") || new Date().toISOString().slice(0, 10)));
      if (route[0] === "insights") { const q = url.searchParams; return json(insights(b, q.get("asOf") || new Date().toISOString().slice(0, 10), Math.min(24, Math.max(1, Number(q.get("months")) || 6)))); }
      if (route[0] === "kits") return json(await kitStatus(b));
      if (route[0] === "screening") return json(screener.status()); // on or off and why; names settings, never their values
      if (route[0] === "network") return json(await networkStatus());
      if (route[0] === "report") {
        const q = url.searchParams, from = q.get("from") || undefined, to = q.get("to") || undefined;
        const name = q.get("name"), track = parseTrackingFilter(b, q.get("track") || undefined);
        const r = name === "profit-loss" ? profitLossTracked(b, from, to, track) : name === "budget-vs-actual" ? budgetVsActual(b, from || (to ?? new Date().toISOString()).slice(0, 4) + "-01-01", to || new Date().toISOString().slice(0, 10)) : name === "profit-loss-tracking" ? profitLossByTracking(b, q.get("category") || b.tracking?.[0]?.id || "", from, to) : name === "balance-sheet" ? balanceSheet(b, to) : name === "trial-balance" ? trialBalance(b, to)
          : name === "aged-receivables" ? aged(b, "receivables", to) : name === "aged-payables" ? aged(b, "payables", to) : name === "vat201" ? vat201(b, from, to)
          : name === "cash-summary" ? cashSummary(b) : name === "general-ledger" ? generalLedgerTracked(b, q.get("account") || "1000", from, to, track) : null;
        return r ? json(r) : json({ error: "Unknown report" }, 404);
      }
      return json({ error: "Not found" }, 404);
    }
    if (!sameOrigin(request)) return json({ error: "Cross-origin requests are refused." }, 403);
    // View-only copy: every POST (signing, changes, reset, risk.update) is refused before any action runs.
    const gate = pocGate({ method: request.method, viewOnly: VIEW_ONLY });
    if (gate) return json(gate.body, gate.status);
    const body = (await request.json()) as Body;
    if (body.type === "reset") { archiveBeforeReset(load()); return json(await resetBooks()); } // evidence is archived first
    if (body.type === "books.freshStart") {
      if (body.confirm !== "start fresh") return json({ error: "Confirm with \"start fresh\": the current books are archived and new books start on the current wallets." }, 422);
      const stamp = archiveStamp(new Date(), archives().map((a) => a.stamp));
      return json(await startFreshBooks(stamp));
    }
    if (body.type === "kit") return json(await kitAction(body)); // outside mutate: kit flows do not touch the books
    return json(await act(body));
  } catch (e) {
    return json({ error: scrub(e instanceof Error ? e.message : "Failed") }, 422);
  }
}

/** The engine as the merchant API (/api/v1) uses it: the same sends, with the same write-ahead and never-twice rules. */
export const v1Engine = {
  prepare(b: Books) { enableSettlement(b, addresses().desk); enableFiat(b); },
  async settleQueued(b: Books, ack: boolean) { await refreshGasQuote(b); return settleQueued(b, ack); },
  refundDuplicate,
};
