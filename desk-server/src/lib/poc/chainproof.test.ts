import assert from "node:assert/strict";
import { test } from "node:test";
import { balanceAt, blockAtOrBefore, endOfDaySec } from "./chainproof.ts";

/** A fake chain: block n has timestamp GENESIS + n div 2 (two blocks a second), head at block 1,000,000. */
const GENESIS = 1_790_000_000n;
const tsOf = async (n: bigint) => GENESIS + n / 2n;
const HEAD = { number: 1_000_000n, timestamp: GENESIS + 500_000n };

test("end of day is 23:59:59 UTC, in seconds", () => {
  assert.equal(endOfDaySec("2026-03-31"), Date.parse("2026-03-31T23:59:59Z") / 1000);
});

test("block at or before a time: the last block not after it", async () => {
  let calls = 0;
  const counted = async (n: bigint) => { calls++; return tsOf(n); };
  assert.equal(await blockAtOrBefore(Number(GENESIS + 1000n), HEAD, counted), 2001n); // blocks 2000 and 2001 share that second
  assert.ok(calls <= 12, `${calls} reads`); // a steady chain: interpolation lands close
  assert.equal(await blockAtOrBefore(Number(GENESIS), HEAD, tsOf), 1n);
  assert.equal(await blockAtOrBefore(Number(GENESIS + 600_000n), HEAD, tsOf), HEAD.number); // after the head: the head
  assert.equal(await blockAtOrBefore(Number(GENESIS) - 1, HEAD, tsOf), null); // before the chain began
});

test("block at or before a time: an uneven chain (a long pause) still lands on the right block", async () => {
  // Blocks 0..999 one a second, then a 10,000 s pause, then one a second again.
  const uneven = async (n: bigint) => (n < 1000n ? n : n + 10_000n);
  const head = { number: 100_000n, timestamp: 110_000n };
  assert.equal(await blockAtOrBefore(5000, head, uneven), 999n); // inside the pause: the last block before it
  assert.equal(await blockAtOrBefore(11_500, head, uneven), 1500n);
  for (const t of [0, 1, 998, 10_999, 11_000, 109_999]) {
    const n = (await blockAtOrBefore(t, head, uneven))!;
    assert.ok((await uneven(n)) <= BigInt(t) && (n === head.number || (await uneven(n + 1n)) > BigInt(t)), `t=${t} → ${n}`);
  }
});

test("balance at a block: an operator that pruned that state is skipped for the next one", async () => {
  const pruned = { name: "blockdaemon", read: async () => { throw new Error("state at block #72538841 is pruned"); } };
  const good = { name: "circle", read: async (a: string, n: bigint) => (a === "0xabc" && n === 5n ? 42n : 0n) };
  assert.deepEqual(await balanceAt([pruned, good], "0xabc", 5n), { balance: 42n, source: "circle" });
});

test("balance at a block: when no operator has that state, it says so instead of guessing", async () => {
  const pruned = { name: "a", read: async () => { throw new Error("missing trie node"); } };
  const down = { name: "b", read: async () => { throw new Error("fetch failed"); } };
  const r = await balanceAt([pruned, down], "0xabc", 5n);
  assert.equal(r.balance, undefined);
  assert.match(r.error!, /no longer keep the state/);
  const r2 = await balanceAt([down], "0xabc", 5n);
  assert.match(r2.error!, /could not be read/);
});
