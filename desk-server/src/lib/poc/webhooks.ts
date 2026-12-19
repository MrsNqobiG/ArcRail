/**
 * Outbound webhooks, the pure part: which events a change produced, how they are signed and verified, when a failed
 * delivery is retried, and which endpoint URLs are allowed. No database, no network, no clock of its own.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { Books } from "./books.ts";
import { invoiceOut, paymentLinkOut, paymentOut, payoutOut, refundOut } from "./v1.ts";

/* ── events ── */
export const EVENT_TYPES = [
  "invoice.created", "invoice.paid", "invoice.voided",
  "payment_link.created", "payment_link.paid", "payment_link.expired",
  "payment.received", "payment.matched",
  "payout.queued", "payout.sent", "payout.settled",
  "refund.created", "refund.sent", "refund.settled",
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

/** A compact picture of the books: the state of every object that can raise an event. Small, so it is cheap to keep. */
export interface Snapshot { inv: Record<string, string>; link: Record<string, string>; pay: Record<string, string>; out: Record<string, string>; ref: Record<string, string> }

export function snapshot(b: Books): Snapshot {
  const s: Snapshot = { inv: {}, link: {}, pay: {}, out: {}, ref: {} };
  for (const d of b.sales) if (d.kind === "invoice") s.inv[d.id] = d.status;
  for (const i of b.intents) s.link[i.id] = i.status;
  for (const o of b.observed) if (o.direction === "in") s.pay[o.txHash] = o.outcome ?? "";
  for (const x of b.settlements ?? []) s.out[x.id] = x.status;
  for (const r of b.refunds ?? []) s.ref[r.id] = r.status;
  return s;
}

export interface Raised { id: string; type: EventType; data: unknown }

/** Event ids are a hash of merchant, type and object, so the same fact always has the same id and can never be raised twice. */
export const eventId = (merchantId: string, type: string, objectId: string) =>
  "evt_" + createHash("sha256").update(`${merchantId}|${type}|${objectId}`).digest("hex").slice(0, 32);

const among = (v: string | undefined, set: string[]) => v !== undefined && set.includes(v);

/** The events that took the books from `prev` to `b`. Pure. */
export function raise(merchantId: string, prev: Snapshot, b: Books): Raised[] {
  const out: Raised[] = [];
  const add = (type: EventType, objectId: string, data: unknown) => out.push({ id: eventId(merchantId, type, objectId), type, data });
  for (const d of b.sales) {
    if (d.kind !== "invoice") continue;
    const was = prev.inv[d.id];
    const obj = () => invoiceOut(d);
    if (was === undefined) add("invoice.created", d.id, obj());
    if (d.status === "paid" && was !== "paid") add("invoice.paid", d.id, obj());
    if (d.status === "void" && was !== "void") add("invoice.voided", d.id, obj());
  }
  for (const i of b.intents) {
    const was = prev.link[i.id];
    const obj = () => paymentLinkOut(i);
    if (was === undefined) add("payment_link.created", i.id, obj());
    if (among(i.status, ["paid", "overpaid"]) && !among(was, ["paid", "overpaid"])) add("payment_link.paid", i.id, obj());
    if (i.status === "expired" && was !== "expired") add("payment_link.expired", i.id, obj());
  }
  for (const o of b.observed) {
    if (o.direction !== "in") continue;
    const was = prev.pay[o.txHash];
    if (was === undefined) add("payment.received", o.txHash, paymentOut(b, o));
    if (o.outcome === "matched" && was !== "matched") add("payment.matched", o.txHash, paymentOut(b, o));
  }
  for (const x of b.settlements ?? []) {
    const was = prev.out[x.id];
    const obj = () => payoutOut(x);
    if (was === undefined) add("payout.queued", x.id, obj());
    if (among(x.status, ["sending", "settled"]) && !among(was, ["sending", "settled"])) add("payout.sent", x.id, obj());
    if (x.status === "settled" && was !== "settled") add("payout.settled", x.id, obj());
  }
  for (const r of b.refunds ?? []) {
    const was = prev.ref[r.id];
    const obj = () => refundOut(r);
    if (was === undefined) add("refund.created", r.id, obj());
    if (among(r.status, ["sending", "refunded"]) && !among(was, ["sending", "refunded"])) add("refund.sent", r.id, obj());
    if (r.status === "refunded" && was !== "refunded") add("refund.settled", r.id, obj());
  }
  return out;
}

/** The body sent to the merchant. */
export const envelope = (id: string, type: string, createdAt: string, data: unknown) => ({ id, object: "event", type, created: createdAt, data: { object: data } });

/* ── signing ── */
export const sign = (secret: string, timestamp: number, body: string) =>
  createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
/** Header value: `t=<unix seconds>,v1=<hex hmac-sha256 of "<t>.<raw body>">`. */
export const signatureHeader = (secret: string, timestamp: number, body: string) => `t=${timestamp},v1=${sign(secret, timestamp, body)}`;

/**
 * Receiver side. Rejects a bad or missing signature and any timestamp more than `toleranceSec` from now (replay).
 * Accepts several v1 values, so a secret can be rotated without a gap. Constant-time comparison.
 */
export function verifySignature(secret: string, header: string | null | undefined, body: string, opts: { toleranceSec?: number; now?: number } = {}): boolean {
  const tolerance = opts.toleranceSec ?? 300;
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  if (!header) return false;
  const parts = header.split(",").map((p) => p.trim().split("="));
  const t = Number(parts.find(([k]) => k === "t")?.[1]);
  if (!Number.isInteger(t) || Math.abs(now - t) > tolerance) return false;
  const want = Buffer.from(sign(secret, t, body), "hex");
  return parts.filter(([k]) => k === "v1").some(([, v]) => {
    const got = Buffer.from(v ?? "", "hex");
    return got.length === want.length && timingSafeEqual(got, want);
  });
}

/* ── retries ── */
export const MAX_ATTEMPTS = 10;
/** Seconds to wait after failed attempt number n (1-based): 30, 60, 120 ... capped at 6 hours. */
export const backoffSec = (attempt: number) => Math.min(30 * 2 ** Math.max(0, attempt - 1), 6 * 3600);

/* ── endpoint URLs ── */
/** True for loopback, private, link-local, CGNAT, unspecified, ULA and IPv4-mapped addresses (literal IPs only). */
export function isPrivateIp(host: string): boolean {
  if (host.includes(":")) { try { host = new URL(`http://[${host}]`).hostname.slice(1, -1); } catch { return true; } } // canonical form: ::ffff:7f00:1, 0:0:0:0:0:0:0:1 ...
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
  if (v4) { const a = Number(v4[1]), b = Number(v4[2]); return a === 10 || a === 127 || a === 0 || a >= 224 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127); }
  return host.includes(":") && /^(::|fc|fd|fe8|fe9|fea|feb|::ffff:)/.test(host);
}

/** Only https (http only to localhost when ARC_WEBHOOK_ALLOW_LOCAL=1), never a private or link-local address, no credentials. */
export function checkEndpointUrl(raw: string, allowLocal = process.env.ARC_WEBHOOK_ALLOW_LOCAL === "1"): URL {
  let u: URL;
  try { u = new URL(raw); } catch { throw new Error("The webhook URL is not a valid URL."); }
  if (u.username || u.password) throw new Error("The webhook URL must not contain a username or password.");
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const local = host === "localhost" || host === "127.0.0.1" || host === "::1";
  if (local) { if (!allowLocal) throw new Error("Webhooks cannot point at this computer."); return u; }
  if (u.protocol !== "https:") throw new Error("The webhook URL must start with https://");
  if (isPrivateIp(host) || host.endsWith(".local") || host.endsWith(".internal") || !host.includes(".")) throw new Error("The webhook URL must be a public address.");
  return u;
}
