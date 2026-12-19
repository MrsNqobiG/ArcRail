/**
 * Webhook sender that cannot be rebound. The hostname is resolved ONCE per connection, every address is checked, and the
 * socket connects only to that vetted address (no second lookup), while the request keeps its own Host header and TLS
 * server name. Redirects are never followed. Used by webhook delivery; a test can inject the resolver.
 */
import { lookup as dnsLookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import { isPrivateIp } from "./webhooks.ts";

export class BlockedError extends Error {
  code = "ARC_BLOCKED";
  constructor() { super("address not allowed"); }
}
export type Resolver = (host: string) => Promise<string[]>;
export const dnsResolver: Resolver = async (h) => (await dnsLookup(h, { all: true })).map((a) => a.address);

/** A `lookup` for http(s).request: resolve once, refuse if ANY address is private, hand the socket only vetted addresses. */
export function makePinnedLookup(resolve: Resolver) {
  return (host: string, opts: { all?: boolean } | number | undefined, cb: (err: Error | null, a?: unknown, f?: number) => void) => {
    const all = typeof opts === "object" && opts?.all === true;
    resolve(host).then((ips) => {
      if (!ips.length || ips.some(isPrivateIp)) return cb(new BlockedError());
      const list = ips.map((address) => ({ address, family: isIP(address) === 6 ? 6 : 4 }));
      if (all) cb(null, list);
      else cb(null, list[0]!.address, list[0]!.family);
    }, (e: Error) => cb(e));
  };
}

/** fetch-shaped (POST with a string body, returns { status }), pinned and redirect-free. */
export function pinnedFetch(resolve: Resolver = dnsResolver): typeof fetch {
  return (async (input: string, init: { method?: string; body?: unknown; signal?: AbortSignal | null; headers: Record<string, string> }) => new Promise((ok, fail) => {
    const u = new URL(String(input));
    const body = String(init.body ?? "");
    const lib = u.protocol === "https:" ? https : http;
    const req = lib.request(u, {
      method: init.method ?? "POST", signal: init.signal ?? undefined, lookup: makePinnedLookup(resolve) as never,
      headers: { ...init.headers, "content-length": String(Buffer.byteLength(body)) },
    }, (res) => { res.resume(); ok({ status: res.statusCode ?? 0 }); });
    req.on("error", fail);
    req.end(body);
  })) as unknown as typeof fetch;
}
