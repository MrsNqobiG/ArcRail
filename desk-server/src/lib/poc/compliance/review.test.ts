/** Screening: the manual-review queue on top of the existing holds, and one log of every automatic and human decision. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { assess, createIntent, emptyBooks, observe, reconcile, releaseHeld, type Books, type Screening } from "../books.ts";
import { usdc, w } from "../money.ts";
import { decideReview, reviewCleared, reviewQueue, screeningLog } from "./review.ts";

const WALLET = "0x00000000000000000000000000000000000c0111";
const PAYER = "0x3333333333333333333333333333333333333333";
let n = 7000;
const tx = () => `0x${(++n).toString(16).padStart(64, "0")}`;
const review: Screening = { source: "Circle Compliance Engine", verdict: "review", detail: "test suffix" };

function held(): { b: Books; h: string } {
  const b = emptyBooks(WALLET);
  const i = createIntent(b, usdc("0.1"), "Quick sale");
  const h = tx();
  observe(b, { txHash: h, block: n, from: PAYER, to: WALLET, amount: i.amount, at: new Date().toISOString(), direction: "in" });
  reconcile(b, new Date(), new Set(), { [PAYER]: review }); // Circle says review: held
  return { b, h };
}

test("a receipt held for review is in the queue with its reasons and the screening source", () => {
  const { b, h } = held();
  const q = reviewQueue(b);
  assert.equal(q.length, 1);
  assert.equal(q[0]!.subject, h);
  assert.equal(q[0]!.kind, "inbound");
  assert.ok(q[0]!.reasons.some((r) => r.includes("Circle Compliance Engine")));
});

test("release: needs a reason and a reviewer, releases the hold into matching, and is logged against the risk decision", () => {
  const { b, h } = held();
  const riskId = reviewQueue(b)[0]!.riskId;
  assert.throws(() => decideReview(b, { riskId, outcome: "released", reason: " ", by: "Nqobile" }), /reason/);
  assert.throws(() => decideReview(b, { riskId, outcome: "released", reason: "Known customer", by: "" }), /who/);
  const d = decideReview(b, { riskId, outcome: "released", reason: "Known customer", by: "Ops" });
  assert.equal(d.subject, h);
  assert.equal(b.observed[0]!.outcome, "matched");
  assert.equal(reviewQueue(b).length, 0);
  assert.throws(() => decideReview(b, { riskId, outcome: "rejected", reason: "x", by: "y" }), /already decided/);
});

test("reject: the receipt becomes blocked, the money stays in 2160, and it can never be allocated or paid out", () => {
  const { b, h } = held();
  const riskId = reviewQueue(b)[0]!.riskId;
  decideReview(b, { riskId, outcome: "rejected", reason: "Could not confirm the payer", by: "Ops" });
  assert.equal(b.observed[0]!.outcome, "blocked");
  assert.match(b.observed[0]!.rule!, /rejected after review.*return the funds/i);
  assert.equal(b.entries.filter((e) => e.account === "2160").reduce((s, e) => s + w(e.amount), 0n), -w(b.observed[0]!.amount));
  assert.equal(b.exceptions.filter((e) => e.txHash === h).length, 0, "no allocatable exception");
  assert.throws(() => releaseHeld(b, h), /Not held/);
  assert.equal(b.settlements?.length ?? 0, 0);
  assert.equal(reviewQueue(b).length, 0);
});

test("a released payout is not queued again when the next attempt is assessed again", () => {
  const b = emptyBooks(WALLET);
  const r = assess(b, { kind: "payout", counterparty: PAYER, amount: usdc("0.01"), subject: "bill_3", screen: review });
  decideReview(b, { riskId: r.id, outcome: "released", reason: "Supplier verified", by: "Ops" });
  assess(b, { kind: "payout", counterparty: PAYER, amount: usdc("0.01"), subject: "bill_3", screen: review });
  assert.equal(reviewQueue(b).length, 0);
});

test("a payout held for review is queued too, and a release clears that subject for the next attempt", () => {
  const b = emptyBooks(WALLET);
  const r = assess(b, { kind: "payout", counterparty: PAYER, amount: usdc("0.01"), subject: "bill_1", screen: review });
  assert.equal(r.decision, "review");
  assert.equal(reviewQueue(b)[0]!.subject, "bill_1");
  assert.equal(reviewCleared(b, "bill_1"), false);
  decideReview(b, { riskId: r.id, outcome: "released", reason: "Supplier verified", by: "Ops" });
  assert.equal(reviewCleared(b, "bill_1"), true);
  assert.equal(reviewQueue(b).length, 0);
});

test("a block is final: never in the review queue, but in the log", () => {
  const b = emptyBooks(WALLET);
  const r = assess(b, { kind: "payout", counterparty: PAYER, amount: usdc("0.01"), subject: "bill_2", screen: { ...review, verdict: "denied" } });
  assert.equal(r.decision, "block");
  assert.equal(reviewQueue(b).length, 0);
  assert.throws(() => decideReview(b, { riskId: r.id, outcome: "released", reason: "x", by: "y" }), /not waiting for review/);
  assert.equal(screeningLog(b)[0]!.decision, "block");
});

test("the screening log has every automatic decision and every human one, in time order, naming who decided", () => {
  const { b } = held();
  const riskId = reviewQueue(b)[0]!.riskId;
  decideReview(b, { riskId, outcome: "released", reason: "Known customer", by: "Ops" }, new Date(Date.now() + 1000));
  const log = screeningLog(b);
  assert.deepEqual(log.map((l) => l.by), ["ArcRail rules", "Ops"]);
  assert.ok(log.some((l) => l.by === "Ops" && l.decision === "released" && l.reason === "Known customer"));
  for (let i = 1; i < log.length; i++) assert.ok(log[i - 1]!.at <= log[i]!.at);
});
