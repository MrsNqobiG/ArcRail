/**
 * Travel-rule readiness (FIC Directive 9 of 2024, in force 30 April 2025; FATF Recommendation 16).
 * Directive 9 covers a crypto transfer of any value above zero. Below the threshold (R5,000 by default) the reduced
 * details apply: names, wallets and an account or reference for both sides. At or above it the originator's identity
 * number and address are needed too. ArcRail shows what each outbound transfer would need and stores the details a
 * person enters. It never blocks a send: not enforced on testnet. Identity numbers and addresses are not collected
 * here at all (POPIA minimality); a licensed partner would collect and verify them. Pure.
 */
import { nextId, type Books } from "../books.ts";
import { toZarCents } from "../money.ts";
import { evidenceRecords, type EvidenceKind } from "./records.ts";
import { complianceOf, type Party, type TravelRecord } from "./state.ts";

export const TRAVEL_NOTE = "Travel rule (FIC Directive 9): not enforced on testnet. ArcRail shows the originator and beneficiary details each transfer would need and keeps what you enter; it never blocks a send, and it does not collect identity numbers or addresses. Controls in place; legal review required.";

export interface TravelRow {
  id: string; kind: EvidenceKind; txHash: string | null; at: string; amount: string; zarCents: bigint;
  tier: "reduced" | "full"; enforced: false;
  originator: Party; beneficiary: Party; missing: string[];
}

/** Transfers ArcRail itself sent (not customer payments, not outflows it did not instruct). */
const SENT = new Set<EvidenceKind>(["payout", "refund", "transfer", "bill_payment"]);
const thresholdCents = (b: Books) => BigInt(Math.round(Number(complianceOf(b).travel.thresholdZar) * 100));

/** One row per outbound transfer ArcRail made (payouts, refunds, internal transfers, bill payments). */
export function travelRows(b: Books): TravelRow[] {
  const saved = new Map(complianceOf(b).travelRecords.map((r) => [r.subject, r]));
  const limit = thresholdCents(b);
  return evidenceRecords(b).filter((r) => SENT.has(r.kind)).map((r) => {
    const s = saved.get(r.id);
    const zarCents = toZarCents(r.amount, b.org.rate);
    const tier = zarCents >= limit ? "full" : "reduced";
    const originator: Party = { name: s?.originator?.name ?? "", wallet: s?.originator?.wallet ?? r.from ?? "", account: s?.originator?.account ?? r.requestId ?? undefined };
    const beneficiary: Party = { name: s?.beneficiary?.name ?? "", wallet: s?.beneficiary?.wallet ?? r.to ?? "", account: s?.beneficiary?.account };
    const missing = [
      ...(originator.name ? [] : ["originator.name"]), ...(originator.wallet ? [] : ["originator.wallet"]),
      ...(tier === "full" ? ["originator.identity", "originator.address"] : []),
      ...(beneficiary.name ? [] : ["beneficiary.name"]), ...(beneficiary.wallet ? [] : ["beneficiary.wallet"]),
    ];
    return { id: r.id, kind: r.kind, txHash: r.txHash, at: r.settledAt ?? r.createdAt, amount: r.amount, zarCents, tier, enforced: false as const, originator, beneficiary, missing };
  });
}

const SA_ID = /(?<!\d)\d{13}(?!\d)/;
function party(p: unknown, side: string): Party | undefined {
  if (p === undefined || p === null) return undefined;
  const o = p as Record<string, unknown>;
  const name = String(o.name ?? "").trim().slice(0, 120), wallet = String(o.wallet ?? "").trim().toLowerCase(), account = String(o.account ?? "").trim().slice(0, 80);
  if (!name) throw new Error(`The ${side} needs a name`);
  if (!/^0x[0-9a-f]{40}$/.test(wallet)) throw new Error(`The ${side} wallet is a 0x address of 40 hex characters`);
  if (SA_ID.test(name.replace(/\s/g, "")) || SA_ID.test(account)) throw new Error("ArcRail does not collect ID numbers on testnet");
  return { name, wallet, ...(account ? { account } : {}) };
}

/** Save the originator and/or beneficiary details for one outbound transfer (one record per transfer, updated in place). */
export function saveTravelInfo(b: Books, subject: string, info: { originator?: unknown; beneficiary?: unknown }, now = new Date()): TravelRecord {
  if (!evidenceRecords(b).some((r) => r.id === subject && SENT.has(r.kind))) throw new Error(`No outbound transfer ${subject}`);
  const originator = party(info.originator, "originator"), beneficiary = party(info.beneficiary, "beneficiary");
  const c = complianceOf(b);
  let rec = c.travelRecords.find((r) => r.subject === subject);
  if (!rec) { rec = { id: nextId(b, "trv"), subject, at: now.toISOString() }; c.travelRecords.push(rec); }
  if (originator) rec.originator = originator;
  if (beneficiary) rec.beneficiary = beneficiary;
  rec.at = now.toISOString();
  return rec;
}

/** The rand amount at or above which the full details apply. */
export function setTravelThreshold(b: Books, zar: string): string {
  const v = String(zar).trim();
  if (!/^\d+(\.\d{1,2})?$/.test(v)) throw new Error("The threshold is a rand amount, e.g. 5000");
  complianceOf(b).travel.thresholdZar = v;
  return v;
}
