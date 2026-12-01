/** The books' screening hook: an external verdict can only tighten the local risk decision. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { assess, createIntent, emptyBooks, observe, reconcile, type Books, type Screening } from "./books.ts";
import { usdc, w } from "./money.ts";

const WALLET = "0x00000000000000000000000000000000000c0111";
const PAYER = "0x2222222222222222222222222222222222222222";
let n = 1000;
const tx = () => `0x${(++n).toString(16).padStart(64, "0")}`;
const pay = (b: Books, amount: bigint, from = PAYER) => observe(b, { txHash: tx(), block: n, from, to: WALLET, amount: amount.toString(), at: new Date().toISOString(), direction: "in" });
const circle = (verdict: Screening["verdict"], detail = "rule X"): Screening => ({ source: "Circle Compliance Engine", verdict, detail });
const local = (detail = "CIRCLE_API_KEY not set"): Screening => ({ source: "local blocklist", verdict: "unavailable", detail });
const small = usdc("0.01");

test("no screening passed: decision and reasons are unchanged", () => {
  const b = emptyBooks(WALLET);
  const d = assess(b, { kind: "inbound", counterparty: PAYER, amount: small, subject: "s" });
  assert.equal(d.decision, "allow");
  assert.deepEqual(d.reasons, ["No rules triggered"]);
});

test("Circle approved: allowed, reasons name Circle as the source", () => {
  const b = emptyBooks(WALLET);
  const d = assess(b, { kind: "inbound", counterparty: PAYER, amount: small, subject: "s", screen: circle("approved", "no hits") });
  assert.equal(d.decision, "allow");
  assert.ok(d.reasons.some((r) => r.includes("Circle Compliance Engine") && r.includes("approved")));
});

test("Circle denied: blocked even when local rules pass", () => {
  const b = emptyBooks(WALLET);
  const d = assess(b, { kind: "payout", counterparty: PAYER, amount: small, subject: "s", screen: circle("denied", "Sanctions") });
  assert.equal(d.decision, "block");
  assert.ok(d.reasons.some((r) => r.includes("Circle Compliance Engine") && r.includes("Sanctions")));
});

test("Circle review: held for review", () => {
  const b = emptyBooks(WALLET);
  const d = assess(b, { kind: "inbound", counterparty: PAYER, amount: small, subject: "s", screen: circle("review") });
  assert.equal(d.decision, "review");
});

test("Circle approved never overrides the local blocklist", () => {
  const b = emptyBooks(WALLET);
  const d = assess(b, { kind: "inbound", counterparty: b.risk.blocklist[0]!, amount: small, subject: "s", screen: circle("approved") });
  assert.equal(d.decision, "block");
  assert.ok(d.reasons.includes("Counterparty is on the blocklist"));
});

test("Circle approved never overrides the amount cap", () => {
  const b = emptyBooks(WALLET);
  const d = assess(b, { kind: "payout", counterparty: PAYER, amount: w(b.risk.blockAbove) + 1n, subject: "s", screen: circle("approved") });
  assert.equal(d.decision, "block");
});

test("fallback: local blocklist decides and the reason says why Circle was not used", () => {
  const b = emptyBooks(WALLET);
  const ok = assess(b, { kind: "inbound", counterparty: PAYER, amount: small, subject: "s", screen: local() });
  assert.equal(ok.decision, "allow");
  assert.ok(ok.reasons.some((r) => r.includes("local blocklist") && r.includes("CIRCLE_API_KEY not set")));
  const bad = assess(b, { kind: "inbound", counterparty: b.risk.blocklist[0]!, amount: small, subject: "s", screen: local() });
  assert.equal(bad.decision, "block");
});

test("reconcile uses per-address screenings (case-insensitive) for inbound senders", () => {
  const b = emptyBooks(WALLET);
  const intent = createIntent(b, usdc("0.23"), "Quick sale");
  pay(b, w(intent.amount));
  const [o] = reconcile(b, new Date(), new Set(), { [PAYER.toUpperCase().replace("0X", "0x")]: circle("denied", "Sanctions") });
  assert.equal(o!.outcome, "blocked");
  assert.match(o!.rule!, /Circle Compliance Engine/);
  assert.equal(intent.status, "open");
});

test("reconcile without screenings behaves as before", () => {
  const b = emptyBooks(WALLET);
  const intent = createIntent(b, usdc("0.23"), "Quick sale");
  pay(b, w(intent.amount));
  assert.equal(reconcile(b)[0]!.outcome, "matched");
});
