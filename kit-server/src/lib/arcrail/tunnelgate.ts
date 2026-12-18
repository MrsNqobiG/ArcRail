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

/**
 * The browser protections the gate puts on every response, its own (401, 429, 302, 502, /healthz) and the app's.
 * The gate owns the policy: a Content-Security-Policy, X-Frame-Options or Permissions-Policy the app sends is replaced,
 * not merged, so one reviewed policy covers both apps and an app cannot loosen it by accident.
 *
 * script-src keeps 'unsafe-inline' on purpose: TanStack Start streams the router's state into every page as inline
 * <script> tags ($_TSR / $R), and hydration fails without them. They change per request, so hashes cannot replace it;
 * a per-request nonce would need each app to read it from the gate, which kit-app does not do yet.
 * Both apps load their typefaces from Google Fonts, hence the two font origins.
 */
const BASE_CSP: readonly [string, readonly string[]][] = [
  ["default-src", ["'self'"]],
  ["object-src", ["'none'"]],
  ["base-uri", ["'self'"]],
  ["form-action", ["'self'"]],
  ["frame-ancestors", ["'none'"]],
  ["img-src", ["'self'", "data:"]],
  ["style-src", ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"]],
  ["font-src", ["'self'", "https://fonts.gstatic.com"]],
  ["script-src", ["'self'", "'unsafe-inline'"]],
  ["connect-src", ["'self'"]],
];
/** Directives the environment may never widen: they are the locks against framing, plugins and base/form hijacking. */
const LOCKED = new Set(["frame-ancestors", "object-src", "base-uri", "form-action", "default-src"]);
const DIRECTIVE = /^[a-z]+(-[a-z]+)*-src$/;
/** An exact https/wss origin (optionally *.subdomain, port and path). No keywords, no bare schemes, no wildcards alone. */
const SOURCE = /^(https|wss):\/\/(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+(:\d{1,5})?(\/[A-Za-z0-9._~/-]*)?$/;

/**
 * The gate's CSP, plus extra sources per directive from `ARC_CSP_EXTRA`, e.g.
 * "frame-src https://onramp-sandbox.arc.io; connect-src https://rpc.testnet.arc.network".
 * Throws on anything it does not understand, so a mistyped setting stops the gate at start-up instead of shipping.
 */
export function cspPolicy(extra: string | undefined): string {
  const policy = new Map(BASE_CSP.map(([d, s]) => [d, [...s]]));
  for (const part of (extra ?? "").split(";").map((p) => p.trim()).filter(Boolean)) {
    const [name, ...sources] = part.split(/\s+/);
    if (!name || !DIRECTIVE.test(name) || LOCKED.has(name)) throw new Error(`ARC_CSP_EXTRA: "${name}" cannot be extended.`);
    if (sources.length === 0) throw new Error(`ARC_CSP_EXTRA: "${name}" names no sources.`);
    const bad = sources.find((s) => !SOURCE.test(s));
    if (bad) throw new Error(`ARC_CSP_EXTRA: "${bad}" is not an https:// or wss:// origin.`);
    // A directive the base leaves out falls back to default-src 'self'; keep 'self' when it is added.
    const list = policy.get(name) ?? ["'self'"];
    for (const s of sources) if (!list.includes(s)) list.push(s);
    policy.set(name, list);
  }
  return [...policy].map(([d, s]) => `${d} ${s.join(" ")}`).join("; ");
}

const PERMISSIONS = ["camera", "microphone", "geolocation", "payment", "usb"] as const;
const ALLOWLIST = /^\((self|"https:\/\/[a-z0-9.-]+(:\d{1,5})?")( "https:\/\/[a-z0-9.-]+(:\d{1,5})?")*\)$/;
/**
 * Camera, microphone, location, payment and USB are off for every page and frame. `ARC_PERMISSIONS_EXTRA` may open one
 * of those five to self and named https origins, e.g. payment=(self "https://onramp-sandbox.arc.io"), if an embedded
 * widget needs it. Comma-separated; anything else throws.
 */
export function permissionsPolicy(extra: string | undefined): string {
  const allow = new Map<string, string>(PERMISSIONS.map((p) => [p, "()"]));
  for (const part of (extra ?? "").split(",").map((p) => p.trim()).filter(Boolean)) {
    const eq = part.indexOf("=");
    const name = part.slice(0, eq);
    const list = part.slice(eq + 1);
    if (eq < 1 || !allow.has(name) || !ALLOWLIST.test(list)) throw new Error(`ARC_PERMISSIONS_EXTRA: "${part}" is not allowed.`);
    allow.set(name, list);
  }
  return [...allow].map(([p, l]) => `${p}=${l}`).join(", ");
}

export type HeaderBag = Record<string, string | string[] | number | undefined>;
const OWNED = ["strict-transport-security", "x-content-type-options", "referrer-policy", "x-frame-options", "permissions-policy", "cross-origin-opener-policy", "content-security-policy"];

/**
 * A copy of `headers` with the gate's protections set (replacing any the app sent, in any letter case), and
 * Cache-Control: no-store on 401, 302, 429 and every /api/ response. Other responses keep their own caching.
 */
export function secureHeaders(headers: HeaderBag, at: { path: string; status: number; csp?: string; permissions?: string }): HeaderBag {
  const noStore = at.status === 401 || at.status === 302 || at.status === 429 || at.path.startsWith("/api/");
  const out: HeaderBag = {};
  for (const [k, v] of Object.entries(headers)) {
    const lk = k.toLowerCase();
    if (OWNED.includes(lk) || (noStore && lk === "cache-control")) continue;
    out[k] = v;
  }
  out["strict-transport-security"] = "max-age=63072000; includeSubDomains";
  out["x-content-type-options"] = "nosniff";
  out["referrer-policy"] = "no-referrer";
  out["x-frame-options"] = "DENY";
  out["permissions-policy"] = at.permissions ?? permissionsPolicy(undefined);
  out["cross-origin-opener-policy"] = "same-origin";
  out["content-security-policy"] = at.csp ?? cspPolicy(undefined);
  if (noStore) out["cache-control"] = "no-store";
  return out;
}
