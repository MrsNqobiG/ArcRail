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
  ["GET", /^\/api\/poc\/intent\/pi_\d{5,}-[a-z0-9]{12}$/], // only unguessable request ids; old sequential ids need the key
  ["GET", /^\/api\/poc\/public-invoice\/[A-Za-z0-9_-]{16,64}$/],
  ["POST", /^\/api\/requestView$/], // kit-app: the request's own secret is checked by the app
  ["GET", /^\/assets\/[A-Za-z0-9._-]+$/],
  ["GET", /^\/(favicon\.svg|og\.jpg|healthz)$/],
];
export function publicPath(method: string, pathAndQuery: string): boolean {
  const path = new URL(pathAndQuery, "http://gate.invalid").pathname;
  if (path !== pathAndQuery.split("?")[0]) return false; // refuse anything the URL parser had to normalise (../, //)
  return PUBLIC.some(([m, re]) => m === method.toUpperCase() && re.test(path));
}

/** Per-address request budget for the public paths, so an open pay page cannot be used to flood Arc's nodes. */
export class RateWindow {
  private hits = new Map<string, { start: number; n: number }>();
  private readonly max: number;
  private readonly windowMs: number;
  constructor(max: number, windowMs: number) {
    this.max = max;
    this.windowMs = windowMs;
  }
  allow(who: string, now = Date.now()): boolean {
    const h = this.hits.get(who);
    if (!h || now - h.start > this.windowMs) {
      if (this.hits.size > 10_000) this.hits.clear(); // bounded memory
      this.hits.set(who, { start: now, n: 1 });
      return true;
    }
    h.n += 1;
    return h.n <= this.max;
  }
}
