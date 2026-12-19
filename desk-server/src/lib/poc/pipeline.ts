/**
 * Live payment tracker: where every payment is in the process, and its status, in one row each.
 * Pure: reads the books, never changes them. Requests, receipts with no request, and bill payments are all rows,
 * and every transfer the books have seen appears in some row.
 */
import { tagOf, type Books, type Intent, type Observed, type RandPayment, isRuleCoded } from "./books.ts";
import { fmtZar } from "./fiat/fx.ts";
import { METHOD_LABEL } from "./fiat/provider.ts";
import { fmtExact, w } from "./money.ts";

export type StageKey = "requested" | "approved" | "paid" | "matched" | "fee" | "payout" | "settled";
export interface Stage { key: StageKey; label: string; done: boolean; at?: string; tx?: string; note?: string }
export type FlagKind =
  | "partly_paid" | "held" | "blocked" | "exception" | "payout_queued" | "payout_sending"
  | "refund_due" | "refunded_duplicate" | "expired" | "resolved" | "no_payout" | "payout_batched" | "rand_payout";
export interface Flag { kind: FlagKind; text: string; tx?: string }
export interface PipelineRow {
  id: string;
  kind: "request" | "receipt" | "bill" | "rand";
  title: string;
  amount: string;
  stages: Stage[];
  /** The next stage still to happen, or "done". */
  current: StageKey | "done";
  status: string;
  flags: Flag[];
  /** When the row entered its current stage. */
  since: string;
  /** Last activity, for newest-first order. */
  lastAt: string;
  inProgress: boolean;
  /** Every transfer this row accounts for. */
  txs: string[];
  /** A rand payment's amount in rand cents (SIMULATED). */
  amountZarCents?: string;
}

const LABEL: Record<StageKey, string> = {
  requested: "Requested", approved: "Approved", paid: "Paid on chain", matched: "Matched",
  fee: "Fee taken", payout: "Payout sent", settled: "Settled",
};
const st = (key: StageKey, done: boolean, extra: Partial<Stage> = {}): Stage => ({ key, label: LABEL[key], done, ...extra });
const latest = (...xs: (string | undefined)[]) => xs.filter(Boolean).sort().at(-1) ?? "";
const usd = (v: string | bigint) => `${fmtExact(v)} USDC`;

function matchNote(o: Observed): string {
  const r = o.rule ?? "";
  if (r.startsWith("allocated by user")) return "by hand";
  if (r.startsWith("memo ") && !r.includes("not recognised")) return "by memo";
  if (r.startsWith("bank rule")) return "by bank rule";
  if (r.startsWith("transfer from the operating wallet")) return "internal transfer";
  if (r.startsWith("refund of duplicate payout")) return "refund of a duplicate payout";
  return "by tag";
}

/** Finish a row: current stage, time in stage, newest activity. */
function finish(row: Omit<PipelineRow, "current" | "since" | "lastAt">, sendingAt?: string): PipelineRow {
  const next = row.stages.find((s) => !s.done);
  const doneAts = row.stages.filter((s) => s.done).map((s) => s.at);
  const since = sendingAt && next?.key === "payout" ? sendingAt : latest(...doneAts);
  return { ...row, current: next?.key ?? "done", since, lastAt: latest(since, ...doneAts, sendingAt) };
}

function requestRow(b: Books, i: Intent, receipts: Observed[], used: Set<string>): PipelineRow {
  const matched = receipts.filter((o) => o.intentId === i.id && (o.outcome === "matched" || o.outcome === "policy"));
  const held = receipts.filter((o) => o.outcome === "held" || o.outcome === "blocked");
  const stls = (b.settlements ?? []).filter((s) => s.intentId === i.id);
  const outs = new Map(b.observed.filter((o) => o.direction === "out").map((o) => [o.txHash, o]));
  const first = receipts[0], firstMatch = matched[0];
  const sent = stls.filter((s) => s.txHash);
  const onChain = sent.filter((s) => outs.get(s.txHash!)?.outcome === "outbound");
  const allSent = stls.length > 0 && sent.length === stls.length;
  const allSettled = allSent && onChain.length === stls.length;
  const lastSent = sent.map((s) => s.settledAt).sort().at(-1);
  const randPaid = i.invoiceId ? (b.fiat?.payments ?? []).filter((p) => p.invoiceId === i.invoiceId && p.status === "paid") : [];
  const rands = (b.fiat?.randSettlements ?? []).filter((x) => x.source === "usdc" && matched.some((o) => o.txHash === x.sourceId));

  const stages = [
    st("requested", true, { at: i.createdAt }),
    st("paid", !!first, { at: first?.at, tx: first?.txHash }),
    st("matched", !!firstMatch, { at: firstMatch?.at, tx: firstMatch?.txHash, note: firstMatch && matchNote(firstMatch) }),
    st("fee", stls.length > 0, { at: stls[0]?.queuedAt, note: stls.length ? usd(stls.reduce((t, s) => t + w(s.fee), 0n)) : undefined }),
    st("payout", allSent, { at: lastSent, tx: sent.at(-1)?.txHash }),
    st("settled", allSettled, { at: onChain.map((s) => outs.get(s.txHash!)!.at).sort().at(-1) }),
  ];
  if (rands.length && !stls.length) {
    const allPaid = rands.every((x) => x.status === "paid");
    stages.splice(3, 3,
      st("fee", true, { at: rands[0]!.createdAt, note: usd(rands.reduce((t, x) => t + w(x.fee), 0n)) }),
      st("payout", allPaid, { label: "Rand payout (SIMULATED)", at: rands.map((x) => x.paidAt).sort().at(-1), note: `value date ${rands.map((x) => x.valueDate).sort().at(-1)}` }),
      st("settled", allPaid, { label: "In merchant bank (SIMULATED)", at: rands.map((x) => x.paidAt).sort().at(-1) }));
  }


  const flags: Flag[] = [];
  const paid = w(i.paid), due = w(i.due);
  if (i.status === "partly_paid") flags.push({ kind: "partly_paid", text: `Partly paid: ${fmtExact(paid)} of ${fmtExact(due)} USDC` });
  for (const o of held) flags.push({ kind: o.outcome === "blocked" ? "blocked" : "held", text: `${o.outcome === "blocked" ? "Blocked" : "Held for risk review"}: ${o.rule ?? ""}`.trim(), tx: o.txHash });
  const queued = stls.find((s) => s.status === "queued");
  if (queued) flags.push(queuedFlag(b, queued, queued.receiptTx));
  const sending = stls.find((s) => s.status === "sending");
  if (sending) flags.push({ kind: "payout_sending", text: "Payout sending to the merchant…" });
  for (const r of (b.refunds ?? []).filter((x) => stls.some((s) => s.id === x.settlementId))) {
    used.add(r.duplicateTx);
    if (r.txHash) used.add(r.txHash);
    flags.push(r.status === "refunded"
      ? { kind: "refunded_duplicate", text: `Duplicate payout ${r.duplicateTx.slice(0, 10)}… refunded`, tx: r.txHash }
      : { kind: "refund_due", text: `Duplicate payout ${r.duplicateTx.slice(0, 10)}…: refund due${r.status === "sending" ? " (sending)" : ""}${r.reason ? `: ${r.reason}` : ""}`, tx: r.duplicateTx });
  }
  const unpaidOut = matched.filter((o) => !(b.settlements ?? []).some((s) => s.receiptTx === o.txHash) && !rands.some((x) => x.sourceId === o.txHash));
  const randDue = rands.find((x) => x.status === "scheduled");
  if (randDue) flags.push({ kind: "rand_payout", text: `Settling in rand (SIMULATED): ${fmtZar(BigInt(randDue.netCents))} to the merchant bank on ${randDue.valueDate}` });
  if (unpaidOut.length) flags.push({ kind: "no_payout", text: `No payout queued for ${unpaidOut.length} receipt(s): received before instant settlement was switched on`, tx: unpaidOut[0]!.txHash });
  const expired = i.status === "expired" && receipts.length === 0;
  if (expired) flags.push({ kind: "expired", text: `Expired ${i.expiresAt.slice(0, 16).replace("T", " ")} with nothing paid` });

  const txs = [...receipts.map((o) => o.txHash), ...sent.map((s) => s.txHash!)];
  for (const h of txs) used.add(h);
  const row = finish({ id: i.id, kind: "request", title: i.label, amount: i.due, stages, status: "", flags, inProgress: false, txs: [...new Set([...txs, ...flags.flatMap((f) => (f.tx ? [f.tx] : []))])] }, sending?.sendingAt);

  const has = (k: FlagKind) => flags.find((f) => f.kind === k);
  row.status =
    expired ? "Expired: no payment received"
    : has("blocked") ? "Received, blocked by risk rules"
    : has("held") ? "Received, held for risk review"
    : has("refund_due") ? has("refund_due")!.text
    : has("payout_sending") ? "Payout sending to the merchant"
    : has("payout_queued") ? has("payout_queued")!.text
    : has("payout_batched") ? has("payout_batched")!.text
    : has("no_payout") ? "Matched, but no payout: received before instant settlement was switched on"
    : has("rand_payout") ? has("rand_payout")!.text
    : !receipts.length && randPaid.length ? (i.status === "paid" ? "Paid in rand (SIMULATED): see its rand payment row" : "Part paid in rand (SIMULATED); the rest is still due")
    : row.current === "paid" ? "Waiting for payment"
    : has("partly_paid") ? has("partly_paid")!.text
    : row.current === "settled" ? "Payout sent, waiting for chain confirmation"
    : row.current === "done" ? "Settled"
    : `Waiting: ${LABEL[row.current]}`;
  row.inProgress = !expired && receipts.length > 0 && (row.current !== "done" || !!has("partly_paid") || !!has("refund_due") || !!has("held") || !!has("no_payout") || !!has("rand_payout"));
  return row;
}

function receiptRow(b: Books, o: Observed): PipelineRow {
  const ex = b.exceptions.find((e) => e.txHash === o.txHash);
  const coded = o.outcome === "matched" || o.outcome === "policy" || o.outcome === "outbound";
  const resolved = !!ex?.resolvedAt;
  const stages = [
    st("paid", true, { at: o.at, tx: o.txHash, note: o.direction === "out" ? "sent from the collection wallet" : undefined }),
    st("matched", coded || resolved, { at: coded ? o.at : ex?.resolvedAt, note: coded ? (o.direction === "out" ? o.rule : matchNote(o)) : resolved ? "closed by hand" : undefined }),
  ];
  const flags: Flag[] = [];
  if (o.outcome === "held" || o.outcome === "blocked") flags.push({ kind: o.outcome, text: `${o.outcome === "blocked" ? "Blocked" : "Held for risk review"}: ${o.rule ?? ""}`, tx: o.txHash });
  if (ex && !resolved) flags.push({ kind: "exception", text: ex.reason, tx: o.txHash });
  if (ex && resolved) flags.push({ kind: "resolved", text: ex.resolution ?? "Resolved" });
  // A receipt coded by a bank rule is paid out like an invoice payment: fee, payout, settled.
  const ruled = isRuleCoded(o);
  const stl = ruled ? (b.settlements ?? []).find((x) => x.receiptTx === o.txHash) : undefined;
  const rs = ruled && !stl ? b.fiat?.randSettlements.find((x) => x.source === "usdc" && x.sourceId === o.txHash) : undefined;
  const payoutOut = stl?.txHash ? b.observed.find((x) => x.txHash === stl.txHash) : undefined;
  if (rs) {
    stages.push(
      st("fee", true, { at: rs.createdAt, note: usd(w(rs.fee)) }),
      st("payout", rs.status === "paid", { label: "Rand payout (SIMULATED)", at: rs.paidAt, note: `value date ${rs.valueDate}` }),
      st("settled", rs.status === "paid", { label: "In merchant bank (SIMULATED)", at: rs.paidAt }),
    );
    if (rs.status === "scheduled") flags.push({ kind: "rand_payout", text: `Settling in rand (SIMULATED): ${fmtZar(BigInt(rs.netCents))} to the merchant bank on ${rs.valueDate}` });
  } else if (ruled) {
    stages.push(
      st("fee", !!stl, { at: stl?.queuedAt, note: stl ? usd(w(stl.fee)) : undefined }),
      st("payout", !!stl?.txHash, { at: stl?.settledAt, tx: stl?.txHash }),
      st("settled", payoutOut?.outcome === "outbound", { at: payoutOut?.at }),
    );
    if (!stl) flags.push({ kind: "no_payout", text: "No payout queued: coded by a bank rule before these were paid out", tx: o.txHash });
    else if (stl.status === "queued") flags.push(queuedFlag(b, stl, o.txHash));
    else if (stl.status === "sending") flags.push({ kind: "payout_sending", text: "Payout sending to the merchant…" });
  }
  const row = finish({ id: o.txHash, kind: "receipt", title: o.direction === "out" ? "Outbound transfer" : (o.rule ?? "").startsWith("transfer from the operating wallet") ? "Transfer from the operating wallet" : "Receipt with no payment request", amount: o.amount, stages, status: "", flags, inProgress: false, txs: [o.txHash, ...(stl?.txHash ? [stl.txHash] : [])] }, stl?.status === "sending" ? stl.sendingAt : undefined);
  const has = (k: FlagKind) => flags.find((f) => f.kind === k);
  row.status = has("exception")?.text ?? flags.find((f) => f.kind === "held" || f.kind === "blocked")?.text
    ?? (rs
      ? rs.status === "scheduled" ? has("rand_payout")!.text : "Settled in rand to the merchant bank (SIMULATED)"
      : ruled
      ? has("no_payout") ? "Coded by bank rule, but no payout queued"
        : has("payout_sending") ? "Payout sending to the merchant"
        : has("payout_queued") ? has("payout_queued")!.text
        : has("payout_batched") ? has("payout_batched")!.text
        : row.current === "settled" ? "Payout sent, waiting for chain confirmation"
        : row.current === "done" ? "Settled"
        : `Waiting: ${LABEL[row.current]}`
      : row.current === "done" ? `Done: ${stages[1]!.note ?? "matched"}` : "Waiting to be matched");
  row.inProgress = flags.some((f) => f.kind === "exception" || f.kind === "held" || f.kind === "no_payout" || f.kind === "payout_queued" || f.kind === "payout_batched" || f.kind === "payout_sending" || f.kind === "rand_payout") || (ruled && row.current !== "done");
  return row;
}

function billRow(b: Books, d: Books["purchases"][number]): PipelineRow {
  const out = b.observed.find((o) => o.txHash === d.txHash);
  const stages = [
    st("approved", true, { at: `${d.issueDate}T00:00:00.000Z` }),
    st("paid", true, { tx: d.txHash, at: out?.at, note: d.paidFrom === "1020" ? "sent from the operating wallet" : "sent from the collection wallet" }),
    // Confirmed once chain sync has seen it: outbound from the collection wallet, or (operating wallet, testnet
    // routing) arriving in the collection wallet and matched to this bill.
    st("settled", out?.outcome === "outbound" || (d.paidFrom === "1020" && out?.outcome === "matched"), { at: out?.at }),
  ];
  const row = finish({ id: d.id, kind: "bill", title: `${d.number} bill payment`, amount: d.paid, stages, status: "", flags: [], inProgress: false, txs: [d.txHash!] });
  row.status = row.current === "done" ? "Paid and confirmed on chain" : "Sent, waiting for chain confirmation";
  row.inProgress = row.current !== "done";
  return row;
}

/** A customer's rand payment (SIMULATED): never a tx hash; settled to the simulated bank T+1, or simulated USDC. */
function randRow(b: Books, p: RandPayment): PipelineRow {
  const s = p.randSettlementId ? b.fiat!.randSettlements.find((x) => x.id === p.randSettlementId) : undefined;
  const inv = b.sales.find((d) => d.id === p.invoiceId);
  const paid = p.status === "paid";
  const stl = p.settlementId ? (b.settlements ?? []).find((x) => x.id === p.settlementId) : undefined;
  const usdcOut = !!stl;
  const stages = [
    st("paid", paid, { label: "Paid in rand (SIMULATED)", at: p.paidAt, note: METHOD_LABEL[p.method] }),
    st("matched", paid, { at: p.paidAt, note: p.method === "bank_transfer" ? `by reference ${p.reference}` : "on payment" }),
    st("fee", paid, { at: p.paidAt, note: paid ? usd(w(p.fee)) : undefined }),
    usdcOut
      ? st("payout", !!stl.txHash, { label: "USDC payout", at: stl.settledAt, tx: stl.txHash, note: "from the on-ramp float" })
      : st("payout", s?.status === "paid", { label: "Rand payout (SIMULATED)", at: s?.paidAt, note: s ? `value date ${s.valueDate}` : undefined }),
    usdcOut
      ? st("settled", stl.status === "settled", { label: "Settled on Arc", at: stl.settledAt })
      : st("settled", s?.status === "paid", { label: "In merchant bank (SIMULATED)", at: s?.paidAt }),
  ];
  const flags: Flag[] = s?.status === "scheduled" ? [{ kind: "rand_payout", text: `${fmtZar(BigInt(s.netCents))} to the merchant bank on ${s.valueDate}` }] : [];
  const suspense = paid && !s && !usdcOut; // a deposit for a voided invoice: in suspense, nothing paid out
  if (p.heldReason) flags.push({ kind: suspense ? "exception" : "resolved", text: p.heldReason });
  const row = finish({ id: p.id, kind: "rand", title: `${inv?.number ?? p.invoiceId} paid by ${METHOD_LABEL[p.method].toLowerCase()} (SIMULATED rand)`, amount: p.gross, stages, status: "", flags, inProgress: false, txs: [], amountZarCents: p.amountCents });
  if (!row.lastAt) row.lastAt = row.since = p.createdAt;
  row.status = suspense ? `Held: ${p.heldReason}` : !paid ? `Waiting for a bank transfer of ${fmtZar(BigInt(p.amountCents))} with reference ${p.reference} (SIMULATED)`
    : usdcOut ? (stl.status === "settled" ? "Settled in USDC on Arc (rand converted from the on-ramp float)" : stl.batchId ? "USDC payout batched" : stl.status === "sending" ? "USDC payout sending" : `USDC payout queued${stl.reason ? `: ${stl.reason}` : ""}`)
    : s?.status === "scheduled" ? `Rand payout of ${fmtZar(BigInt(s.netCents))} scheduled for ${s.valueDate}, the next business day (SIMULATED)`
    : "Settled in rand to the merchant bank (SIMULATED)";
  row.inProgress = row.current !== "done";
  return row;
}

/** Which request a receipt belongs to: its match, or for a held receipt its memo or amount tag. */
function ownerOf(b: Books, o: Observed): Intent | undefined {
  if (o.intentId) return b.intents.find((i) => i.id === o.intentId);
  if (o.direction !== "in" || (o.outcome !== "held" && o.outcome !== "blocked")) return undefined;
  if (o.memoId) { const m = b.intents.find((i) => i.id === o.memoId || i.invoiceId === o.memoId); if (m) return m; }
  const tag = tagOf(w(o.amount));
  return tag ? b.intents.filter((i) => i.tag === tag).sort((a, c) => c.createdAt.localeCompare(a.createdAt))[0] : undefined;
}

/** The flag for a queued payout: a waiting reason, a batch it will travel in, or simply queued. */
function queuedFlag(b: Books, st: { reason?: string; batchId?: string; receiptTx: string }, tx: string): Flag {
  if (st.reason) return { kind: "payout_queued", text: "Payout waiting: " + st.reason, tx };
  const batch = st.batchId ? (b.batches ?? []).find((x) => x.id === st.batchId) : undefined;
  if (batch) {
    const by = new Date(Date.parse(batch.openedAt) + (b.settlement?.batchIntervalSec ?? 900) * 1000).toISOString().slice(11, 16);
    return { kind: "payout_batched", text: "Payout batched with " + (batch.settlementIds.length - 1) + " other payment(s): paid by " + by + " UTC, or sooner once the batch's fees cover its gas", tx };
  }
  return { kind: "payout_queued", text: "Payout queued", tx };
}

export function paymentPipeline(b: Books, now = new Date()): PipelineRow[] {
  void now;
  const used = new Set<string>();
  const byIntent = new Map<string, Observed[]>();
  for (const o of b.observed) {
    const i = ownerOf(b, o);
    if (i) byIntent.set(i.id, [...(byIntent.get(i.id) ?? []), o]);
  }
  for (const list of byIntent.values()) list.sort((a, c) => a.at.localeCompare(c.at));
  const rows: PipelineRow[] = b.intents.map((i) => requestRow(b, i, byIntent.get(i.id) ?? [], used));
  // Payout transfers belong to their request rows.
  for (const s of b.settlements ?? []) if (s.txHash) used.add(s.txHash);
  for (const d of b.purchases) if (d.kind === "bill" && d.txHash) { rows.push(billRow(b, d)); used.add(d.txHash); }
  for (const o of b.observed) if (!used.has(o.txHash)) { rows.push(receiptRow(b, o)); used.add(o.txHash); }
  for (const p of b.fiat?.payments ?? []) rows.push(randRow(b, p));
  return rows.sort((a, c) => c.lastAt.localeCompare(a.lastAt));
}
