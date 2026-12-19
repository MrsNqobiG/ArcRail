/**
 * Merchant API v1 over HTTP: /api/v1/... Bearer-key auth (per merchant), JSON in and out, one error shape,
 * cursor pagination, Idempotency-Key on every POST. Every read and write goes through the authenticated merchant's own
 * books handle, so a key can never reach another merchant's data. Needs DATABASE_URL (keys and idempotency live there).
 */
import type { Db } from "../db/db.server.ts";
import { authenticate } from "../db/apikeys.server.ts";
import { createEndpoint, disableEndpoint, getDelivery, listDeliveries, listEndpoints, listEvents, resendDelivery, type DeliveryRow, type Endpoint } from "../db/webhooks.server.ts";
import { beginIdempotent, finishIdempotent, requestHash } from "../db/idempotency.server.ts";
import { scrub } from "./apiguard.ts";
import type { Books, Settlement } from "./books.ts";
import * as v1 from "./v1.ts";
import { ApiError, bad, notFound, paginate } from "./v1.ts";

export interface MerchantBooksHandle {
  ready(): Promise<void>;
  load(): Books;
  mutate<T>(fn: (b: Books) => T | Promise<T>): Promise<T>;
}
/** The payment engine. Only the default merchant's wallets are wired to it today; other merchants get 501 on sends. */
export interface Engine {
  prepare(b: Books): void;
  settleQueued(b: Books, ack: boolean): Promise<Settlement[]>;
  refundDuplicate(b: Books, id: string, ack: boolean): Promise<unknown>;
}
export interface V1Deps {
  db: Db | null;
  books(merchantId: string): MerchantBooksHandle;
  engine?: Engine;
  /** The merchant allowed to use the engine. */
  engineMerchant?: string;
}

const MAX_BODY = 64 * 1024;
const KEY = /^[\x21-\x7e]{1,255}$/;
const reply = (status: number, body: unknown, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body, (_k, x) => (typeof x === "bigint" ? x.toString() : x)), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...extra } });
const fail = (e: ApiError) => reply(e.status, { error: { code: e.code, message: e.message, ...(e.param ? { param: e.param } : {}) } });

export async function handleV1(request: Request, deps: V1Deps): Promise<Response> {
  try {
    if (!deps.db) throw new ApiError(503, "not_available", "The merchant API needs the platform database (DATABASE_URL).");
    const auth = await authenticate(deps.db, request.headers.get("authorization"));
    if (!auth) throw new ApiError(401, "unauthorized", "Send your API key as: Authorization: Bearer <key>");
    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/api\/v1\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
    const method = request.method;
    if (method !== "GET" && method !== "POST") throw new ApiError(405, "method_not_allowed", `${method} is not supported; use GET or POST.`);

    let raw = "";
    let body: unknown = {};
    if (method === "POST") {
      raw = await request.text();
      if (raw.length > MAX_BODY) throw new ApiError(413, "payload_too_large", "The request body is over 64 KB.");
      if (raw.trim()) { try { body = JSON.parse(raw); } catch { throw bad("The request body is not valid JSON"); } }
    }

    const run = () => route(deps, auth.merchantId, method, path, url.searchParams, body);
    const key = request.headers.get("idempotency-key");
    if (method !== "POST" || key === null) return await respond(run);
    if (!KEY.test(key)) throw bad("Idempotency-Key must be 1 to 255 visible characters", "Idempotency-Key");

    const begin = await beginIdempotent(deps.db, auth.merchantId, key, requestHash(method, url.pathname + url.search, raw));
    if (begin.kind === "replay") return reply(begin.status, begin.body, { "idempotent-replayed": "true" });
    if (begin.kind === "mismatch") throw new ApiError(422, "idempotency_key_reuse", "This Idempotency-Key was already used with a different request.");
    if (begin.kind === "in_progress") throw new ApiError(409, "idempotency_in_progress", "A request with this Idempotency-Key is still running. Retry shortly with the same key.");
    const res = await respond(run);
    await finishIdempotent(deps.db, auth.merchantId, key, res.status, await res.clone().json());
    return res;
  } catch (e) {
    return e instanceof ApiError ? fail(e) : fail(unexpected(e));
  }
}

async function respond(run: () => Promise<{ status: number; body: unknown }>): Promise<Response> {
  try { const r = await run(); return reply(r.status, r.body); } catch (e) { return e instanceof ApiError ? fail(e) : fail(unexpected(e)); }
}
function unexpected(e: unknown): ApiError {
  if (e instanceof TypeError || e instanceof RangeError || e instanceof SyntaxError || !(e instanceof Error)) return new ApiError(500, "internal_error", "Something went wrong on our side. Use a new Idempotency-Key to try again.");
  return new ApiError(422, "rejected", scrub(e.message).slice(0, 300)); // domain messages only, with hashes, keys and paths scrubbed (as /api/poc does)
}

async function route(deps: V1Deps, merchantId: string, method: string, path: string[], q: URLSearchParams, body: unknown): Promise<{ status: number; body: unknown }> {
  const handle = deps.books(merchantId);
  await handle.ready();
  const [res, id, action] = path;
  const read = <T extends { id: string }>(items: T[], filter?: (x: T) => boolean) => ({ status: 200, body: paginate(items, q, filter) });
  const one = (found: unknown) => ({ status: 200, body: found });
  const write = async <T>(fn: (b: Books) => T | Promise<T>, status = 201) => {
    return { status, body: await handle.mutate(fn) };
  };
  const b = () => handle.load();
  const GET = method === "GET", POST = method === "POST";

  switch (res) {
    case "customers":
      if (!id) return GET ? read(b().contacts.filter((c) => c.kind === "customer").map(v1.customerOut)) : POST ? write((x) => v1.createCustomer(x, v1.bodyOf(body))) : never(method);
      if (GET && !action) { const c = b().contacts.find((x) => x.id === id && x.kind === "customer"); if (!c) throw notFound("customer", id); return one(v1.customerOut(c)); }
      break;
    case "invoices":
      if (!id) return GET ? read(b().sales.filter((d) => d.kind === "invoice").map(v1.invoiceOut), (x) => !q.get("status") || x.status === q.get("status")) : POST ? write((x) => v1.createInvoice(x, v1.bodyOf(body))) : never(method);
      if (GET && !action) return one(v1.invoiceOut(v1.invoiceOf(b(), id)));
      if (POST && action === "void") return write((x) => v1.voidInvoice(x, id), 200);
      break;
    case "payment_links":
      if (!id) return GET ? read(b().intents.map(v1.paymentLinkOut)) : POST ? write((x) => v1.createPaymentLink(x, v1.bodyOf(body))) : never(method);
      if (GET && !action) { const i = b().intents.find((x) => x.id === id); if (!i) throw notFound("payment link", id); return one(v1.paymentLinkOut(i)); }
      if (POST && action === "expire") return write((x) => v1.expirePaymentLink(x, id), 200);
      break;
    case "payments": {
      if (!id) return GET ? read(b().observed.filter((o) => o.direction === "in").map((o) => v1.paymentOut(b(), o))) : never(method);
      if (id && GET && !action) { const o = b().observed.find((x) => x.txHash === id && x.direction === "in"); if (!o) throw notFound("payment", id); return one(v1.paymentOut(b(), o)); }
      break;
    }
    case "payouts":
      if (!id && !GET) return never(method);
      if (!id) return read((b().settlements ?? []).map(v1.payoutOut), (x) => !q.get("status") || x.status === q.get("status"));
      if (id === "settle" && POST && !action) {
        const eng = engineFor(deps, merchantId);
        return write(async (x) => { eng.prepare(x); return { object: "list", data: (await eng.settleQueued(x, ack(body))).map(v1.payoutOut) }; }, 200);
      }
      if (id && GET && !action) { const s = (b().settlements ?? []).find((x) => x.id === id); if (!s) throw notFound("payout", id); return one(v1.payoutOut(s)); }
      break;
    case "refunds":
      if (!id) return GET ? read((b().refunds ?? []).map(v1.refundOut)) : POST ? write((x) => v1.createRefund(x, v1.bodyOf(body))) : never(method);
      if (GET && !action) return one(v1.refundOut(v1.refundOf(b(), id)));
      if (POST && action === "send") {
        const eng = engineFor(deps, merchantId);
        v1.refundOf(b(), id);
        return write(async (x) => { eng.prepare(x); await eng.refundDuplicate(x, id, ack(body)); return v1.refundOut(v1.refundOf(x, id)); }, 200);
      }
      break;
    case "webhook_endpoints": {
      const db = deps.db!;
      if (!id) {
        if (GET) return read((await listEndpoints(db, merchantId)).map(endpointOut));
        if (!POST) return never(method);
        const bd = v1.bodyOf(body);
        if (typeof bd.url !== "string") throw bad("url is required", "url");
        const ev = bd.events === undefined ? [] : bd.events;
        if (!Array.isArray(ev) || !ev.every((x) => typeof x === "string")) throw bad("events must be a list of event types", "events");
        try { const e = await createEndpoint(db, merchantId, bd.url, ev as string[]); return { status: 201, body: { ...endpointOut(e), secret: e.secret } }; }
        catch (e) { throw bad((e as Error).message, "url"); }
      }
      if (POST && action === "disable") { const e = await disableEndpoint(db, merchantId, id); if (!e) throw notFound("webhook endpoint", id); return one(endpointOut(e)); }
      break;
    }
    case "events": {
      const db = deps.db!;
      if (!id && GET) return read((await listEvents(db, merchantId)).map((e) => ({ ...(e.payload as object), id: e.id })) as { id: string }[], (x) => !q.get("type") || (x as unknown as { type: string }).type === q.get("type"));
      if (id && GET && !action) { const e = (await listEvents(db, merchantId)).find((x) => x.id === id); if (!e) throw notFound("event", id); return one(e.payload); }
      break;
    }
    case "webhook_deliveries": {
      const db = deps.db!;
      if (!id && GET) return read((await listDeliveries(db, merchantId)).map(deliveryOut), (x) => !q.get("status") || x.status === q.get("status"));
      if (id && GET && !action) { const d = await getDelivery(db, merchantId, id); if (!d) throw notFound("webhook delivery", id); return one({ ...deliveryOut(d), log: d.log }); }
      if (id && POST && action === "resend") { if (!(await resendDelivery(db, merchantId, id))) throw notFound("webhook delivery", id); return one(deliveryOut((await getDelivery(db, merchantId, id))!)); }
      break;
    }
    default:
      throw new ApiError(404, "not_found", `No such endpoint: /api/v1/${path.join("/")}`);
  }
  throw new ApiError(404, "not_found", `No such endpoint: ${method} /api/v1/${path.join("/")}`);
}

const endpointOut = (e: Endpoint) => ({ id: e.id, object: "webhook_endpoint", url: e.url, events: e.events, active: e.active, created_at: e.created_at });
const deliveryOut = (d: DeliveryRow) => ({ id: d.id, object: "webhook_delivery", event_id: d.event_id, event_type: d.event_type, endpoint_id: d.endpoint_id, status: d.status, attempts: d.attempts, next_attempt_at: d.next_attempt_at, last_status: d.last_status, last_error: d.last_error, delivered_at: d.delivered_at, created_at: d.created_at });
const never = (m: string): never => { throw new ApiError(405, "method_not_allowed", `${m} is not allowed here.`); };
const ack = (body: unknown) => typeof body === "object" && body !== null && (body as { acknowledge_testnet?: unknown }).acknowledge_testnet === true;
function engineFor(deps: V1Deps, merchantId: string): Engine {
  if (!deps.engine || merchantId !== (deps.engineMerchant ?? "default")) {
    throw new ApiError(501, "not_available", "Sending money is not enabled for this merchant yet. Only the default merchant is wired to the payment engine.");
  }
  return deps.engine;
}
