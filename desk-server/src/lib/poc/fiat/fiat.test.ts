/** The fiat side: one interface, a labelled simulator behind it (user: "Add bank transfer too"). No real rand moves. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { nextBusinessDay } from "./calendar.ts";
import { createSimulator } from "./simulator.ts";
import { usdcToZarCents, zarCentsToUsdc } from "./fx.ts";
import type { FiatProvider } from "./provider.ts";
import { usdc } from "../money.ts";

test("T+1 is the next business day: weekends and South African public holidays are skipped", () => {
  assert.equal(nextBusinessDay("2026-11-26"), "2026-11-27"); // Thu -> Fri
  assert.equal(nextBusinessDay("2026-11-27"), "2026-11-30"); // Fri -> Mon
  assert.equal(nextBusinessDay("2026-11-28"), "2026-11-30"); // Sat -> Mon
  assert.equal(nextBusinessDay("2026-12-15"), "2026-12-17"); // 16 Dec, Day of Reconciliation
  assert.equal(nextBusinessDay("2026-12-24"), "2026-12-28"); // 25 Dec, 26 Dec (Sat), then Mon
  assert.equal(nextBusinessDay("2026-12-31"), "2027-01-04"); // 1 Jan (Fri), weekend
});

test("the demo FX rate converts exactly, in bigint: rand cents <-> USDC micro, no floats", () => {
  assert.equal(zarCentsToUsdc(18100n, "18.10"), usdc("10")); // R181.00 = 10 USDC
  assert.equal(usdcToZarCents(usdc("10"), "18.10"), 18100n);
  assert.equal(zarCentsToUsdc(100n, "18.10"), usdc("0.055248")); // R1.00, floored to the micro
  assert.equal(usdcToZarCents(usdc("0.01"), "18.10"), 18n); // 0.181 rand, rounded to the cent
});

function sim(): FiatProvider {
  let n = 0;
  return createSimulator({ id: () => `sim_${++n}` });
}

test("the simulator says it is a simulation on everything it returns", () => {
  const p = sim();
  assert.equal(p.simulated, true);
  assert.match(p.name, /simulat/i);
  const c = p.collect({ method: "card", amountCents: 5000n, reference: "ARC-1234" }, new Date("2026-11-28T10:00:00Z"));
  assert.equal(c.simulated, true);
});

test("instant EFT and card are paid at once; a bank transfer waits for a deposit with its reference", () => {
  const p = sim();
  const at = new Date("2026-11-28T10:00:00Z");
  assert.equal(p.collect({ method: "instant_eft", amountCents: 5000n, reference: "ARC-1" }, at).status, "paid");
  assert.equal(p.collect({ method: "card", amountCents: 5000n, reference: "ARC-2" }, at).status, "paid");
  const bt = p.collect({ method: "bank_transfer", amountCents: 5000n, reference: "ARC-3" }, at);
  assert.equal(bt.status, "pending");
  assert.equal(bt.paidAt, undefined);
});

test("a simulated bank deposit is matched by its reference; an unknown reference is reported, not guessed", () => {
  const p = sim();
  const at = new Date("2026-11-28T10:00:00Z");
  const bt = p.collect({ method: "bank_transfer", amountCents: 5000n, reference: "ARC-3" }, at);
  const hit = p.deposit({ reference: "arc-3 ", amountCents: 5000n }, at);
  assert.equal(hit.matched?.id, bt.id);
  assert.equal(hit.matched?.status, "paid");
  const miss = p.deposit({ reference: "ARC-999", amountCents: 1200n }, at);
  assert.equal(miss.matched, null);
  assert.match(miss.reason!, /no open bank transfer/i);
});

test("rand payouts are scheduled for T+1 and released only on or after that business day", () => {
  const p = sim();
  const po = p.schedulePayout({ amountCents: 9850n, accountName: "Merchant bank (SIMULATED)", reference: "stl_1" }, new Date("2026-11-27T15:00:00Z"));
  assert.equal(po.valueDate, "2026-11-30");
  assert.equal(po.status, "scheduled");
  assert.deepEqual(p.releaseDue(new Date("2026-11-29T12:00:00Z")).map((x) => x.id), []);
  const out = p.releaseDue(new Date("2026-11-30T08:00:00Z"));
  assert.deepEqual(out.map((x) => x.id), [po.id]);
  assert.equal(out[0]!.status, "paid");
  assert.deepEqual(p.releaseDue(new Date("2026-12-01T08:00:00Z")), [], "released once");
});

test("the simulator's state round-trips through JSON, so the books can persist it", () => {
  const p = sim();
  p.collect({ method: "bank_transfer", amountCents: 5000n, reference: "ARC-9" }, new Date("2026-11-28T10:00:00Z"));
  const again = createSimulator({ id: () => "x", state: JSON.parse(JSON.stringify(p.state(), (_k, v) => (typeof v === "bigint" ? v.toString() : v))) });
  assert.equal(again.deposit({ reference: "ARC-9", amountCents: 5000n }, new Date()).matched?.status, "paid");
});
