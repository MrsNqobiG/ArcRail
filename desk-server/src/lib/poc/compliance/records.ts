/**
 * FICA-style record-keeping: the evidence each payment, payout, refund, transfer and bill payment keeps (tx hash,
 * timestamps, both wallets, request id or reference, chain), how long it is kept, and the audit file that exports it.
 *
 * Derived from the books and the engine's journal, never a second copy that could drift. Pure: the caller passes the
 * journal text. Controls in place; legal review required. Testnet only: no record here is of real money.
 */
import { ARC_TESTNET_CHAIN_ID } from "../../arcrail/policy.ts";
import type { Books } from "../books.ts";
import { ONE, w, type Wei } from "../money.ts";
import { MAX_RECORD_YEARS, MIN_RECORD_YEARS, addYears, complianceOf } from "./state.ts";

/** "outflow": money that left a wallet without a matching payout or bill (a duplicate payout, or no ArcRail instruction). */
export type EvidenceKind = "payment" | "payout" | "refund" | "transfer" | "bill_payment" | "outflow";

export interface EvidenceRecord {
  kind: EvidenceKind;
  id: string;
  /** The payment request, invoice, receipt or memo it belongs to. */
  reference: string;
  /** The engine request id that signed it (one id is never signed twice). Customer payments from their own wallets have none. */
  requestId: string | null;
  txHash: string | null;
  chainId: number;
  from: string | null;
  to: string | null;
  amount: Wei;
  createdAt: string;
  sentAt: string | null;
  settledAt: string | null;
  status: string;
  /** The last day it must be kept (YYYY-MM-DD). */
  retainUntil: string;
  /** Evidence fields a completed record lacks. Empty means complete. */
  missing: string[];
}

export interface JournalEntry { requestId: string; at: string; from: string; to: string; status: string }
/**
 * The engine's journal, by lower-case tx hash; the last line per hash wins. Read line by line so one broken seal does
 * not hide later evidence (the proof module checks seals); malformed lines are skipped.
 */
export function journalIndex(text: string): Map<string, JournalEntry> {
  const out = new Map<string, JournalEntry>();
  for (const raw of (text ?? "").split("\n")) {
    let x: { id?: string; at?: string; from?: string; to?: string; txHash?: string; status?: string } | undefined;
    try { x = (JSON.parse(raw) as { body?: typeof x }).body; } catch { continue; }
    if (!x?.txHash || !x.id) continue;
    out.set(x.txHash.toLowerCase(), { requestId: x.id, at: x.at ?? "", from: (x.from ?? "").toLowerCase(), to: (x.to ?? "").toLowerCase(), status: x.status ?? "" });
  }
  return out;
}

/** The year count actually applied: the stored setting, held between the legal floor and the cap. */
export const recordYears = (b: Books) => Math.min(MAX_RECORD_YEARS, Math.max(MIN_RECORD_YEARS, Math.floor(complianceOf(b).retention.recordsYears || 0)));

const lc = (s?: string | null) => (s ? s.toLowerCase() : null);
const when = (r: Pick<EvidenceRecord, "settledAt" | "sentAt" | "createdAt">) => r.settledAt ?? r.sentAt ?? r.createdAt;

export function evidenceRecords(b: Books, opts: { journal?: Map<string, JournalEntry> } = {}): EvidenceRecord[] {
  const j = opts.journal ?? new Map<string, JournalEntry>();
  const years = recordYears(b);
  const collection = lc(b.org.collectionWallet);
  const merchant = lc(b.settlement?.wallet);
  const out: EvidenceRecord[] = [];
  const add = (r: Omit<EvidenceRecord, "chainId" | "retainUntil" | "missing">, done: boolean, needs: (keyof EvidenceRecord)[]) => {
    const missing = done ? needs.filter((k) => !r[k as keyof typeof r]) : [];
    out.push({ ...r, chainId: ARC_TESTNET_CHAIN_ID, retainUntil: addYears(when(r), years), missing: missing as string[] });
  };
  const outbound: (keyof EvidenceRecord)[] = ["txHash", "from", "to", "createdAt", "settledAt", "requestId"];

  // Not customer receipts: the inbound leg of ArcRail's own transfers, refunds and bills (recorded below as those).
  const own = new Set([...(b.transfers ?? []).map((t) => t.txHash), ...(b.refunds ?? []).map((r) => r.txHash), ...b.purchases.map((p) => p.txHash)].filter(Boolean).map((h) => h!.toLowerCase()));
  for (const o of b.observed) {
    if (o.direction !== "in" || own.has(o.txHash.toLowerCase())) continue;
    const intent = o.intentId ? b.intents.find((i) => i.id === o.intentId) : undefined;
    const signed = j.get(o.txHash.toLowerCase());
    add({
      kind: "payment", id: o.txHash, reference: o.intentId ?? o.ruleId ?? o.memoId ?? `unmatched (${o.outcome ?? "not yet reconciled"})`, requestId: signed?.requestId ?? null,
      txHash: o.txHash, from: lc(o.from), to: lc(o.to), amount: o.amount, createdAt: intent?.createdAt ?? o.at, sentAt: o.at, settledAt: o.at, status: o.outcome ?? "unprocessed",
    }, true, ["txHash", "from", "to", "createdAt", "settledAt", "reference"]);
  }
  for (const s of b.settlements ?? []) {
    add({
      kind: "payout", id: s.id, reference: s.receiptTx, requestId: s.requestId ?? null, txHash: s.txHash ?? null, from: collection, to: merchant,
      amount: s.net, createdAt: s.queuedAt, sentAt: s.sendingAt ?? null, settledAt: s.settledAt ?? null, status: s.status,
    }, s.status === "settled", outbound);
  }
  for (const r of b.refunds ?? []) {
    const exc = b.exceptions.find((e) => e.id === r.excId);
    add({
      kind: "refund", id: r.id, reference: r.duplicateTx, requestId: r.requestId ?? null, txHash: r.txHash ?? null, from: merchant, to: collection,
      amount: r.amount, createdAt: exc?.at ?? r.sendingAt ?? r.refundedAt ?? "", sentAt: r.sendingAt ?? null, settledAt: r.refundedAt ?? null, status: r.status,
    }, r.status === "refunded", outbound);
  }
  for (const t of b.transfers ?? []) {
    add({
      kind: "transfer", id: t.id, reference: t.memo, requestId: t.requestId, txHash: t.txHash ?? null, from: merchant, to: collection,
      amount: t.amount, createdAt: t.sendingAt, sentAt: t.sendingAt, settledAt: t.doneAt ?? null, status: t.status,
    }, t.status === "done", outbound);
  }
  for (const d of b.purchases) {
    if (!d.txHash) continue; // paid in the demo history, with no transfer: no chain evidence to keep
    const signed = j.get(d.txHash.toLowerCase());
    const paidOn = b.entries.find((e) => e.ref === d.id && e.account === "2000" && w(e.amount) > 0n)?.date ?? null;
    add({
      kind: "bill_payment", id: d.id, reference: d.number, requestId: signed?.requestId ?? null, txHash: d.txHash,
      from: lc(signed?.from) ?? (d.paidFrom === "1020" ? merchant : collection), to: lc(signed?.to) ?? lc(d.payTo) ?? collection,
      amount: d.paid, createdAt: d.issueDate, sentAt: signed?.at || paidOn, settledAt: signed?.at || paidOn, status: d.status,
    }, true, outbound);
  }
  // Anything else seen leaving a wallet: kept too, so every chain transaction in the books has a record.
  const seen = new Set(out.map((r) => r.txHash?.toLowerCase()).filter(Boolean));
  for (const o of b.observed) {
    if (o.direction !== "out" || seen.has(o.txHash.toLowerCase())) continue;
    add({
      kind: "outflow", id: o.txHash, reference: o.rule ?? "not yet reconciled", requestId: j.get(o.txHash.toLowerCase())?.requestId ?? null, txHash: o.txHash,
      from: lc(o.from), to: lc(o.to), amount: o.amount, createdAt: o.at, sentAt: o.at, settledAt: o.at, status: o.outcome ?? "unprocessed",
    }, true, ["txHash", "from", "to", "createdAt", "settledAt"]);
  }
  return out.sort((a, c) => when(a).localeCompare(when(c)));
}

/** A record may be deleted only after its retention date. Nothing in the app deletes records today; this is the rule a purge must pass. */
export const mayPurge = (r: EvidenceRecord, now = new Date()) => now.toISOString().slice(0, 10) > r.retainUntil;

const plain = (v: Wei) => { const x = w(v), neg = x < 0n, a = neg ? -x : x; const f = (a % ONE).toString().padStart(18, "0").replace(/0+$/, ""); return `${neg ? "-" : ""}${a / ONE}${f ? "." + f : ""}`; };

/** One CSV cell: quoted when needed, and a leading = + - @ neutralised so a spreadsheet never runs it as a formula. */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const COLUMNS = ["kind", "id", "reference", "requestId", "txHash", "chainId", "from", "to", "amountUsdc", "createdAt", "sentAt", "settledAt", "status", "retainUntil", "missing"] as const;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const AUDIT_NOTICE = "Arc testnet (chain 5042002) records only: testnet USDC has no value and is not legal tender. Exported by ArcRail's record-keeping control. Controls in place; legal review required.";

export interface AuditFile { filename: string; contentType: "text/csv" | "application/json"; body: string }

/** The "Export audit file" for a date range (inclusive, by the day each record completed). */
export function auditFile(b: Books, o: { from: string; to: string; format: "csv" | "json"; journal?: Map<string, JournalEntry>; now?: Date }): AuditFile {
  if (!DAY.test(o.from) || !DAY.test(o.to)) throw new Error("Dates must be YYYY-MM-DD");
  if (o.from > o.to) throw new Error("The date range ends before it starts");
  const inRange = (iso: string) => { const d = iso.slice(0, 10); return d >= o.from && d <= o.to; };
  const records = evidenceRecords(b, { journal: o.journal }).filter((r) => inRange(when(r)));
  const name = `arcrail-audit-${o.from}-to-${o.to}`;
  if (o.format === "csv") {
    const rows = records.map((r) => COLUMNS.map((k) => csvCell(k === "amountUsdc" ? plain(r.amount) : k === "missing" ? r.missing.join(" ") : r[k])).join(","));
    return { filename: `${name}.csv`, contentType: "text/csv", body: [COLUMNS.join(","), ...rows].join("\n") + "\n" };
  }
  const c = complianceOf(b);
  return {
    filename: `${name}.json`, contentType: "application/json",
    body: JSON.stringify({
      notice: AUDIT_NOTICE, generatedAt: (o.now ?? new Date()).toISOString(), range: { from: o.from, to: o.to }, chainId: ARC_TESTNET_CHAIN_ID,
      merchant: b.org.name, retention: { ...c.retention, recordsYears: recordYears(b) },
      records,
      screeningDecisions: b.decisions.filter((d) => inRange(d.at)),
      reviewDecisions: c.reviews.filter((r) => inRange(r.at)),
      travelRule: c.travelRecords.filter((t) => inRange(t.at)),
      erasures: c.erasures.filter((e) => inRange(e.at)),
    }, null, 1),
  };
}
