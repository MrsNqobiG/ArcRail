import assert from "node:assert/strict";
import { test } from "node:test";
import { capMessage, memoPart, memoRequestId, nextPart, planParts, roomFreesAt } from "./caps.ts";
import { tagOf } from "./books.ts";
import { MICRO, usdc } from "./money.ts";
import { HOUR_CAP_WEI, MAX_TRANSFER_WEI } from "../arcrail/policy.ts";

const MIN = 60_000;
const NOW = Date.parse("2026-11-27T12:00:00Z");
const ago = (m: number) => new Date(NOW - m * MIN).toISOString();

test("memo payments send the plain amount due, at most 1 USDC per transfer", () => {
  const due = usdc("0.23") + 1234n * MICRO;
  assert.equal(memoPart(due, 0n), due);
  assert.equal(memoPart(due, usdc("0.1")), due - usdc("0.1"));
  assert.equal(memoPart(due, due), null);
  assert.equal(memoPart(usdc("2.5"), 0n), MAX_TRANSFER_WEI);
  assert.equal(memoPart(usdc("2.5"), usdc("2")), usdc("0.5"));
});

test("memo request ids are stable per intent and amount paid", () => {
  assert.equal(memoRequestId("pi_00090", 0n, 0), "poc-memo-pi_00090-0");
  assert.equal(memoRequestId("pi_00090", 5n, 1), "poc-memo-pi_00090-5-r1");
  assert.ok(memoRequestId("x".repeat(200), 10n ** 30n, 9).length <= 80);
});

test("a first payment under the cap is the exact tagged amount", () => {
  const due = usdc("0.23") + 1234n * MICRO;
  assert.equal(nextPart(due, 0n, 1234), due);
  assert.deepEqual(planParts(due, 1234), [due]);
});

test("parts: each at most 1 USDC, every part but the last carries the tag, and they sum to exactly what is due", () => {
  for (const [base, tag] of [["2.50", 1234], ["1.00", 9999], ["7.31", 1], ["3.00", 5000], ["0.99", 9999]] as const) {
    const due = usdc(base) + BigInt(tag) * MICRO;
    const parts = planParts(due, tag);
    const sum = parts.reduce((a, b) => a + b, 0n);
    parts.forEach((p, k) => {
      assert.ok(p <= MAX_TRANSFER_WEI, `${base}: part ${p} over cap`);
      assert.ok(p > 0n);
      if (k < parts.length - 1) assert.equal(tagOf(p), tag, `${base}: part ${p} lost the tag`);
    });
    assert.equal(sum, due, `${base}: parts sum to ${sum}, not ${due}`);
  }
});

test("2.50 + tag 1234 splits into 0.991234, 0.991234 and the exact rest 0.518766", () => {
  const due = usdc("2.50") + 1234n * MICRO;
  assert.deepEqual(planParts(due, 1234), [usdc("0.991234"), usdc("0.991234"), usdc("0.518766")]);
});

test("the next part after a half payment finishes the intent", () => {
  const due = usdc("0.23") + 42n * MICRO;
  const half = usdc("0.11") + 42n * MICRO;
  const rest = nextPart(due, half, 42)!;
  assert.equal(half + rest, due, "the rest is exactly what is left: no credit");
  assert.equal(nextPart(due, due, 42), null);
});

test("room frees when the oldest sends in the window roll off", () => {
  const sends = [
    { at: ago(50), amountWei: usdc("1").toString(), status: "success" },
    { at: ago(40), amountWei: usdc("1").toString(), status: "success" },
    { at: ago(30), amountWei: usdc("1").toString(), status: "success" },
    { at: ago(20), amountWei: usdc("1").toString(), status: "success" },
    { at: ago(10), amountWei: usdc("0.9").toString(), status: "success" },
    { at: ago(5), amountWei: usdc("1").toString(), status: "reverted" },
    { at: ago(70), amountWei: usdc("1").toString(), status: "success" },
  ];
  const spent = usdc("4.9");
  // 0.5 needs 0.4 freed: the send 50 min ago rolls off in 10 min.
  assert.equal(roomFreesAt(sends, spent, usdc("0.5"), NOW), NOW + 10 * MIN);
  // 0.1 fits now.
  assert.equal(roomFreesAt(sends, spent, usdc("0.1"), NOW), NOW);
  // The list does not explain all of spent-this-hour: no invented time.
  assert.equal(roomFreesAt(sends, usdc("4.95"), usdc("0.5"), NOW), null);
});

test("per-transfer cap message names the amount and offers parts", () => {
  const m = capMessage({ code: "AMOUNT_CAP", stage: "policy", detail: "Per-transfer cap is 1.000000 USDC. Asked for 2.501234." }, { amountWei: usdc("2.501234") });
  assert.equal(m.kind, "per_transfer");
  assert.match(m.text, /2\.501234 USDC/);
  assert.match(m.text, /1\.000000 USDC/);
  assert.match(m.text, /parts/i);
});

test("hourly cap message says what was sent and when room frees up", () => {
  const m = capMessage(
    { code: "HOUR_CAP", stage: "policy", detail: "Hourly cap is 5.000000 USDC. Already sent 4.900000 this hour." },
    { amountWei: usdc("0.5"), spentThisHourWei: usdc("4.9"), freesAt: NOW + 10 * MIN, now: NOW },
  );
  assert.equal(m.kind, "hourly");
  assert.match(m.text, /5\.000000 USDC/);
  assert.match(m.text, /4\.900000/);
  assert.match(m.text, /0\.100000 USDC left/);
  assert.match(m.text, /10 min/);
  const unknown = capMessage({ code: "HOUR_CAP", stage: "policy", detail: "x" }, { amountWei: usdc("0.5"), spentThisHourWei: HOUR_CAP_WEI, freesAt: null, now: NOW });
  assert.match(unknown.text, /within the hour/);
  assert.match(unknown.text, /0\.000000 USDC left/);
});

test("gas reserve and gas cost refusals are told apart", () => {
  const bal = capMessage({ code: "INSUFFICIENT_FUNDS", stage: "balance", detail: "Balance is 0.100000 USDC. This send needs 0.230000 plus 0.002000 held back for gas." });
  assert.equal(bal.kind, "gas");
  assert.match(bal.title, /gas reserve/i);
  assert.match(bal.text, /0\.100000/);
  const sim = capMessage({ code: "INSUFFICIENT_FUNDS", stage: "simulate", detail: "Balance 0.231 cannot cover 0.23 plus 0.002 gas." });
  assert.match(sim.title, /network fee/i);
});

test("view-only and unknown refusals", () => {
  const v = capMessage({ code: "VIEW_ONLY", stage: "notice", detail: "This is a view-only copy." });
  assert.equal(v.kind, "view_only");
  assert.match(v.text, /Nothing was signed/);
  const o = capMessage({ code: "CHAIN_PIN", stage: "chain", detail: "The operator reported chain 1." });
  assert.equal(o.kind, "other");
  assert.match(o.text, /reported chain 1/);
});

/* ---------- live audit fixes ---------- */

test("an RPC failure gets a plain message, not the client library's error text", () => {
  const m = capMessage({ code: "RPC", stage: "chain", detail: "Request exceeds defined limit.\n\nStatus: 429\nURL: https://rpc.testnet.arc.io/\nDetails: rate limit exceeded\nVersion: viem@2.57.19" });
  assert.equal(m.kind, "network");
  assert.doesNotMatch(m.text, /viem|Status: 429|URL:/);
  assert.match(m.text, /busy|rate/i);
  assert.match(m.text, /Nothing was sent/);
});

test("any network failure from the engine reads plainly, whatever stage it stopped at", () => {
  for (const [code, stage, detail] of [
    ["SIMULATION_FAILED", "simulate", "Request exceeds defined limit.\n\nStatus: 429\nURL: https://rpc.testnet.arc.io/\nRequest body: {\"method\":\"eth_getTransactionCount\"}"],
    ["INTERNAL", "sign", "fetch failed"],
    ["RPC", "chain", "The request took too long to respond. Version: viem@2.57.19"],
    ["INTERNAL", "block", "read ECONNRESET"],
  ] as const) {
    const m = capMessage({ code, stage, detail });
    assert.equal(m.kind, "network", `${code}: ${detail.slice(0, 30)}`);
    assert.doesNotMatch(m.text, /viem|Status: 429|URL:|ECONNRESET|Request body/);
  }
  // A real simulation refusal is not a network problem: its own words stay.
  const real = capMessage({ code: "SIMULATION_FAILED", stage: "simulate", detail: "execution reverted: insufficient balance" });
  assert.equal(real.kind, "other");
  assert.match(real.text, /insufficient balance/);
});

test("a 5xx from an operator is a network failure; the text '5dd' is not", () => {
  const m = capMessage({ code: "SIMULATION_FAILED", stage: "simulate", detail: "HTTP request failed.\n\nStatus: 503\nURL: https://rpc.testnet.arc.io/" });
  assert.equal(m.kind, "network");
  assert.equal(capMessage({ code: "SIMULATION_FAILED", stage: "simulate", detail: "Status: 5dd something" }).kind, "other");
});
