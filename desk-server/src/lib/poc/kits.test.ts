import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { MAX_TRANSFER_WEI } from "../arcrail/policy.ts";
import { fileLedger, HourWindow, kitAmount, kitSigner, parseKitRequest, swapFloor } from "./kits.ts";
import { usdc } from "./money.ts";

test("kitAmount: decimal string in, 6-dp string for the kit, bigint wei kept", () => {
  assert.deepEqual(kitAmount("0.5"), { wei: usdc("0.5"), kit: "0.500000" });
  assert.deepEqual(kitAmount("1"), { wei: usdc("1"), kit: "1.000000" });
  assert.deepEqual(kitAmount("0.000001"), { wei: usdc("0.000001"), kit: "0.000001" });
});

test("kitAmount: refuses zero, negatives, junk, more than 6 decimals, and anything over the per-transfer cap", () => {
  for (const bad of ["0", "-1", "abc", "", "0.0000001", "1e3"]) assert.throws(() => kitAmount(bad), Error, bad);
  assert.throws(() => kitAmount("1.000001"), /cap/);
  assert.equal(kitAmount("1").wei, MAX_TRANSFER_WEI);
});

const memLedger = () => { let saved = "[]"; return { read: () => saved, write: (s: string) => { saved = s; } }; };

test("HourWindow: rolling hourly cap across kit actions", () => {
  const h = new HourWindow(memLedger(), usdc("2"));
  const t0 = 1_000_000;
  h.take(usdc("1"), t0);
  h.take(usdc("1"), t0 + 1000);
  assert.throws(() => h.take(usdc("0.000001"), t0 + 2000), /hourly cap/);
  h.take(usdc("1"), t0 + 3600_000 + 1); // first one aged out
});

test("HourWindow: the spent-this-hour ledger survives a restart", () => {
  const store = memLedger();
  const t0 = 5_000_000;
  new HourWindow(store, usdc("2")).take(usdc("1.5"), t0);
  const afterRestart = new HourWindow(store, usdc("2")); // fresh process, same store
  assert.throws(() => afterRestart.take(usdc("0.6"), t0 + 10), /hourly cap/);
  afterRestart.take(usdc("0.5"), t0 + 20);
  assert.equal(afterRestart.spent(t0 + 30), usdc("2"));
});

test("HourWindow: a refused take is not recorded; amounts stored as wei strings", () => {
  const store = memLedger();
  const h = new HourWindow(store, usdc("1"));
  assert.throws(() => h.take(usdc("1.5"), 1));
  assert.equal(store.read(), "[]");
  h.take(usdc("0.25"), 2);
  assert.deepEqual(JSON.parse(store.read()), [{ at: 2, wei: usdc("0.25").toString() }]);
});

test("HourWindow: an unreadable ledger refuses rather than resetting the cap", () => {
  const h = new HourWindow({ read: () => "{not json", write: () => undefined }, usdc("5"));
  assert.throws(() => h.take(usdc("0.1"), 1), /ledger/);
});

test("fileLedger: real file round-trip (restart = new ledger object on the same path)", () => {
  const dir = mkdtempSync(join(tmpdir(), "kitledger-"));
  const path = join(dir, "poc-kit-ledger.json");
  new HourWindow(fileLedger(path), usdc("1")).take(usdc("0.75"), 100);
  assert.throws(() => new HourWindow(fileLedger(path), usdc("1")).take(usdc("0.5"), 200), /hourly cap/);
});

test("kitSigner: Circle wallet when API key, entity secret and kit wallet address are all set", () => {
  const env = { CIRCLE_API_KEY: "TEST_API_KEY:a:b", CIRCLE_ENTITY_SECRET: "a".repeat(64), CIRCLE_KIT_ADDRESS: "0x" + "1".repeat(40), ARC_KIT_KEY: "0x" + "2".repeat(64) };
  const s = kitSigner(env);
  assert.equal(s.mode, "circle");
  assert.equal(s.mode === "circle" && s.address, env.CIRCLE_KIT_ADDRESS);
});

test("kitSigner: no Circle kit wallet configured -> ARC_KIT_KEY fallback, else none", () => {
  assert.equal(kitSigner({ CIRCLE_API_KEY: "k", ARC_KIT_KEY: "0x" + "2".repeat(64) }).mode, "key");
  const none = kitSigner({});
  assert.equal(none.mode, "none");
});

test("kitSigner: a half-set or malformed Circle kit config refuses instead of falling back", () => {
  const partial = kitSigner({ CIRCLE_KIT_ADDRESS: "0x" + "1".repeat(40), ARC_KIT_KEY: "0x" + "2".repeat(64) });
  assert.equal(partial.mode, "broken");
  assert.match(partial.mode === "broken" ? partial.problems.join() : "", /CIRCLE_API_KEY.*missing|CIRCLE_ENTITY_SECRET.*missing/);
  const bad = kitSigner({ CIRCLE_API_KEY: "k", CIRCLE_ENTITY_SECRET: "zz", CIRCLE_KIT_ADDRESS: "nope" });
  assert.equal(bad.mode, "broken");
  assert.equal(kitSigner({ ARC_KIT_KEY: "0x12" }).mode, "broken");
});

test("swapFloor: smallest routable rung of the ladder; above the cap when none routes", () => {
  assert.deepEqual(swapFloor([["0.1", false], ["0.25", false], ["0.5", true], ["1", true]]), { min: "0.5", aboveCap: false });
  assert.deepEqual(swapFloor([["0.1", false], ["1", false]]), { min: null, aboveCap: true });
});

test("parseKitRequest: only known ops, tokens and destination chains", () => {
  assert.deepEqual(parseKitRequest({ op: "swap", tokenIn: "USDC", tokenOut: "EURC", amount: "0.1" }), { op: "swap", tokenIn: "USDC", tokenOut: "EURC", amount: "0.1", execute: false });
  assert.deepEqual(parseKitRequest({ op: "swap", tokenIn: "EURC", tokenOut: "USDC", amount: "0.1", execute: true }).execute, true);
  assert.throws(() => parseKitRequest({ op: "swap", tokenIn: "USDC", tokenOut: "USDC", amount: "0.1" }), /pair/);
  assert.throws(() => parseKitRequest({ op: "swap", tokenIn: "USDC", tokenOut: "BTC", amount: "0.1" }), /pair/);
  assert.equal(parseKitRequest({ op: "bridge", to: "Base_Sepolia", amount: "0.1" }).op, "bridge");
  assert.throws(() => parseKitRequest({ op: "bridge", to: "Ethereum", amount: "0.1" }), /destination/);
  assert.equal(parseKitRequest({ op: "deposit", amount: "0.1" }).op, "deposit");
  assert.throws(() => parseKitRequest({ op: "send", amount: "0.1" }), /Unknown/);
});
