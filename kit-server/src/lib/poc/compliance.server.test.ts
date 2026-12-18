import assert from "node:assert/strict";
import { test } from "node:test";
import { createScreener, SCREEN_URL, screeningStatus } from "./compliance.server.ts";

const ADDR = "0x2222222222222222222222222222222222222222";
type Call = { url: string; init: RequestInit };
function stub(reply: (c: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const f = (async (url: string, init: RequestInit) => { const c = { url, init }; calls.push(c); return reply(c); }) as unknown as typeof fetch;
  return { f, calls };
}
const ok = (data: unknown) => new Response(JSON.stringify({ data }), { status: 200 });

test("no API key: local blocklist decides, reason names the missing variable", async () => {
  const { f, calls } = stub(() => ok({}));
  const s = await createScreener({ fetch: f, chain: "ETH-SEPOLIA" }).screen(ADDR);
  assert.equal(s.source, "local blocklist");
  assert.equal(s.verdict, "unavailable");
  assert.match(s.detail, /CIRCLE_API_KEY/);
  assert.equal(calls.length, 0);
});

test("no screening chain: Arc Testnet is not on Circle's list, so the local blocklist decides", async () => {
  const { f, calls } = stub(() => ok({}));
  const s = await createScreener({ apiKey: "TEST_API_KEY:a:b", fetch: f }).screen(ADDR);
  assert.equal(s.source, "local blocklist");
  assert.match(s.detail, /Arc Testnet/);
  assert.match(s.detail, /developers\.circle\.com/);
  assert.equal(calls.length, 0);
});

test("not an address (e.g. the desk placeholder): local, no call", async () => {
  const { f, calls } = stub(() => ok({}));
  const s = await createScreener({ apiKey: "k", chain: "ETH-SEPOLIA", fetch: f }).screen("desk");
  assert.equal(s.source, "local blocklist");
  assert.equal(calls.length, 0);
});

test("request shape: POST, bearer key, uuid idempotency key, address and chain", async () => {
  const { f, calls } = stub(() => ok({ result: "APPROVED", decision: { ruleName: "", actions: [] } }));
  const s = await createScreener({ apiKey: "TEST_API_KEY:a:b", chain: "ETH-SEPOLIA", fetch: f }).screen(ADDR);
  assert.equal(calls.length, 1);
  const c = calls[0]!;
  assert.equal(c.url, SCREEN_URL);
  assert.equal(c.init.method, "POST");
  assert.equal((c.init.headers as Record<string, string>).authorization, "Bearer TEST_API_KEY:a:b");
  const body = JSON.parse(String(c.init.body));
  assert.match(body.idempotencyKey, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(body.address, ADDR);
  assert.equal(body.chain, "ETH-SEPOLIA");
  assert.equal(s.source, "Circle Compliance Engine");
  assert.equal(s.verdict, "approved");
  assert.match(s.detail, /ETH-SEPOLIA/);
});

test("DENIED with DENY action: denied, rule name kept", async () => {
  const { f } = stub(() => ok({ result: "DENIED", decision: { ruleName: "Sanctioned address", actions: ["DENY", "FREEZE_WALLET"], reasons: [{ source: "ADDRESS", riskCategories: ["SANCTIONS"], riskScore: "BLOCKLIST" }] } }));
  const s = await createScreener({ apiKey: "k", chain: "ETH", fetch: f }).screen(ADDR);
  assert.equal(s.verdict, "denied");
  assert.match(s.detail, /Sanctioned address/);
  assert.match(s.detail, /SANCTIONS/);
});

test("APPROVED with a REVIEW action (Circle's high-risk rules): review, not approved", async () => {
  const { f } = stub(() => ok({ result: "APPROVED", decision: { ruleName: "High Illicit Behavior", actions: ["REVIEW"] } }));
  const s = await createScreener({ apiKey: "k", chain: "ETH", fetch: f }).screen(ADDR);
  assert.equal(s.verdict, "review");
});

test("DENIED is always denied, whatever the actions", async () => {
  const { f } = stub(() => ok({ result: "DENIED", decision: { ruleName: "High risk", actions: ["REVIEW"] } }));
  const s = await createScreener({ apiKey: "k", chain: "ETH", fetch: f }).screen(ADDR);
  assert.equal(s.verdict, "denied");
});

test("a TEST_API_KEY verdict says it comes from Circle's test-address suffixes", async () => {
  const { f } = stub(() => ok({ result: "APPROVED", decision: { actions: ["APPROVE"] } }));
  const s = await createScreener({ apiKey: "TEST_API_KEY:a:b", chain: "ETH-SEPOLIA", fetch: f }).screen(ADDR);
  assert.match(s.detail, /test-address suffixes/);
});

test("HTTP error, network error or timeout: local blocklist decides, reason says Circle was unavailable", async () => {
  for (const reply of [
    () => new Response("{}", { status: 403 }),
    () => { throw new Error("ECONNRESET"); },
    () => new Promise<Response>(() => undefined),
  ]) {
    const { f } = stub(reply);
    const s = await createScreener({ apiKey: "k", chain: "ETH", fetch: f, timeoutMs: 20 }).screen(ADDR);
    assert.equal(s.source, "local blocklist");
    assert.equal(s.verdict, "unavailable");
    assert.match(s.detail, /Circle unavailable/);
  }
});

test("unknown result value is not treated as approval", async () => {
  const { f } = stub(() => ok({ result: "SOMETHING" }));
  const s = await createScreener({ apiKey: "k", chain: "ETH", fetch: f }).screen(ADDR);
  assert.equal(s.source, "local blocklist");
});

test("verdicts are cached per address (case-insensitive); failures are not cached", async () => {
  let fail = true;
  const { f, calls } = stub(() => (fail ? new Response("{}", { status: 500 }) : ok({ result: "APPROVED", decision: { actions: [] } })));
  const sc = createScreener({ apiKey: "k", chain: "ETH", fetch: f });
  await sc.screen(ADDR);
  fail = false;
  await sc.screen(ADDR);
  await sc.screen(ADDR.toUpperCase().replace("0X", "0x"));
  assert.equal(calls.length, 2);
});

test("screenMany returns a map keyed by lower-case address, de-duplicated", async () => {
  const { f, calls } = stub(() => ok({ result: "APPROVED", decision: { actions: [] } }));
  const m = await createScreener({ apiKey: "k", chain: "ETH", fetch: f }).screenMany([ADDR, ADDR.toUpperCase().replace("0X", "0x")]);
  assert.deepEqual(Object.keys(m), [ADDR]);
  assert.equal(calls.length, 1);
});

test("status: off without an API key, off without a screening chain, on with both; never shows the key", () => {
  const off1 = screeningStatus({ chain: "ETH-SEPOLIA" });
  assert.equal(off1.on, false);
  assert.match(off1.why, /CIRCLE_API_KEY/);
  const off2 = screeningStatus({ apiKey: "TEST_API_KEY:secret:value" });
  assert.equal(off2.on, false);
  assert.match(off2.why, /Arc Testnet/);
  const on = screeningStatus({ apiKey: "TEST_API_KEY:secret:value", chain: "ETH-SEPOLIA" });
  assert.equal(on.on, true);
  assert.match(on.why, /ETH-SEPOLIA/);
  assert.match(on.why, /test-address/);
  for (const s of [off1, off2, on]) {
    assert.match(s.fallback, /local blocklist/);
    assert.doesNotMatch(JSON.stringify(s), /secret/);
  }
});

test("status matches what screen() does: off means the local blocklist decides", async () => {
  const { f } = stub(() => ok({}));
  const s = await createScreener({ fetch: f, chain: "ETH-SEPOLIA" }).screen(ADDR);
  assert.equal(s.detail, screeningStatus({ chain: "ETH-SEPOLIA" }).why);
});
