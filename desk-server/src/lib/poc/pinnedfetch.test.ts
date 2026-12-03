import assert from "node:assert/strict";
import { test } from "node:test";
import { makePinnedLookup, pinnedFetch } from "./pinnedfetch.server.ts";

const look = (resolve: (h: string) => Promise<string[]>, all = false) =>
  new Promise<{ err: Error | null; a?: unknown }>((r) => makePinnedLookup(resolve)("hooks.example.com", all ? { all: true } : {}, (err, a) => r({ err, a })));

test("rebinding: a resolver that answers public, then 127.0.0.1, is asked once and the socket gets only the first address", async () => {
  let calls = 0;
  const resolve = async () => (++calls === 1 ? ["93.184.216.34"] : ["127.0.0.1"]);
  const first = await look(resolve);
  assert.equal(first.err, null);
  assert.equal(first.a, "93.184.216.34");
  assert.equal(calls, 1, "one resolution per connection; nothing re-resolves behind the check");
  const second = await look(resolve, true); // a later connection resolves again and now sees the private answer: refused
  assert.equal((second.err as { code?: string }).code, "ARC_BLOCKED");
  assert.deepEqual((await look(async () => ["93.184.216.34"], true)).a, [{ address: "93.184.216.34", family: 4 }]);
});

test("any private address in the answer refuses the connection (IPv4, IPv6, mapped, link-local, CGNAT)", async () => {
  for (const bad of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.0.9", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "::", "fe80::1", "fd00::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "0:0:0:0:0:0:0:1"]) {
    assert.equal(((await look(async () => ["93.184.216.34", bad])).err as { code?: string } | null)?.code, "ARC_BLOCKED", bad);
  }
  assert.equal((await look(async () => ["2606:2800:220:1:248:1893:25c8:1946"])).err, null);
  assert.ok((await look(async () => [])).err, "no answer is refused");
});

test("the pinned sender never connects when the name resolves private", async () => {
  await assert.rejects(pinnedFetch(async () => ["127.0.0.1"])("https://hooks.example.com/x", { method: "POST", body: "{}", headers: {} }), (e: { code?: string }) => e.code === "ARC_BLOCKED");
});
