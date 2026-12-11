/**
 * Screening: a manual-review queue and one decision log, on top of what exists. assess() (books.ts) still makes every
 * automatic decision from the local blocklist and Circle's screening (compliance.server.ts) and logs it to
 * b.decisions; a "review" receipt is still held in 2160. This adds the person's decision (release or reject, with a
 * reason and who decided), linked to the automatic decision it answers. A block is final and never queued.
 * Reject makes a held receipt "blocked" (money stays in 2160 to be returned). There is no login yet, so "who" is free text. Pure. Controls in place; legal review required.
 */
import { nextId, releaseHeld, type Books, type RiskDecision } from "../books.ts";
import { complianceOf, type ReviewDecision } from "./state.ts";

export interface QueueItem { riskId: string; subject: string; kind: RiskDecision["kind"]; amount: string | null; reasons: string[]; score: number; at: string }

/** The latest automatic decision per subject. */
function latest(b: Books): Map<string, RiskDecision> {
  const m = new Map<string, RiskDecision>();
  for (const d of b.decisions) m.set(d.subject, d);
  return m;
}
const decidedIds = (b: Books) => new Set(complianceOf(b).reviews.map((r) => r.riskId));

/** Holds waiting for a person: held receipts, and payouts whose latest decision is "review", not yet decided. */
export function reviewQueue(b: Books): QueueItem[] {
  const done = decidedIds(b);
  const out: QueueItem[] = [];
  for (const d of latest(b).values()) {
    if (d.decision !== "review" || done.has(d.id) || reviewCleared(b, d.subject)) continue; // a release covers later attempts
    const o = d.kind === "inbound" ? b.observed.find((x) => x.txHash === d.subject) : undefined;
    if (d.kind === "inbound" && o?.outcome !== "held") continue; // released some other way already
    out.push({ riskId: d.id, subject: d.subject, kind: d.kind, amount: o?.amount ?? null, reasons: d.reasons, score: d.score, at: d.at });
  }
  return out.sort((a, c) => a.at.localeCompare(c.at));
}

/** Record a person's decision on a queued hold. Release: an inbound receipt goes into normal matching. Reject: it stays held, and an exception asks for the money back. */
export function decideReview(b: Books, d: { riskId?: string; subject?: string; outcome: ReviewDecision["outcome"]; reason: string; by: string }, now = new Date()): ReviewDecision {
  const reason = String(d.reason ?? "").trim().slice(0, 300), by = String(d.by ?? "").trim().slice(0, 80);
  if (!reason) throw new Error("Give a reason for the decision");
  if (!by) throw new Error("Say who decided");
  if (d.outcome !== "released" && d.outcome !== "rejected") throw new Error("The outcome is released or rejected");
  const risk = d.riskId ? b.decisions.find((x) => x.id === d.riskId) : d.subject ? latest(b).get(d.subject) : undefined;
  if (!risk) throw new Error("No screening decision to review");
  if (decidedIds(b).has(risk.id)) throw new Error(`${risk.subject.slice(0, 12)} is already decided`);
  if (!reviewQueue(b).some((q) => q.riskId === risk.id)) throw new Error(`${risk.subject.slice(0, 12)} is not waiting for review (${risk.decision})`);
  const rec: ReviewDecision = { id: nextId(b, "rev"), riskId: risk.id, subject: risk.subject, outcome: d.outcome, reason, by, at: now.toISOString() };
  complianceOf(b).reviews.push(rec);
  if (risk.kind === "inbound") {
    if (d.outcome === "released") releaseHeld(b, risk.subject);
    else {
      // Blocked, not an exception: an exception can be allocated to an invoice, which would pay the merchant out of money still in 2160.
      const o = b.observed.find((x) => x.txHash === risk.subject)!;
      o.outcome = "blocked";
      o.rule = `rejected after review by ${by} (${reason}); return the funds to the sender. They stay in 2160 until then`;
    }
  }
  return rec;
}

/** A payout subject a person released: the next attempt may go ahead despite another "review" result. */
export const reviewCleared = (b: Books, subject: string) => complianceOf(b).reviews.some((r) => r.subject === subject && r.outcome === "released");

export interface LogLine { at: string; subject: string; kind: string; decision: string; by: string; reason: string; riskId: string }

/** Every screening decision, automatic and human, in time order. */
export function screeningLog(b: Books): LogLine[] {
  const auto: LogLine[] = b.decisions.map((d) => ({ at: d.at, subject: d.subject, kind: d.kind, decision: d.decision, by: "ArcRail rules", reason: d.reasons.join("; "), riskId: d.id }));
  const kinds = new Map(b.decisions.map((d) => [d.id, d.kind]));
  const human: LogLine[] = complianceOf(b).reviews.map((r) => ({ at: r.at, subject: r.subject, kind: kinds.get(r.riskId) ?? "", decision: r.outcome, by: r.by, reason: r.reason, riskId: r.riskId }));
  return [...auto, ...human].sort((a, c) => a.at.localeCompare(c.at));
}
