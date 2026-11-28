import assert from "node:assert/strict";
import { test } from "node:test";
import { needsNewAttempt, payRequestId, riskUpdate, scrub } from "./apiguard.ts";
import { DEFAULT_RISK } from "./books.ts";
import { capMessage } from "./caps.ts";

test("request ids are stable per subject and amount paid, so a retry replays instead of paying twice", () => {
  assert.equal(payRequestId("pi_00068", 0n, 0), "poc-pi_00068-0");
  assert.equal(payRequestId("pi_00068", 0n, 0), payRequestId("pi_00068", 0n, 0));
  assert.notEqual(payRequestId("pi_00068", 0n, 0), payRequestId("pi_00068", 110000000000000000n, 0));
  assert.equal(payRequestId("bill_7", 5n, 2), "poc-bill_7-5-r2");
  assert.ok(payRequestId("x".repeat(200), 10n ** 30n, 9).length <= 80);
});

test("a new attempt only after the engine says the earlier one ended dropped or reverted", () => {
  assert.equal(needsNewAttempt({ ok: false, code: "DROPPED", replay: true }), true);
  assert.equal(needsNewAttempt({ ok: false, code: "REVERTED", replay: true }), true);
  assert.equal(needsNewAttempt({ ok: true, replay: true }), false);
  assert.equal(needsNewAttempt({ ok: false, code: "HOUR_CAP" }), false);
  assert.equal(needsNewAttempt({ ok: false, code: "DROPPED" }), false);
});

test("risk.update accepts known fields with sane values", () => {
  const r = riskUpdate(DEFAULT_RISK, { reviewAbove: "300000000000000000", velocityCount: 6, weights: { amount: 50 }, blocklist: ["0x" + "ab".repeat(20)] });
  assert.equal(r.reviewAbove, "300000000000000000");
  assert.equal(r.velocityCount, 6);
  assert.deepEqual(r.weights, { ...DEFAULT_RISK.weights, amount: 50 });
  assert.deepEqual(r.blocklist, ["0x" + "ab".repeat(20)]);
  assert.equal(r.blockAbove, DEFAULT_RISK.blockAbove);
});

test("risk.update refuses unknown keys, bad numbers and odd addresses", () => {
  const bad: unknown[] = [
    { evil: 1 },
    { weights: { sneaky: 1 } },
    { reviewAbove: "1.5" },
    { reviewAbove: -1 },
    { blockAbove: "1" + "0".repeat(40) },
    { reviewAbove: "2000000000000000000", blockAbove: "1000000000000000000" },
    { velocityCount: 0 },
    { velocityCount: 2.5 },
    { velocityWindowSec: 10 },
    { weights: { amount: 1000 } },
    { blocklist: ["not-an-address"] },
    { payoutAllowlist: "0xabc" },
    { blocklist: Array.from({ length: 501 }, (_, n) => "0x" + n.toString(16).padStart(40, "0")) },
    null,
    [],
  ];
  for (const b of bad) assert.throws(() => riskUpdate(DEFAULT_RISK, b), Error,JSON.stringify(b)?.slice(0, 60));
});

test("error text never carries a 32-byte hex string", () => {
  const key = "0x" + "1f".repeat(32);
  assert.equal(scrub(`signer failed for ${key} today`), "signer failed for 0x[redacted] today");
  assert.equal(scrub("plain"), "plain");
  assert.equal(scrub("x".repeat(500)).length, 300);
});

test("an unticked testnet notice gets its own message", () => {
  const m = capMessage({ code: "ACK_REQUIRED", stage: "notice", detail: "The testnet notice was not confirmed. Nothing was signed." });
  assert.equal(m.kind, "notice");
  assert.match(m.text, /tick/i);
});
