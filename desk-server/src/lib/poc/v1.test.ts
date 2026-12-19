import assert from "node:assert/strict";
import { test } from "node:test";
import { createApiKey, revokeApiKey } from "../db/apikeys.server.ts";
import { migrate } from "../db/db.server.ts";
import { createMerchant } from "../db/merchants.server.ts";
import { memDb } from "../db/testdb.ts";
import type { Refund, Settlement } from "./books.ts";
import { emptyBooks } from "./books.ts";
import { createStore } from "./storecore.ts";
import { pgPersistence } from "./storepg.server.ts";
import { handleV1, type Engine } from "./v1.server.ts";

const seed = () => emptyBooks("0x" + "2".repeat(40));

async function setup() {
  const db = await memDb();
  await migrate(db);
  await createMerchant(db, "acme", "Acme Cafe");
  const store = createStore(pgPersistence(async () => db, { waitMs: 3000 }), seed, { remote: true });
  const calls = { settle: 0, refund: 0 };
  const engine: Engine = {
    prepare: () => undefined,
    settleQueued: async () => { calls.settle++; return []; },
    refundDuplicate: async (b, id) => { calls.refund++; const r = b.refunds!.find((x) => x.id === id)!; r.status = "refunded"; r.txHash = "0xrefund"; },
  };
  const books = (id: string) => ({ ready: () => store.ready(id), load: () => store.load(id), mutate: <T>(fn: Parameters<typeof store.mutate<T>>[0]) => store.mutate(fn, id) });
  const deps = { db, books, engine, engineMerchant: "default" };
  const defKey = (await createApiKey(db, "default", "t")).key;
  const acmeKey = (await createApiKey(db, "acme", "t")).key;
  const call = async (key: string | null, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await handleV1(new Request(`http://x/api/v1${path}`, {
      method, headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body),
    }), deps);
    return { status: res.status, body: (await res.json()) as any, headers: res.headers };
  };
  return { db, store, call, defKey, acmeKey, calls };
}
const inv = (customer: string, price = "25.00") => ({ customer_id: customer, due_date: "2030-01-31", lines: [{ description: "Flat whites", quantity: "2", unit_price: price }] });

test("keys: required, hashed at rest, shown once, revocable", async () => {
  const { db, call, defKey } = await setup();
  assert.equal((await call(null, "GET", "/invoices")).status, 401);
  assert.equal((await call("arc_test_nonsense_nonsense_nonsense", "GET", "/invoices")).status, 401);
  assert.equal((await call(defKey, "GET", "/invoices")).status, 200);
  const rows = JSON.stringify((await db.query("SELECT * FROM api_keys")).rows);
  assert.ok(!rows.includes(defKey), "the secret is not stored");
  assert.match(rows, /"key_hash":"[0-9a-f]{64}"/);
  const extra = await createApiKey(db, "default", "temp");
  assert.equal((await call(extra.key, "GET", "/invoices")).status, 200);
  assert.equal(await revokeApiKey(db, "default", extra.id), true);
  assert.equal((await call(extra.key, "GET", "/invoices")).status, 401);
  assert.equal(await revokeApiKey(db, "acme", extra.id), false, "another merchant cannot revoke it");
  await db.close();
});

test("customer, invoice, payment link: create, fetch, list with cursors", async () => {
  const { db, call, defKey } = await setup();
  const c = await call(defKey, "POST", "/customers", { name: "Karoo Coffee", email: "a@karoo.coffee" });
  assert.equal(c.status, 201);
  const made = [];
  for (let i = 0; i < 5; i++) made.push((await call(defKey, "POST", "/invoices", inv(c.body.id, `${10 + i}.00`))).body);
  assert.equal(made[0].object, "invoice");
  assert.equal(made[0].status, "awaiting_payment");
  assert.equal(made[0].total_usdc, "23.000000", "2 × 10.00 + 15% VAT");
  assert.equal(typeof made[0].total, "string", "wei amounts are strings");

  const p1 = await call(defKey, "GET", "/invoices?limit=2");
  assert.deepEqual(p1.body.data.map((x: { id: string }) => x.id), [made[4].id, made[3].id], "newest first");
  assert.equal(p1.body.has_more, true);
  const p2 = await call(defKey, "GET", `/invoices?limit=2&cursor=${p1.body.next_cursor}`);
  const p3 = await call(defKey, "GET", `/invoices?limit=2&cursor=${p2.body.next_cursor}`);
  assert.deepEqual([...p1.body.data, ...p2.body.data, ...p3.body.data].map((x: { id: string }) => x.id), made.map((m) => m.id).reverse());
  assert.equal(p3.body.has_more, false);
  assert.equal(p3.body.next_cursor, null);

  const link = await call(defKey, "POST", "/payment_links", { invoice_id: made[0].id });
  assert.equal(link.status, 201);
  assert.equal(link.body.invoice_id, made[0].id);
  assert.equal((await call(defKey, "POST", "/payment_links", { invoice_id: made[0].id })).body.id, link.body.id, "the live link is reused");
  assert.equal((await call(defKey, "GET", `/invoices/${made[0].id}`)).body.payment_link_id, link.body.id);
  const quick = await call(defKey, "POST", "/payment_links", { amount: "12.50", label: "Walk-in" });
  assert.equal(quick.body.amount_usdc.startsWith("12.5"), true);
  assert.equal((await call(defKey, "POST", `/payment_links/${quick.body.id}/expire`)).body.status, "expired");
  assert.equal((await call(defKey, "POST", `/payment_links/${quick.body.id}/expire`)).status, 409);
  assert.equal((await call(defKey, "POST", `/invoices/${made[1].id}/void`)).body.status, "void");
  await db.close();
});

test("errors share one shape and one set of codes", async () => {
  const { db, call, defKey } = await setup();
  const shape = (r: { body: any }) => assert.deepEqual(Object.keys(r.body), ["error"]) ?? assert.ok(r.body.error.code && r.body.error.message);
  for (const [r, status, code] of [
    [await call(null, "GET", "/invoices"), 401, "unauthorized"],
    [await call(defKey, "GET", "/nope"), 404, "not_found"],
    [await call(defKey, "GET", "/invoices/inv_missing"), 404, "not_found"],
    [await call(defKey, "GET", "/invoices?limit=1000"), 400, "invalid_request"],
    [await call(defKey, "POST", "/invoices", { customer_id: "x" }), 400, "invalid_request"],
    [await call(defKey, "POST", "/invoices", inv("c_missing")), 422, "rejected"],
    [await call(defKey, "POST", "/payment_links", { amount: 12.5 }), 400, "invalid_request"],
    [await call(defKey, "PUT", "/invoices"), 405, "method_not_allowed"],
    [await call(defKey, "POST", "/invoices", "{not json" as never), 400, "invalid_request"],
  ] as const) {
    shape(r);
    assert.equal(r.status, status, `${r.body.error.message}`);
    assert.equal(r.body.error.code, code);
  }
  await db.close();
});

test("idempotency: a retry returns the first result and never acts twice", async () => {
  const { db, call, defKey, acmeKey } = await setup();
  const c = (await call(defKey, "POST", "/customers", { name: "Karoo" })).body.id;
  const h = { "idempotency-key": "order-1001" };
  const first = await call(defKey, "POST", "/invoices", inv(c), h);
  const again = await call(defKey, "POST", "/invoices", inv(c), h);
  assert.equal(first.status, 201);
  assert.deepEqual(again.body, first.body);
  assert.equal(again.headers.get("idempotent-replayed"), "true");
  assert.equal((await call(defKey, "GET", "/invoices")).body.data.length, 1, "one invoice, not two");

  const other = await call(defKey, "POST", "/invoices", inv(c, "99.00"), h);
  assert.equal(other.status, 422);
  assert.equal(other.body.error.code, "idempotency_key_reuse");

  await call(defKey, "POST", "/invoices", inv(c)); // no key: acts every time
  assert.equal((await call(defKey, "GET", "/invoices")).body.data.length, 2);

  // errors are stored too: the retry gets the same error, not a second attempt
  const bad1 = await call(defKey, "POST", "/invoices", inv("c_missing"), { "idempotency-key": "bad" });
  const bad2 = await call(defKey, "POST", "/invoices", inv("c_missing"), { "idempotency-key": "bad" });
  assert.deepEqual(bad2.body, bad1.body);
  assert.equal(bad2.status, 422);

  // two requests at once with one key: exactly one acts
  const both = await Promise.all([1, 2].map(() => call(defKey, "POST", "/customers", { name: "Race" }, { "idempotency-key": "race" })));
  assert.equal((await call(defKey, "GET", "/customers")).body.data.filter((x: { name: string }) => x.name === "Race").length, 1);
  assert.ok(both.every((r) => [201, 409].includes(r.status)));

  // the same key under another merchant is a different key
  const ac = (await call(acmeKey, "POST", "/customers", { name: "Zed" })).body.id;
  assert.equal((await call(acmeKey, "POST", "/invoices", inv(ac), h)).status, 201);
  assert.equal((await call(defKey, "POST", "/invoices", { customer_id: "x" }, { "idempotency-key": "k".repeat(300) })).status, 400);
  await db.close();
});

test("one merchant's key never sees or changes another merchant's data", async () => {
  const { db, call, defKey, acmeKey } = await setup();
  const c = (await call(defKey, "POST", "/customers", { name: "Karoo" })).body.id;
  const i = (await call(defKey, "POST", "/invoices", inv(c))).body;
  assert.equal((await call(acmeKey, "GET", `/invoices/${i.id}`)).status, 404);
  assert.equal((await call(acmeKey, "GET", "/invoices")).body.data.length, 0);
  assert.equal((await call(acmeKey, "POST", `/invoices/${i.id}/void`)).status, 404);
  assert.equal((await call(acmeKey, "POST", "/invoices", inv(c))).status, 422, "cannot invoice another merchant's customer");
  assert.equal((await call(defKey, "GET", `/invoices/${i.id}`)).body.status, "awaiting_payment");
  await db.close();
});

test("payments and payouts are read-only; sends go through the engine once, for the engine merchant only", async () => {
  const { db, store, call, defKey, acmeKey, calls } = await setup();
  await store.mutate((b) => {
    b.observed.push({ txHash: "0xaaa", block: 1, from: "0x1", to: "0x2", amount: "25000000000000000000", at: "2030-01-01T00:00:00Z", direction: "in", outcome: "matched" });
    b.settlements = [{ id: "st_1", receiptTx: "0xaaa", gross: "25000000000000000000", fee: "0", net: "25000000000000000000", status: "queued", queuedAt: "2030-01-01T00:00:00Z" } as Settlement];
    b.refunds = [{ id: "rfd_1", duplicateTx: "0xdup", excId: "ex_1", amount: "1000000000000000000", status: "due" } as Refund];
  }, "default");
  assert.equal((await call(defKey, "GET", "/payments")).body.data[0].tx_hash, "0xaaa");
  assert.equal((await call(defKey, "GET", "/payments/0xaaa")).body.amount_usdc, "25.000000");
  assert.equal((await call(defKey, "GET", "/payouts/st_1")).body.status, "queued");
  assert.equal((await call(defKey, "POST", "/payments", {})).status, 405);

  const h = { "idempotency-key": "send-1" };
  const sent = await call(defKey, "POST", "/refunds/rfd_1/send", { acknowledge_testnet: true }, h);
  assert.equal(sent.body.status, "refunded");
  await call(defKey, "POST", "/refunds/rfd_1/send", { acknowledge_testnet: true }, h);
  assert.equal(calls.refund, 1, "the retry did not send again");
  assert.equal((await call(defKey, "POST", "/payouts/settle", { acknowledge_testnet: true })).status, 200);
  assert.equal(calls.settle, 1);

  assert.equal((await call(acmeKey, "POST", "/payouts/settle", {})).status, 501);
  assert.equal((await call(acmeKey, "GET", "/refunds/rfd_1")).status, 404);
  await db.close();
});

test("without a database the API says so", async () => {
  const res = await handleV1(new Request("http://x/api/v1/invoices"), { db: null, books: () => { throw new Error("unused"); } });
  assert.equal(res.status, 503);
});
