/**
 * Resolving a payout left "sending" by a cut-off request: read the engine's sealed journal for its request id.
 * Pure: takes the journal text. Never decides to send again on its own.
 */
import { readChain } from "../arcrail/journal.ts";

export interface JournalRecord { status: string; txHash: string; gasUsdc?: string }

/** The last journal line for a request id (each stage of a send appends a line), or null when the engine never signed it. */
export function journalRecord(text: string, requestId: string): JournalRecord | null {
  if (!text) return null;
  const { bodies } = readChain<{ id: string; status: string; txHash: string; gasUsdc?: string | null }>(text);
  const last = bodies.filter((b) => b.id === requestId).at(-1);
  if (!last) return null;
  return typeof last.gasUsdc === "string" ? { status: last.status, txHash: last.txHash, gasUsdc: last.gasUsdc } : { status: last.status, txHash: last.txHash };
}

export type EngineOutcome =
  | { kind: "settled"; txHash: string }
  | { kind: "failed"; reason: string }
  | { kind: "in_flight"; txHash: string }
  | { kind: "unknown" };

/** settled: record it. failed: back to queued with a fresh attempt id. in_flight / unknown: leave it sending; chain sync settles it. */
export function engineOutcome(rec: JournalRecord | null): EngineOutcome {
  if (!rec) return { kind: "unknown" };
  if (rec.status === "success") return { kind: "settled", txHash: rec.txHash };
  if (rec.status === "reverted" || rec.status === "dropped") return { kind: "failed", reason: `The payout transfer ended ${rec.status}. It will be sent again with a new attempt id.` };
  return { kind: "in_flight", txHash: rec.txHash };
}
