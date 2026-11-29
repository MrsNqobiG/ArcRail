import assert from "node:assert/strict";
import { test } from "node:test";
import { createApiKey } from "../db/apikeys.server.ts";
import { migrate } from "../db/db.server.ts";
import { createMerchant } from "../db/merchants.server.ts";
import { memDb } from "../db/testdb.ts";
import { createEndpoint, deliverDue, getDelivery, listDeliveries, listEvents, resendDelivery, scanEvents } from "../db/webhooks.server.ts";
import { emptyBooks, type Settlement } from "./books.ts";
import { createStore } from "./storecore.ts";
import { pgPersistence } from "./storepg.server.ts";
import { handleV1, type Engine } from "./v1.server.ts";
import { MAX_ATTEMPTS, backoffSec, checkEndpointUrl, eventId, raise, sign, signatureHeader, snapshot, verifySignature } from "./webhooks.ts";

const seed = () => emptyBooks("0x" + "2".repeat(40));
const URL_A = "https://hooks.example.com/arcrail";

async function setup() {
  const db = await memDb();
  await migrate(db);
  await createMerchant(db, "acme", "Acme Cafe");
  const store = createStore(pgPersistence(async () => db, { waitMs: 3000 }), seed, {
    remote: true,
    observe: { snap: snapshot, changed: async (id, before, b) => { await scanEvents(db, id, b, before as ReturnType<typeof snapshot>); } },
  });
  const engine: Engine = { prepare: () => undefined, settleQueued: async () => [], refundDuplicate: async () => undefined };
  const deps = { db, engine, engineMerchant: "default", books: (id: string) => ({ ready: () => store.ready(id), load: () => store.load(id), mutate: <T>(fn: Parameters<typeof store.mutate<T>>[0]) => store.mutate(fn, id) }) };
  const key = (await createApiKey(db, "default")).key;
  const acme = (await createApiKey(db, "acme")).key;
  const call = async (k: string, method: string, path: string, body?: unknown) => {
    const r = await handleV1(new Request(`http://x/api/v1${path}`, { method, headers: { authorization: `Bearer ${k}` }, body: body === undefined ? undefined : JSON.stringify(body) }), deps);
    return { status: r.status, body: (await r.json()) as any };
  };
  return { db, store, call, key, acme };
}
const fakeFetch = (replies: (number | Error)[]) => {
  const seen: { url: string; headers: Record<string, string>; body: string }[] = [];
  const fn = (async (url: string, init: RequestInit) => {
    seen.push({ url, headers: init.headers as Record<string, string>, body: String(init.body) });
    const r = replies[Math.min(seen.length - 1, replies.length - 1)]!;
    if (r instanceof Error) throw r;
    return new Response("", { status: r });
  }) as unknown as typeof fetch;
  return { fn, seen };
};

test("events: a change raises each event once, with a stable id", () => {
  const b = seed();
  const before = snapshot(b);
  b.contacts.push({ id: "c1", name: "K", kind: "customer" });
  b.observed.push({ txHash: "0xaaa", block: 1, from: "0x1", to: "0x2", amount: "1", at: "2030-01-01T00:00:00Z", direction: "in" });
  const first = raise("acme", before, b);
  assert.deepEqual(first.map((e) => e.type), ["payment.received"]);
  assert.equal(first[0]!.id, eventId("acme", "payment.received", "0xaaa"));
  assert.notEqual(first[0]!.id, eventId("zulu", "payment.received", "0xaaa"), "ids differ per merchant");
  b.observed[0]!.outcome = "matched";
  const next = raise("acme", snapshot(b) /* already seen as received */, b);
  assert.deepEqual(next, [], "no change, no event");
  const matched = raise("acme", before, b).map((e) => e.type);
  assert.deepEqual(matched, ["payment.received", "payment.matched"]);
  b.settlements = [{ id: "st_1", receiptTx: "0xaaa", gross: "1", fee: "0", net: "1", status: "settled", queuedAt: "t" } as Settlement];
  assert.deepEqual(raise("acme", before, b).map((e) => e.type).slice(2), ["payout.queued", "payout.sent", "payout.settled"]);
});

test("signature: HMAC-SHA256 over timestamp and body, with replay tolerance", () => {
  const secret = "whsec_test";
  const body = '{"id":"evt_1"}';
  const now = 1_800_000_000;
  const header = signatureHeader(secret, now, body);
  assert.match(header, /^t=1800000000,v1=[0-9a-f]{64}$/);
  assert.equal(verifySignature(secret, header, body, { now }), true);
  assert.equal(verifySignature(secret, header, body + " ", { now }), false, "body changed");
  assert.equal(verifySignature("whsec_other", header, body, { now }), false, "wrong secret");
  assert.equal(verifySignature(secret, header, body, { now: now + 301 }), false, "replayed after the tolerance");
  assert.equal(verifySignature(secret, header, body, { now: now - 301 }), false, "timestamp from the future");
  assert.equal(verifySignature(secret, header, body, { now: now + 299 }), true);
  assert.equal(verifySignature(secret, `t=${now},v1=${"0".repeat(64)}`, body, { now }), false);
  assert.equal(verifySignature(secret, null, body, { now }), false);
  const rotated = `t=${now},v1=${sign("whsec_old", now, body)},v1=${sign(secret, now, body)}`;
  assert.equal(verifySignature(secret, rotated, body, { now }), true, "any v1 may match, so secrets can rotate");
});

test("retry schedule doubles from 30 seconds and is capped", () => {
  assert.deepEqual([1, 2, 3, 4].map(backoffSec), [30, 60, 120, 240]);
  assert.equal(backoffSec(MAX_ATTEMPTS), 15360);
  assert.equal(backoffSec(20), 6 * 3600);
});

test("endpoint URLs: https only, nothing private", () => {
  for (const u of ["http://hooks.example.com/x", "https://10.0.0.5/x", "https://192.168.1.1/x", "https://169.254.169.254/x", "https://localhost/x", "https://intranet/x", "https://user:pw@hooks.example.com/x", "https://[::1]/x", "not a url"]) {
    assert.throws(() => checkEndpointUrl(u, false), /./, u);
  }
  assert.doesNotThrow(() => checkEndpointUrl(URL_A, false));
  assert.doesNotThrow(() => checkEndpointUrl("http://localhost:3000/x", true));
});

test("end to end: an API change becomes a signed delivery, logged, once", async () => {
  const { db, call, key } = await setup();
  const ep = await call(key, "POST", "/webhook_endpoints", { url: URL_A, events: ["invoice.created", "payment_link.created"] });
  assert.equal(ep.status, 201);
  assert.match(ep.body.secret, /^whsec_/);
  assert.equal((await call(key, "GET", "/webhook_endpoints")).body.data[0].secret, undefined, "the secret is shown once");
  assert.equal((await call(key, "POST", "/webhook_endpoints", { url: "http://10.0.0.1/x" })).status, 400);

  const cust = (await call(key, "POST", "/customers", { name: "Karoo" })).body.id;
  const inv = (await call(key, "POST", "/invoices", { customer_id: cust, due_date: "2030-01-31", lines: [{ description: "Coffee", unit_price: "10.00" }] })).body;
  await call(key, "POST", "/payment_links", { invoice_id: inv.id });

  const events = (await call(key, "GET", "/events")).body.data;
  assert.deepEqual(events.map((e: { type: string }) => e.type).sort(), ["invoice.created", "payment_link.created"]);
  assert.equal(events.find((e: { type: string }) => e.type === "invoice.created").data.object.id, inv.id);
  assert.equal((await listDeliveries(db, "default")).length, 2, "only subscribed events are queued");
  assert.equal((await call(key, "GET", "/events?type=invoice.created")).body.data.length, 1);

  const f = fakeFetch([200]);
  const now = new Date("2030-01-01T10:00:00Z");
  assert.deepEqual(await deliverDue(db, { fetchFn: f.fn, now }), { delivered: 2, failed: 0, retrying: 0 });
  const req = f.seen.find((s) => JSON.parse(s.body).type === "invoice.created")!;
  assert.equal(req.url, URL_A);
  assert.equal(verifySignature(ep.body.secret, req.headers["arcrail-signature"]!, req.body, { now: Math.floor(now.getTime() / 1000) }), true);
  assert.equal(req.headers["arcrail-event-id"], JSON.parse(req.body).id);
  assert.deepEqual(await deliverDue(db, { fetchFn: f.fn, now }), { delivered: 0, failed: 0, retrying: 0 }, "delivered means done");
  const log = await call(key, "GET", `/webhook_deliveries/${(await listDeliveries(db, "default"))[0]!.id}`);
  assert.equal(log.body.status, "delivered");
  assert.equal(log.body.log.length, 1);
  assert.equal(log.body.log[0].status_code, 200);
  await db.close();
});

test("failures retry with exponential backoff, then stop; resend starts again with the same event", async () => {
  const { db, call, key } = await setup();
  const ep = await call(key, "POST", "/webhook_endpoints", { url: URL_A, events: ["invoice.created"] });
  const cust = (await call(key, "POST", "/customers", { name: "K" })).body.id;
  await call(key, "POST", "/invoices", { customer_id: cust, due_date: "2030-01-31", lines: [{ description: "c", unit_price: "1.00" }] });
  const [d] = await listDeliveries(db, "default");
  const eventBefore = (await listEvents(db, "default"))[0]!;

  let t = new Date("2030-01-01T10:00:00Z");
  const f = fakeFetch([500, new Error("connect ECONNREFUSED"), 503]);
  for (let n = 1; n <= 3; n++) {
    assert.deepEqual(await deliverDue(db, { fetchFn: f.fn, now: t }), { delivered: 0, failed: 0, retrying: 1 });
    const row = (await getDelivery(db, "default", d!.id))!;
    assert.equal(row.attempts, n);
    assert.equal(new Date(row.next_attempt_at).getTime() - t.getTime(), backoffSec(n) * 1000, `attempt ${n} waits ${backoffSec(n)}s`);
    assert.deepEqual(await deliverDue(db, { fetchFn: f.fn, now: new Date(t.getTime() + 1000) }), { delivered: 0, failed: 0, retrying: 0 }, "not due yet");
    t = new Date(row.next_attempt_at);
  }
  assert.equal(f.seen.length, 3);
  const mid = (await getDelivery(db, "default", d!.id))!;
  assert.equal(mid.log.length, 3);
  assert.match(String(mid.log[1]!.error), /connection failed/);

  // exhaust the rest
  const dead = fakeFetch([500]);
  for (let n = 4; n <= MAX_ATTEMPTS; n++) { await deliverDue(db, { fetchFn: dead.fn, now: t }); t = new Date((await getDelivery(db, "default", d!.id))!.next_attempt_at); }
  const failed = (await getDelivery(db, "default", d!.id))!;
  assert.equal(failed.status, "failed");
  assert.equal(failed.log.length, MAX_ATTEMPTS);
  assert.deepEqual(await deliverDue(db, { fetchFn: dead.fn, now: new Date(t.getTime() + 86_400_000) }), { delivered: 0, failed: 0, retrying: 0 }, "a failed delivery is not retried on its own");

  // resend
  const r = await call(key, "POST", `/webhook_deliveries/${d!.id}/resend`);
  assert.equal(r.body.status, "pending");
  const ok = fakeFetch([200]);
  assert.deepEqual(await deliverDue(db, { fetchFn: ok.fn, now: new Date(t.getTime() + 86_400_000) }), { delivered: 1, failed: 0, retrying: 0 });
  assert.equal(JSON.parse(ok.seen[0]!.body).id, eventBefore.id, "same event id");
  assert.equal(JSON.stringify(JSON.parse(ok.seen[0]!.body)), JSON.stringify(eventBefore.payload), "same body");
  assert.ok(ep.body.id);
  await db.close();
});

test("scanning twice never raises an event twice, and a missed scan is made good by the next", async () => {
  const { db, store } = await setup();
  await createEndpoint(db, "default", URL_A);
  await store.mutate((b) => { b.observed.push({ txHash: "0xabc", block: 1, from: "0x1", to: "0x2", amount: "1", at: "2030-01-01T00:00:00Z", direction: "in" }); });
  assert.equal((await listEvents(db, "default")).length, 1);
  assert.equal(await scanEvents(db, "default", store.load("default"), null), 0);
  // simulate a lost scan: the state is behind, the books are ahead
  await db.query("UPDATE webhook_state SET snapshot = '{\"inv\":{},\"link\":{},\"pay\":{},\"out\":{},\"ref\":{}}'::jsonb");
  assert.equal(await scanEvents(db, "default", store.load("default"), null), 0, "the event already exists, so it is not raised again");
  assert.equal((await listDeliveries(db, "default")).length, 1);
  await db.close();
});

test("merchants never see each other's endpoints, events or deliveries", async () => {
  const { db, call, key, acme } = await setup();
  await call(key, "POST", "/webhook_endpoints", { url: URL_A });
  await call(acme, "POST", "/webhook_endpoints", { url: "https://acme.example.com/hook" });
  const c1 = (await call(key, "POST", "/customers", { name: "K" })).body.id;
  await call(key, "POST", "/invoices", { customer_id: c1, due_date: "2030-01-31", lines: [{ description: "c", unit_price: "1.00" }] });
  assert.equal((await call(acme, "GET", "/events")).body.data.length, 0);
  assert.equal((await call(acme, "GET", "/webhook_deliveries")).body.data.length, 0);
  const mine = (await listDeliveries(db, "default"))[0]!;
  assert.equal((await call(acme, "GET", `/webhook_deliveries/${mine.id}`)).status, 404);
  assert.equal((await call(acme, "POST", `/webhook_deliveries/${mine.id}/resend`)).status, 404);
  assert.equal(await resendDelivery(db, "acme", mine.id), false);
  assert.equal((await call(acme, "GET", "/webhook_endpoints")).body.data.length, 1);
  const f = fakeFetch([200]);
  await deliverDue(db, { fetchFn: f.fn });
  assert.ok(f.seen.every((s) => s.url === URL_A), "acme's endpoint received nothing of default's");
  await db.close();
});

test("a disabled endpoint gets no new deliveries and pending ones fail", async () => {
  const { db, call, key } = await setup();
  const ep = (await call(key, "POST", "/webhook_endpoints", { url: URL_A })).body;
  const c = (await call(key, "POST", "/customers", { name: "K" })).body.id;
  await call(key, "POST", "/invoices", { customer_id: c, due_date: "2030-01-31", lines: [{ description: "c", unit_price: "1.00" }] });
  assert.equal((await call(key, "POST", `/webhook_endpoints/${ep.id}/disable`)).body.active, false);
  const f = fakeFetch([200]);
  assert.deepEqual(await deliverDue(db, { fetchFn: f.fn }), { delivered: 0, failed: 1, retrying: 0 }, "nothing is sent to a disabled endpoint");
  assert.equal(f.seen.length, 0);
  const before = (await listDeliveries(db, "default")).length;
  await call(key, "POST", "/invoices", { customer_id: c, due_date: "2030-01-31", lines: [{ description: "c", unit_price: "2.00" }] });
  assert.equal((await listDeliveries(db, "default")).length, before, "no new delivery for a disabled endpoint");
  await db.close();
});

test("delivery refuses a public-looking name that resolves to a private address, and logs only a generic reason", async () => {
  const { db, call, key } = await setup();
  await call(key, "POST", "/webhook_endpoints", { url: URL_A });
  const c = (await call(key, "POST", "/customers", { name: "K" })).body.id;
  await call(key, "POST", "/invoices", { customer_id: c, due_date: "2030-01-31", lines: [{ description: "c", unit_price: "1.00" }] });
  const f = fakeFetch([200]);
  await deliverDue(db, { fetchFn: f.fn, resolve: async () => ["10.0.0.7"] });
  assert.equal(f.seen.length, 0, "nothing was sent");
  const [d] = await listDeliveries(db, "default");
  assert.equal(d!.last_error, "address not allowed");
  await db.close();
});
