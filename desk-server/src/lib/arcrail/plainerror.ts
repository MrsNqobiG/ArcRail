/**
 * Errors in plain words. Pure.
 *
 * viem's messages carry the operator URL, the full request body and its own version. None of
 * that may reach a person or an API response: callers show plainError(e) and keep the detail in
 * the server log (logDetail). The scrub of 32-byte hex (a possible key) applies to both.
 */

export const UNREADABLE = "Arc testnet could not be read right now.";
export const BUSY = "Arc testnet is busy (rate limited). Trying another operator…";
const BUSY_FINAL = "Arc testnet is busy (rate limited). Try again in a minute.";

/** Every operator failed or is cooling down. */
export class ArcUnavailableError extends Error {
  constructor(cause?: unknown) {
    super(`${UNREADABLE} Every operator failed or is cooling down.`);
    this.name = "ArcUnavailableError";
    this.cause = cause;
  }
}

type Errorish = {
  name?: string;
  message?: string;
  shortMessage?: string;
  status?: number;
  code?: number;
  headers?: { get?: (k: string) => string | null };
  cause?: unknown;
};

/** The error and every cause beneath it. */
function chain(e: unknown): Errorish[] {
  const out: Errorish[] = [];
  let cur: unknown = e;
  for (let i = 0; cur && typeof cur === "object" && i < 8; i++) {
    out.push(cur as Errorish);
    cur = (cur as Errorish).cause;
  }
  return out;
}

const TRANSIENT_TEXT =
  /rate limit|exceeds defined limit|too many requests|took too long|timed out|fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|network error/i;

function retryAfterMs(e: Errorish): number | undefined {
  const v = e.headers?.get?.("retry-after");
  if (!v) return undefined;
  const s = Number(v);
  if (Number.isFinite(s) && s >= 0) return Math.round(s * 1000);
  const at = Date.parse(v);
  return Number.isNaN(at) ? undefined : Math.max(0, at - Date.now());
}

/**
 * The operator is busy or unreachable (429, 5xx, timeout, connection failure, rate-limit code):
 * try another one. null means the operator answered, even if the answer is an error (a revert).
 */
export function transientFailure(e: unknown): { retryAfterMs?: number } | null {
  for (const x of chain(e)) {
    if (x.name === "TimeoutError" || x.name === "AbortError") return {};
    if (typeof x.status === "number" && (x.status === 429 || x.status >= 500)) {
      return { retryAfterMs: retryAfterMs(x) };
    }
    if (x.code === -32005 || x.code === 429) return {};
    if (TRANSIENT_TEXT.test(`${x.shortMessage ?? ""} ${x.message ?? ""}`)) return {};
  }
  return null;
}

/** The operator will not serve a log range this wide: ask another, or ask for less. */
export function isRangeLimit(e: unknown): boolean {
  return chain(e).some((x) =>
    /ranges? over \d+ blocks|block range|range (is )?too (large|wide)|query returned more than|limit exceeded for range/i.test(
      `${x.shortMessage ?? ""} ${x.message ?? ""}`,
    ),
  );
}

/**
 * Text safe to show: the first paragraph only, with any URL, request body, details or version
 * line removed, and 32-byte hex redacted. Never truncated here; callers choose a length.
 */
export function sanitize(text: string): string {
  const firstPart = text.split(/\n\s*\n/)[0] ?? "";
  return firstPart
    .split("\n")
    .filter(
      (l) =>
        !/^\s*(URL|Request body|Details|Version|Raw Call Arguments|Contract Call|Docs)\s*:/i.test(
          l,
        ),
    )
    .join(" ")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/0x[0-9a-fA-F]{64}\b/g, "0x[redacted]")
    .replace(/\{[^{}]*"method"[^{}]*\}/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** One plain sentence for a person. */
export function plainError(e: unknown, fallback = "Something went wrong."): string {
  const all = chain(e);
  if (all.some((x) => x.name === "ArcUnavailableError")) return UNREADABLE;
  if (transientFailure(e)) return BUSY_FINAL;
  const top = all[0];
  const text = sanitize(top?.shortMessage || top?.message || "");
  return text || fallback;
}

/** The full detail, for the server log only (32-byte hex still redacted). */
export function logDetail(where: string, e: unknown): void {
  const msg = chain(e)
    .map((x) => `${x.name ?? "Error"}: ${x.message ?? ""}`)
    .join(" <- ")
    .replace(/0x[0-9a-fA-F]{64}\b/g, "0x[redacted]");
  console.warn(`[arcrail] ${where}: ${msg.slice(0, 2000)}`);
}
