/**
 * The compliance controls' own state, kept on the books under `compliance` (optional: books written before it have none).
 * Pure. Controls in place; legal review required. Nothing here is a claim that the product is compliant or approved.
 */
import type { Books } from "../books.ts";

/** How long records are kept, and what erasing a contact does while its records must still be kept. */
export interface Retention {
  /** Transaction evidence: years after the transaction. Never below MIN_RECORD_YEARS. */
  recordsYears: number;
  /** "anonymise": strip the person's details now and keep the transaction evidence. "hold": refuse while evidence is under retention. */
  erasure: "anonymise" | "hold";
}

/**
 * Travel-rule readiness (FIC Directive 9). Directive 9 covers transfers of any value above zero; below the threshold
 * a reduced set of details is enough and need not be verified. Recorded and warned about; not enforced on testnet.
 */
export interface TravelSettings {
  /** Rand amount at or above which the full originator details (identity number, address) are required. */
  thresholdZar: string;
}

export interface Party { name: string; wallet: string; /** Account number or unique transaction reference. */ account?: string }
/** Originator and beneficiary details saved for one outbound transfer (by evidence record id). */
export interface TravelRecord { id: string; subject: string; at: string; originator?: Party; beneficiary?: Party }

/** A person's decision on a screening hold, linked to the automatic decision it answers. */
export interface ReviewDecision {
  id: string; riskId: string; subject: string; outcome: "released" | "rejected"; reason: string; by: string; at: string;
}

/** A data-subject erasure. Holds no personal information: only which fields were cleared. */
export interface Erasure { id: string; contactId: string; at: string; fields: string[]; mode: "anonymise"; keptEvidence: number }

export interface ComplianceState {
  retention: Retention;
  travel: TravelSettings;
  travelRecords: TravelRecord[];
  reviews: ReviewDecision[];
  erasures: Erasure[];
}

/** FIC Act s23: records kept for at least five years. The setting can lengthen it, never shorten it. */
export const MIN_RECORD_YEARS = 5;
export const MAX_RECORD_YEARS = 10;
/** FIC Directive 9 paras 4.5-4.6: below R5,000 the reduced details apply (see docs/COMPLIANCE.md). */
export const DEFAULT_TRAVEL_THRESHOLD_ZAR = "5000";

export const defaultCompliance = (): ComplianceState => ({
  retention: { recordsYears: MIN_RECORD_YEARS, erasure: "anonymise" },
  travel: { thresholdZar: DEFAULT_TRAVEL_THRESHOLD_ZAR },
  travelRecords: [],
  reviews: [],
  erasures: [],
});

/** The books' compliance state, created with defaults the first time it is needed. */
export function complianceOf(b: Books): ComplianceState {
  const c = (b.compliance ??= defaultCompliance());
  c.retention ??= defaultCompliance().retention;
  c.travel ??= defaultCompliance().travel;
  c.travelRecords ??= [];
  c.reviews ??= [];
  c.erasures ??= [];
  return c;
}

/** Add whole years to an ISO date or timestamp, returning a YYYY-MM-DD date. */
export function addYears(iso: string, years: number): string {
  const d = new Date(iso.length === 10 ? `${iso}T00:00:00Z` : iso);
  d.setUTCFullYear(d.getUTCFullYear() + years);
  return d.toISOString().slice(0, 10);
}
