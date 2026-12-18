import assert from "node:assert/strict";
import test from "node:test";
import { ORACLE_FEEDS, readFeed, ORACLE_MAX_AGE_S, eurcInUsdc } from "./oracle.ts";

const NOW = 1_797_587_000;

test("the RedStone feeds on Arc testnet are fixed addresses, read only", () => {
  assert.deepEqual(ORACLE_FEEDS.map((f) => f.pair), ["USDC/USD", "EURC/USD"]);
  for (const f of ORACLE_FEEDS) assert.match(f.address, /^0x[0-9a-fA-F]{40}$/);
});

test("a feed answer becomes a price only when it is positive, not from the future, and fresh", () => {
  assert.deepEqual(readFeed({ answer: 99_975_368n, updatedAt: BigInt(NOW - 4920) }, NOW), { ok: true, price: "0.99975368", ageS: 4920 });
  assert.deepEqual(readFeed({ answer: 107_181_105n, updatedAt: BigInt(NOW - 60) }, NOW), { ok: true, price: "1.07181105", ageS: 60 });
  assert.equal(readFeed({ answer: 0n, updatedAt: BigInt(NOW) }, NOW).ok, false);
  assert.equal(readFeed({ answer: -5n, updatedAt: BigInt(NOW) }, NOW).ok, false);
  assert.equal(readFeed({ answer: 1n, updatedAt: BigInt(NOW + 600) }, NOW).ok, false, "from the future");
  assert.equal(readFeed({ answer: 1n, updatedAt: BigInt(NOW - ORACLE_MAX_AGE_S - 1) }, NOW).ok, false, "stale");
  assert.ok(ORACLE_MAX_AGE_S > 6 * 3600, "longer than RedStone's 6-hour heartbeat");
  assert.equal(readFeed(null, NOW).ok, false);
});

test("one EURC in USDC, from the two dollar prices", () => {
  assert.equal(eurcInUsdc("1.07181105", "0.99975368"), "1.072075");
  assert.equal(eurcInUsdc("1.07", "0"), null);
});
