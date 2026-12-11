/** Bills pay from the merchant's operating wallet (1020, the desk wallet on testnet), not the collection wallet. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { approvePurchase, balance, createPurchase, emptyBooks, enableSettlement, observe, post, reconcile, recordBillPayment, routedBills, runClose, type Books } from "./books.ts";
import { operatingAvailable } from "./caps.ts";
import { paymentPipeline } from "./pipeline.ts";
import { usdc, w } from "./money.ts";
import { GAS_RESERVE_WEI } from "../arcrail/policy.ts";

const COLLECTION = "0x00000000000000000000000000000000000c0111";
const OPERATING = "0x00000000000000000000000000000000000d0222";
let n = 5500;
const tx = () => `0x${(++n).toString(16).padStart(64, "0")}`;
const balanced = (b: Books) => assert.equal(b.entries.reduce((s, e) => s + w(e.amount), 0n), 0n);

function withBill() {
  const b = emptyBooks(COLLECTION);
  enableSettlement(b, OPERATING);
  post(b, "Payouts received earlier", [{ account: "1020", amount: usdc("0.50") }, { account: "3000", amount: -usdc("0.50") }]);
  b.contacts.push({ id: "s1", name: "Cloud Host", kind: "supplier" });
  const bill = createPurchase(b, { kind: "bill", contactId: "s1", dueDate: "2099-01-01", lines: [{ description: "Data feed", qty: 1, unit: usdc("0.04").toString(), vatBp: 1500, account: "6200" }] });
  approvePurchase(b, bill.id);
  return { b, bill };
}

test("a bill paid from the operating wallet posts Dr AP / Cr 1020, and its gas Dr 6100 / Cr 1020", () => {
  const { b, bill } = withBill();
  const h = tx();
  recordBillPayment(b, bill.id, w(bill.total), "1020", h, undefined, usdc("0.00042"));
  assert.equal(bill.status, "paid");
  assert.equal(bill.paidFrom, "1020");
  assert.equal(balance(b, "2000"), 0n);
  assert.equal(balance(b, "1020"), usdc("0.50") - w(bill.total) - usdc("0.00042"));
  assert.equal(balance(b, "6100"), usdc("0.00042"));
  assert.equal(balance(b, "1000"), 0n, "the collection wallet is not touched");
  balanced(b);
});

test("the bill's transfer arriving in the collection wallet is that bill's payment: no receipt, fee, payout or exception", () => {
  const { b, bill } = withBill();
  const h = tx();
  recordBillPayment(b, bill.id, w(bill.total), "1020", h);
  observe(b, { txHash: h, block: n, from: OPERATING, to: COLLECTION, amount: bill.total, at: new Date().toISOString(), direction: "in" });
  reconcile(b);
  reconcile(b);
  const o = b.observed.find((x) => x.txHash === h)!;
  assert.equal(o.outcome, "matched");
  assert.match(o.rule!, new RegExp(`bill ${bill.number}.*operating wallet.*testnet routing`));
  assert.equal(b.exceptions.length, 0);
  assert.equal((b.settlements ?? []).length, 0);
  assert.equal(balance(b, "1000"), 0n, "not a customer receipt");
  assert.equal(balance(b, "2150"), 0n);
  balanced(b);
  const row = paymentPipeline(b).find((r) => r.id === bill.id)!;
  assert.equal(row.current, "done");
  assert.match(row.stages.find((s) => s.key === "paid")!.note!, /operating wallet/);
});

test("the daily close leaves bill money routed into the collection wallet out, like retained fees", () => {
  const { b, bill } = withBill();
  recordBillPayment(b, bill.id, w(bill.total), "1020", tx());
  assert.equal(routedBills(b), w(bill.total));
  const onChain = balance(b, "1000") + routedBills(b); // what the collection wallet now holds
  assert.equal(runClose(b, onChain - routedBills(b)).ok, true);
});

test("a bill may spend only what the operating wallet holds: the 1020 balance, and on chain less the gas reserve", () => {
  assert.equal(operatingAvailable(usdc("0.30"), usdc("19")), usdc("0.30"));
  assert.equal(operatingAvailable(usdc("0.30"), usdc("0.10")), usdc("0.10") - GAS_RESERVE_WEI);
  assert.equal(operatingAvailable(usdc("0.30"), GAS_RESERVE_WEI / 2n), 0n);
  assert.equal(operatingAvailable(-usdc("0.01"), usdc("19")), 0n);
});

import { dashboard } from "./reports.ts";

test("the dashboard shows the operating wallet next to the collection wallet, with plain labels", () => {
  const { b } = withBill();
  const ws = dashboard(b).wallets;
  const col = ws.find((x) => x.code === "1000")!, op = ws.find((x) => x.code === "1020")!;
  assert.equal(col.label, "Collection wallet: customers pay in here");
  assert.equal(op.label, "Operating wallet: your payouts land here; bills are paid from it");
  assert.equal(op.ledger, usdc("0.50"));
  assert.ok(ws.findIndex((x) => x.code === "1020") === ws.findIndex((x) => x.code === "1000") + 1, "side by side");
});
