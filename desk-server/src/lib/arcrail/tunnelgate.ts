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
