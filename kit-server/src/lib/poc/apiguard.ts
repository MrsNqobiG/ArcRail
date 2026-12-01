/**
 * Input and idempotency rules for /api/poc actions. Pure: no store, no key, no network.
 */
import { sanitize } from "../arcrail/plainerror.ts";
import type { RiskRules } from "./books.ts";

/**
 * One engine request id per subject and amount already paid. A retry after a lost response reuses it,
 * so the engine replays the settled transfer instead of signing a second one.
 */
export function payRequestId(subjectId: string, paidWei: bigint, attempt: number): string {
  const base = `poc-${subjectId.slice(0, 40)}-${paidWei.toString().slice(0, 30)}`;
  return attempt > 0 ? `${base}-r${attempt}` : base;
}

/** The engine refuses to reuse an id whose transfer ended dropped or reverted; only then is a fresh attempt right. */
export function needsNewAttempt(r: { ok: boolean; code?: string; replay?: boolean }): boolean {
  return !r.ok && r.replay === true && (r.code === "DROPPED" || r.code === "REVERTED");
}

const MAX_WEI = 10n ** 30n; // a trillion USDC: anything larger is a typo
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function wei(v: unknown, key: string): string {
  if (typeof v !== "string" || !/^\d{1,31}$/.test(v) || BigInt(v) > MAX_WEI) throw new Error(`${key} must be a whole number of wei`);
  return BigInt(v).toString();
}
function int(v: unknown, key: string, lo: number, hi: number): number {
  if (typeof v !== "number" || !Number.isInteger(v) || v < lo || v > hi) throw new Error(`${key} must be a whole number from ${lo} to ${hi}`);
  return v;
}
function addresses(v: unknown, key: string): string[] {
  if (!Array.isArray(v) || v.length > 500 || !v.every((a) => typeof a === "string" && ADDRESS.test(a))) throw new Error(`${key} must be a list of at most 500 addresses`);
  return v.map((a: string) => a.toLowerCase());
}

/** Merge a risk.update body into the current rules, refusing unknown keys and odd values. */
export function riskUpdate(current: RiskRules, input: unknown): RiskRules {
  if (!isObj(input)) throw new Error("Risk rules must be an object");
  const next: RiskRules = { ...current, weights: { ...current.weights } };
  for (const [k, v] of Object.entries(input)) {
    switch (k) {
      case "blocklist": next.blocklist = addresses(v, k); break;
      case "payoutAllowlist": next.payoutAllowlist = addresses(v, k); break;
      case "reviewAbove": next.reviewAbove = wei(v, k); break;
      case "blockAbove": next.blockAbove = wei(v, k); break;
      case "velocityCount": next.velocityCount = int(v, k, 1, 1000); break;
      case "velocityWindowSec": next.velocityWindowSec = int(v, k, 60, 86400); break;
      case "weights": {
        if (!isObj(v)) throw new Error("weights must be an object");
        for (const [wk, wv] of Object.entries(v)) {
          if (!(wk in next.weights)) throw new Error(`Unknown weight ${wk}`);
          next.weights[wk as keyof RiskRules["weights"]] = int(wv, `weights.${wk}`, 0, 100);
        }
        break;
      }
      default: throw new Error(`Unknown risk rule ${k}`);
    }
  }
  if (BigInt(next.reviewAbove) > BigInt(next.blockAbove)) throw new Error("reviewAbove must not be above blockAbove");
  return next;
}

/** Error text can echo a key or other 32-byte secret. Same rule as the desk's engine. */
export function scrub(msg: string): string {
  // Same rule as the desk's engine: plain words only, no operator URL, request body or version.
  return sanitize(msg).slice(0, 300);
}
