/** Receipts coded by a bank rule are paid out to the merchant like invoice payments (user: "Yes, pay them out"). */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addBankRule, applyBankRules, backfillSettlements, balance, beginSettlement, emptyBooks, enableSettlement, feeSplit, markSettlementRefused,
  nextSettlementRequestId, observe, reconcile, recordSettlement, retainedFees, runClose, type Books,
} from "./books.ts";
import { paymentPipeline } from "./pipeline.ts";
import { usdc, w } from "./money.ts";

const COLLECTION = "0x00000000000000000000000000000000000c0111";
const MERCHANT = "0x00000000000000000000000000000000000d0222";
const STALL = "0x2222222222222222222222222222222222222222";
let n = 6600;
const tx = () => `0x${(++n).toString(16).padStart(64, "0")}`;
const balanced = (b: Books) => assert.equal(b.entries.reduce((s, e) => s + w(e.amount), 0n), 0n);

function books(settle = true) {
  const b = emptyBooks(COLLECTION);
  if (settle) { enableSettlement(b, MERCHANT); b.settlement!.gasQuote = { perGas: "0", source: "local", at: "" }; } // free gas: every payout instant (batching is tested in batch.test.ts)
  return b;
}
function receive(b: Books, amount: bigint, from = STALL) {
  const h = tx();
  observe(b, { txHash: h, block: n, from, to: COLLECTION, amount: amount.toString(), at: new Date().toISOString(), direction: "in" });
  reconcile(b);
  return h;
}

test("a receipt coded by a bank rule queues one payout, with the same fee and accounts as an invoice payment", () => {
  const b = books();
  const rule = addBankRule(b, { name: "Market stall", from: STALL, account: "4100" });
  const h = receive(b, usdc("0.03"));
  reconcile(b);
  assert.equal(b.settlements!.length, 1, "once per receipt");
  const s = b.settlements![0]!;
  assert.equal(s.receiptTx, h);
  assert.equal(s.ruleId, rule.id);
  assert.equal(s.intentId, undefined);
  const { fee, net } = feeSplit(usdc("0.03"), b.settlement!.feeBp);
  assert.equal(w(s.fee), fee);
  assert.equal(w(s.net), net);
  assert.equal(balance(b, "6300"), fee);
  assert.equal(balance(b, "4100"), -usdc("0.03"));
  balanced(b);
});

test("Apply to suspense: a receipt a new rule codes gets its payout queued then", () => {
  const b = books();
  const h = receive(b, usdc("0.02"));
  assert.equal((b.settlements ?? []).length, 0, "an unmatched receipt is not paid out");
  addBankRule(b, { name: "Stall", from: STALL, account: "4100" });
  assert.equal(applyBankRules(b), 1);
  assert.equal(b.settlements!.length, 1);
  assert.equal(b.settlements![0]!.receiptTx, h);
  assert.equal(applyBankRules(b), 0);
  assert.equal(b.settlements!.length, 1);
  balanced(b);
});

test("it goes through the same write-ahead, refusal and payout path", () => {
  const b = books();
  addBankRule(b, { name: "Stall", from: STALL, account: "4100" });
  receive(b, usdc("0.03"));
  const s = b.settlements![0]!;
  beginSettlement(b, s.id, nextSettlementRequestId(s));
  markSettlementRefused(b, s.id, "Hourly cap reached.");
  assert.equal(s.status, "queued");
  beginSettlement(b, s.id, nextSettlementRequestId(s));
  recordSettlement(b, s.id, tx());
  assert.equal(balance(b, "1020"), w(s.net));
  balanced(b);
});

test("rule-coded receipts from before settlement show no_payout and can be backfilled once", () => {
  const b = books(false);
  addBankRule(b, { name: "Stall", from: STALL, account: "4100" });
  const h = receive(b, usdc("0.02"));
  enableSettlement(b, MERCHANT);
  let row = paymentPipeline(b).find((r) => r.id === h)!;
  assert.ok(row.flags.some((f) => f.kind === "no_payout" && f.tx === h));
  const added = backfillSettlements(b);
  assert.deepEqual(added.map((s) => s.receiptTx), [h]);
  assert.deepEqual(backfillSettlements(b, h), []);
  row = paymentPipeline(b).find((r) => r.id === h)!;
  assert.ok(!row.flags.some((f) => f.kind === "no_payout"));
});

test("the tracker's bank-rule row has fee, payout and settled stages, worded like invoice payments", () => {
  const b = books();
  addBankRule(b, { name: "Stall", from: STALL, account: "4100" });
  const h = receive(b, usdc("0.03"));
  let row = paymentPipeline(b).find((r) => r.id === h)!;
  assert.deepEqual(row.stages.map((s) => s.key), ["paid", "matched", "fee", "payout", "settled"]);
  assert.equal(row.stages.find((s) => s.key === "matched")!.note, "by bank rule");
  assert.equal(row.current, "payout");
  assert.match(row.status, /payout queued/i);
  assert.equal(row.inProgress, true);
  const s = b.settlements![0]!;
  const out = tx();
  recordSettlement(b, s.id, out);
  row = paymentPipeline(b).find((r) => r.id === h)!;
  assert.equal(row.status, "Payout sent, waiting for chain confirmation");
  observe(b, { txHash: out, block: n, from: COLLECTION, to: MERCHANT, amount: s.net, at: new Date().toISOString(), direction: "out", gas: "1" });
  reconcile(b);
  row = paymentPipeline(b).find((r) => r.id === h)!;
  assert.equal(row.current, "done");
  assert.equal(row.status, "Settled");
  assert.ok(row.txs.includes(out), "the payout belongs to the receipt's row");
  assert.equal(paymentPipeline(b).filter((r) => r.id === out).length, 0, "no separate row for the payout");
});

test("the daily close still balances: retained fees include these", () => {
  const b = books();
  addBankRule(b, { name: "Stall", from: STALL, account: "4100" });
  receive(b, usdc("0.03"));
  const s = b.settlements![0]!;
  recordSettlement(b, s.id, tx());
  const onChain = usdc("0.03") - w(s.net); // what the collection wallet holds after paying out
  assert.equal(runClose(b, onChain - retainedFees(b)).ok, true);
});
