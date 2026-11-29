/**
 * Webhooks in the database: endpoints, scanning the books for new events, the outbox, delivery with retries,
 * the delivery log and resend. Every query names the merchant, so one merchant never reaches another's endpoints,
 * events or deliveries.
 */
import { randomBytes } from "node:crypto";
import { lookup } from "node:dns/promises";
import type { Books } from "../poc/books.ts";
import { EVENT_TYPES, MAX_ATTEMPTS, backoffSec, checkEndpointUrl, isPrivateIp, envelope, raise, signatureHeader, snapshot, type Snapshot } from "../poc/webhooks.ts";
import type { Db } from "./db.server.ts";

class BlockedError extends Error {}
const rid = (p: string) => `${p}_${randomBytes(8).toString("hex")}`;

export interface Endpoint { id: string; url: string; events: string[]; active: boolean; created_at: string }
const ENDPOINT_COLS = "id, url, events, active, created_at";

/** The signing secret is returned here once. It is also kept (it is needed to sign) but never listed. */
export async function createEndpoint(db: Db, merchantId: string, url: string, events: string[] = []): Promise<Endpoint & { secret: string }> {
  const u = checkEndpointUrl(url).toString();
  for (const e of events) if (!(EVENT_TYPES as readonly string[]).includes(e)) throw new Error(`Unknown event type: ${e}`);
  const id = rid("we");
  const secret = `whsec_${randomBytes(24).toString("base64url")}`;
  const r = await db.query<Endpoint>(`INSERT INTO webhook_endpoints (id, merchant_id, url, secret, events) VALUES ($1, $2, $3, $4, $5) RETURNING ${ENDPOINT_COLS}`, [id, merchantId, u, secret, events]);
  return { ...r.rows[0]!, secret };
}
export const listEndpoints = async (db: Db, merchantId: string) =>
  (await db.query<Endpoint>(`SELECT ${ENDPOINT_COLS} FROM webhook_endpoints WHERE merchant_id = $1 ORDER BY created_at, id`, [merchantId])).rows;
export async function disableEndpoint(db: Db, merchantId: string, id: string): Promise<Endpoint | null> {
  return (await db.query<Endpoint>(`UPDATE webhook_endpoints SET active = false WHERE merchant_id = $1 AND id = $2 RETURNING ${ENDPOINT_COLS}`, [merchantId, id])).rows[0] ?? null;
}

/**
 * Raise the events the books now show and queue their deliveries. `before` is the snapshot taken before the change that
 * just ran; it is used only the first time for a merchant. After that the stored snapshot decides, so a scan that
 * failed is made good by the next one, and nothing is raised twice (event ids are stable and unique).
 */
export async function scanEvents(db: Db, merchantId: string, books: Books, before: Snapshot | null, now = new Date()): Promise<number> {
  return db.tx(async (q) => {
    await q.query("INSERT INTO webhook_state (merchant_id, snapshot) VALUES ($1, $2::jsonb) ON CONFLICT DO NOTHING", [merchantId, JSON.stringify(before ?? snapshot(books))]);
    const prev = (await q.query<{ snapshot: Snapshot }>("SELECT snapshot FROM webhook_state WHERE merchant_id = $1 FOR UPDATE", [merchantId])).rows[0]!.snapshot;
    const events = raise(merchantId, prev, books);
    const endpoints = events.length ? (await q.query<{ id: string; events: string[] }>("SELECT id, events FROM webhook_endpoints WHERE merchant_id = $1 AND active", [merchantId])).rows : [];
    let n = 0;
    for (const e of events) {
      const made = await q.query("INSERT INTO webhook_events (id, merchant_id, type, payload, created_at) VALUES ($1, $2, $3, $4::jsonb, $5::timestamptz) ON CONFLICT DO NOTHING", [e.id, merchantId, e.type, JSON.stringify(envelope(e.id, e.type, now.toISOString(), e.data)), now.toISOString()]);
      if (!made.rowCount) continue;
      n++;
      for (const ep of endpoints) {
        if (ep.events.length && !ep.events.includes(e.type)) continue;
        await q.query("INSERT INTO webhook_deliveries (id, merchant_id, event_id, endpoint_id, status, next_attempt_at) VALUES ($1, $2, $3, $4, 'pending', $5::timestamptz) ON CONFLICT DO NOTHING", [rid("wd"), merchantId, e.id, ep.id, now.toISOString()]);
      }
    }
    await q.query("UPDATE webhook_state SET snapshot = $2::jsonb, updated_at = $3::timestamptz WHERE merchant_id = $1", [merchantId, JSON.stringify(snapshot(books)), now.toISOString()]);
    return n;
  });
}

/* ── delivery ── */
export interface DeliverOptions { fetchFn?: typeof fetch; now?: Date; limit?: number; timeoutMs?: number; /** resolve a hostname to addresses; defaults to real DNS (skipped when a test injects fetchFn) */ resolve?: (host: string) => Promise<string[]> }
interface Claimed { id: string; attempts: number; url: string; secret: string; active: boolean; payload: unknown; event_id: string; merchant_id: string }

/** Deliver what is due: claim a batch (a short lease, so another instance skips it), send outside any transaction, record the result. */
export async function deliverDue(db: Db, opts: DeliverOptions = {}): Promise<{ delivered: number; failed: number; retrying: number }> {
  const fetchFn = opts.fetchFn ?? fetch;
  const now = opts.now ?? new Date();
  const resolve = opts.resolve ?? (opts.fetchFn ? null : async (h: string) => (await lookup(h, { all: true })).map((a) => a.address));
  const claimed = await db.tx(async (q) => {
    const ids = (await q.query<{ id: string }>("SELECT id FROM webhook_deliveries WHERE status = 'pending' AND next_attempt_at <= $1::timestamptz ORDER BY next_attempt_at LIMIT $2 FOR UPDATE SKIP LOCKED", [now.toISOString(), opts.limit ?? 10])).rows.map((r) => r.id);
    const out: Claimed[] = [];
    for (const id of ids) {
      await q.query("UPDATE webhook_deliveries SET attempts = attempts + 1, next_attempt_at = $2::timestamptz + interval '2 minutes' WHERE id = $1", [id, now.toISOString()]);
      out.push((await q.query<Claimed>(
        `SELECT d.id, d.attempts, d.event_id, d.merchant_id, e.url, e.secret, e.active, v.payload
           FROM webhook_deliveries d JOIN webhook_endpoints e ON e.id = d.endpoint_id AND e.merchant_id = d.merchant_id
           JOIN webhook_events v ON v.id = d.event_id AND v.merchant_id = d.merchant_id WHERE d.id = $1`, [id])).rows[0]!);
    }
    return out;
  });
  const res = { delivered: 0, failed: 0, retrying: 0 };
  for (const c of claimed) {
    const body = JSON.stringify(c.payload);
    const t = Math.floor(now.getTime() / 1000);
    const started = Date.now();
    let code: number | null = null;
    let error: string | null = null;
    if (!c.active) error = "endpoint disabled";
    else {
      try {
        const host = checkEndpointUrl(c.url).hostname.replace(/^\[|\]$/g, "");
        if (resolve) for (const ip of await resolve(host)) if (isPrivateIp(ip)) throw new BlockedError(); // a public name that points inside is refused
        const r = await fetchFn(c.url, {
          method: "POST", redirect: "manual", signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
          headers: { "content-type": "application/json", "user-agent": "ArcRail-Webhooks/1", "arcrail-event-id": c.event_id, "arcrail-signature": signatureHeader(c.secret, t, body) },
          body,
        });
        code = r.status;
        if (r.status < 200 || r.status >= 300) error = `HTTP ${r.status}`;
      } catch (e) { error = e instanceof BlockedError ? "address not allowed" : e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError") ? "timeout" : "connection failed"; } // generic categories only: raw network errors would let a merchant probe internal hosts
    }
    const ok = error === null;
    const dead = !ok && (!c.active || c.attempts >= MAX_ATTEMPTS);
    await db.tx(async (q) => {
      await q.query("INSERT INTO webhook_attempts (id, delivery_id, merchant_id, attempt, at, status_code, error, duration_ms) VALUES ($1, $2, $3, $4, $5::timestamptz, $6, $7, $8)", [rid("wa"), c.id, c.merchant_id, c.attempts, now.toISOString(), code, error, Date.now() - started]);
      if (ok) await q.query("UPDATE webhook_deliveries SET status = 'delivered', delivered_at = $2::timestamptz, last_status = $3, last_error = NULL WHERE id = $1", [c.id, now.toISOString(), code]);
      else if (dead) await q.query("UPDATE webhook_deliveries SET status = 'failed', last_status = $2, last_error = $3 WHERE id = $1", [c.id, code, error]);
      else await q.query("UPDATE webhook_deliveries SET status = 'pending', next_attempt_at = $2::timestamptz, last_status = $3, last_error = $4 WHERE id = $1", [c.id, new Date(now.getTime() + backoffSec(c.attempts) * 1000).toISOString(), code, error]);
    });
    if (ok) res.delivered++; else if (dead) res.failed++; else res.retrying++;
  }
  return res;
}

/* ── log and resend ── */
export interface DeliveryRow { id: string; event_id: string; endpoint_id: string; status: string; attempts: number; next_attempt_at: string; last_status: number | null; last_error: string | null; delivered_at: string | null; created_at: string; event_type: string }
const DELIVERY_SQL = `SELECT d.id, d.event_id, d.endpoint_id, d.status, d.attempts, d.next_attempt_at, d.last_status, d.last_error, d.delivered_at, d.created_at, v.type AS event_type
  FROM webhook_deliveries d JOIN webhook_events v ON v.id = d.event_id AND v.merchant_id = d.merchant_id`;
export const listDeliveries = async (db: Db, merchantId: string) =>
  (await db.query<DeliveryRow>(`${DELIVERY_SQL} WHERE d.merchant_id = $1 ORDER BY d.created_at, d.id`, [merchantId])).rows;
export async function getDelivery(db: Db, merchantId: string, id: string) {
  const d = (await db.query<DeliveryRow>(`${DELIVERY_SQL} WHERE d.merchant_id = $1 AND d.id = $2`, [merchantId, id])).rows[0];
  if (!d) return null;
  const attempts = (await db.query("SELECT attempt, at, status_code, error, duration_ms FROM webhook_attempts WHERE merchant_id = $1 AND delivery_id = $2 ORDER BY attempt, at", [merchantId, id])).rows;
  return { ...d, log: attempts };
}
export const listEvents = async (db: Db, merchantId: string) =>
  (await db.query<{ id: string; type: string; payload: unknown; created_at: string }>("SELECT id, type, payload, created_at FROM webhook_events WHERE merchant_id = $1 ORDER BY created_at, id", [merchantId])).rows;

/** Queue a delivery again, now, with a fresh attempt count. The event, its id and its body are unchanged. The attempt log is kept. */
export async function resendDelivery(db: Db, merchantId: string, id: string, now = new Date()): Promise<boolean> {
  const r = await db.query("UPDATE webhook_deliveries SET status = 'pending', attempts = 0, next_attempt_at = $3::timestamptz, last_error = NULL WHERE merchant_id = $1 AND id = $2", [merchantId, id, now.toISOString()]);
  return r.rowCount === 1;
}

/** The background worker: every few seconds, deliver what is due. */
export function startWebhookWorker(db: Db, onError: (e: unknown) => void = () => undefined, everyMs = 5000): () => void {
  let busy = false;
  const t = setInterval(() => {
    if (busy) return;
    busy = true;
    deliverDue(db).catch(onError).finally(() => { busy = false; });
  }, everyMs);
  t.unref();
  return () => clearInterval(t);
}
