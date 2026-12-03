/**
 * The private test link's gate. Pure: decides from the path and the Cookie header.
 * The link carries ?key=<secret>; the first visit swaps it for an http-only cookie (SameSite=Lax, so a link clicked in email or chat works; POSTs are still held to the same-origin check) and drops it from the address.
 */
import { timingSafeEqual } from "node:crypto";

export type GateResult = { kind: "pass" } | { kind: "deny" } | { kind: "redirect"; location: string; cookie: string };
const COOKIE = "arc_link";
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function gate(key: string, pathAndQuery: string, cookieHeader: string | undefined, maxAgeSeconds = 7 * 24 * 3600): GateResult {
  if (key.length < 32) throw new Error("The link key must be at least 32 characters.");
  const url = new URL(pathAndQuery, "http://gate.invalid");
  const given = url.searchParams.get("key");
  if (given !== null) {
    if (!same(given, key)) return { kind: "deny" };
    url.searchParams.delete("key");
    return { kind: "redirect", location: url.pathname + url.search, cookie: `${COOKIE}=${key}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}` };
  }
  const c = (cookieHeader ?? "").split(";").map((p) => p.trim()).find((p) => p.startsWith(`${COOKIE}=`));
  return c && same(c.slice(COOKIE.length + 1), key) ? { kind: "pass" } : { kind: "deny" };
}

const ID = "[A-Za-z0-9_-]{1,64}";
/**
 * What a customer may open without the test key: their pay page (both apps), the shared invoice page, the read-only data
 * those pages fetch, and the page's own files. Every action that moves money and the whole merchant app still need the key.
 */
const PUBLIC: readonly [string, RegExp][] = [
  ["GET", new RegExp(`^/pay/${ID}$`)],
  ["GET", /^\/i\/[A-Za-z0-9_-]{16,64}$/], // the invoice's random share token, never its number
  ["GET", /^\/api\/poc\/intent\/pi_\d{5,}\?s=[a-z0-9]{24}$/], // only with the link's secret, which the app checks
  ["GET", /^\/api\/poc\/public-invoice\/[A-Za-z0-9_-]{16,64}$/],
  ["POST", /^\/api\/requestView$/], // kit-app: the request's own secret is checked by the app
  ["GET", /^\/assets\/[A-Za-z0-9._-]+$/],
  ["GET", /^\/(favicon\.svg|og\.jpg)$/], // /healthz is answered by the gate itself (scripts/test-link.ts), never the app
];
export function publicPath(method: string, pathAndQuery: string): boolean {
  const u = new URL(pathAndQuery, "http://gate.invalid");
  if (u.pathname !== pathAndQuery.split("?")[0]) return false; // refuse anything the URL parser had to normalise (../, //)
  const withQuery = u.pathname + u.search;
  // A rule that names a query (its pattern contains an escaped "?") is matched against path and query together.
  return PUBLIC.some(([m, re]) => m === method.toUpperCase() && (re.source.includes("\\?") ? re.test(withQuery) : re.test(u.pathname)));
}

/**
 * The visitor's address for rate limiting. Behind Render (or a tunnel) the proxy appends the address it saw as the
 * right-most X-Forwarded-For entry; earlier entries come from the client and can be forged, so they are ignored.
 * IPv6 is grouped by /64, since one visitor usually holds a whole /64.
 */
export function clientAddress(forwardedFor: string | undefined, socketAddress: string | undefined): string {
  const last = (forwardedFor ?? "").split(",").map((x) => x.trim()).filter(Boolean).at(-1) ?? socketAddress ?? "?";
  if (last.includes(":") && !last.includes(".")) {
    const parts = last.split("::")[0]!.split(":").concat(Array(4).fill("0")).slice(0, 4);
    return `${parts.join(":")}::/64`;
  }
  return last;
}

/** Per-address request budget for the public paths, so an open pay page cannot be used to flood Arc's nodes. */
export class RateWindow {
  private hits = new Map<string, { start: number; n: number }>();
  private readonly max: number;
  private readonly windowMs: number;
  private readonly maxKeys: number;
  private readonly overflowMax: number;
  private overflow = { start: 0, n: 0 };
  /** `overflowMax`: what all newcomers share while the table is full of live visitors (none are locked out, none reset). */
  constructor(max: number, windowMs: number, maxKeys = 10_000, overflowMax = max * 50) {
    this.max = max;
    this.windowMs = windowMs;
    this.maxKeys = maxKeys;
    this.overflowMax = overflowMax;
  }
  allow(who: string, now = Date.now()): boolean {
    const h = this.hits.get(who);
    if (h && now - h.start <= this.windowMs) {
      h.n += 1;
      return h.n <= this.max;
    }
    if (!h && this.hits.size >= this.maxKeys) {
      for (const [k, v] of this.hits) if (now - v.start > this.windowMs) this.hits.delete(k); // sweep expired only
      if (this.hits.size >= this.maxKeys) {
        // Still full of live visitors: newcomers share one overflow allowance. Nobody is reset, nobody locked out for long.
        if (now - this.overflow.start > this.windowMs) this.overflow = { start: now, n: 0 };
        this.overflow.n += 1;
        return this.overflow.n <= this.overflowMax;
      }
    }
    this.hits.set(who, { start: now, n: 1 });
    return true;
  }
}
