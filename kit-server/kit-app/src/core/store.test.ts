import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { emptyState, newRequest } from "./state.ts";
import { fileStore, withLock } from "./store.ts";

const dir = () => mkdtempSync(join(tmpdir(), "kit-app-"));

test("a missing store is empty; what is written is read back", () => {
  const store = fileStore(join(dir(), "kit-app.json"));
  assert.deepEqual(store.read(), emptyState());
  const s = newRequest(emptyState(), { id: "a1", amount: "1", note: "n", now: 5 });
  store.write(s);
  assert.deepEqual(store.read(), s);
});

test("an unreadable store refuses instead of starting again empty", () => {
  const path = join(dir(), "kit-app.json");
  writeFileSync(path, "{not json");
  assert.throws(() => fileStore(path).read(), /unreadable/);
  writeFileSync(path, JSON.stringify({ requests: "no" }));
  assert.throws(() => fileStore(path).read(), /unreadable/);
});

test("the lock runs one holder at a time and is released after an error", () => {
  const lock = join(dir(), "x.lock");
  assert.equal(withLock(lock, () => 7), 7);
  assert.throws(() => withLock(lock, () => withLock(lock, () => 1, { waitMs: 50 })), /busy/);
  assert.throws(() => withLock(lock, () => { throw new Error("boom"); }), /boom/);
  assert.equal(withLock(lock, () => 8), 8);
});

test("a lock left behind by a crashed run is taken over once it is stale", () => {
  const lock = join(dir(), "x.lock");
  writeFileSync(lock, "old");
  assert.equal(withLock(lock, () => 9, { staleMs: 0 }), 9);
});

test("saved data from before swaps existed still loads, and new actions are kept", () => {
  const dir = mkdtempSync(join(tmpdir(), "kit-store-"));
  const path = join(dir, "s.json");
  writeFileSync(path, JSON.stringify({ requests: [], received: [], payouts: [], cursor: 5 }));
  const store = fileStore(path);
  assert.deepEqual(store.read().actions, []);
  const action = { id: "s1", kind: "swap" as const, wei: "5", capWei: "5", createdAt: 1, status: "running" as const };
  store.write({ ...store.read(), actions: [action] });
  assert.deepEqual(store.read().actions, [action]);
  writeFileSync(path, JSON.stringify({ requests: [], received: [], payouts: [], cursor: 5, actions: "bad" }));
  assert.throws(() => store.read(), /unreadable/);
});
