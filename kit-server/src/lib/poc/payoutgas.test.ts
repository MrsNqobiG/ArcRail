/** Gas on payouts is ArcRail's cost, not the merchant's (user: "ArcRail pays it"). */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  approvePurchase, approveSales, arcrailNetFees, balance, correctPastPayoutGas, createIntentCovering, createPurchase, createSales, emptyBooks,
  enableSettlement, markDuplicatePayout, observe, payoutGas, post, reconcile, recordBillPayment, recordSettlement, retainedFees, runClose, type Books,
} from "./books.ts";
import { usdc, w } from "./money.ts";

const COLLECTION = "0x00000000000000000000000000000000000c0111";
const MERCHANT = "0x00000000000000000000000000000000000d0222";
const PAYER = "0x1111111111111111111111111111111111111111";
const GAS = usdc("0.00042");
let n = 2200;
const tx = () => `0x${(++n).toString(16).padStart(64, "0")}`;
const balanced = (b: Books) => assert.equal(b.entries.reduce((s, e) => s + w(e.amount), 0n), 0n);

/** One invoice paid and paid out; the payout seen on chain with its gas. */
function paidOut() {
  const b = emptyBooks(COLLECTION);
  enableSettlement(b, MERCHANT);
  b.contacts.push({ id: "c1", name: "Café", kind: "customer" });
  const inv = createSales(b, { kind: "invoice", contactId: "c1", dueDate: "2099-01-01", lines: [{ description: "Latte", qty: 1, unit: usdc("0.10").toString(), vatBp: 1500, account: "4000" }] });
  approveSales(b, inv.id);
  const i = createIntentCovering(b, w(inv.total), inv.number, inv.id);
  observe(b, { txHash: tx(), block: n, from: PAYER, to: COLLECTION, amount: i.amount, at: new Date().toISOString(), direction: "in" });
  reconcile(b);
  const s = b.settlements![0]!;
  const out = tx();
  recordSettlement(b, s.id, out);
  observe(b, { txHash: out, block: n, from: COLLECTION, to: MERCHANT, amount: s.net, at: new Date().toISOString(), direction: "out", gas: GAS.toString() });
  reconcile(b);
  return { b, s, i, out };
}

test("payout gas is not posted to the merchant: ledger 1000 ends at zero, the gas is ArcRail's", () => {
  const { b, s, out } = paidOut();
  assert.equal(balance(b, "6100"), 0n, "no network fee on the merchant's books");
  assert.equal(balance(b, "1000"), 0n, "the merchant's collection balance does not drift");
  assert.equal(w(s.gas!), GAS);
  assert.equal(payoutGas(b), GAS);
  assert.equal(arcrailNetFees(b), retainedFees(b) - GAS);
  assert.match(b.observed.find((o) => o.txHash === out)!.rule!, /ArcRail/);
  balanced(b);
});

test("the close compares the chain with the merchant ledger plus ArcRail's net fees", () => {
  const { b, i, s } = paidOut();
  const onChain = w(i.amount) - w(s.net) - GAS; // what the collection wallet holds
  assert.equal(runClose(b, onChain - arcrailNetFees(b)).ok, true);
});

test("bill gas stays the merchant's (from the operating wallet)", () => {
  const { b } = paidOut();
  b.contacts.push({ id: "s1", name: "Cloud Host", kind: "supplier" });
  post(b, "Payouts received earlier", [{ account: "1020", amount: usdc("0.10") }, { account: "3000", amount: -usdc("0.10") }]);
  const bill = createPurchase(b, { kind: "bill", contactId: "s1", dueDate: "2099-01-01", lines: [{ description: "Feed", qty: 1, unit: usdc("0.04").toString(), vatBp: 0, account: "6200" }] });
  approvePurchase(b, bill.id);
  recordBillPayment(b, bill.id, w(bill.total), "1020", tx(), undefined, GAS);
  assert.equal(balance(b, "6100"), GAS);
  assert.equal(payoutGas(b), GAS, "the bill's gas is not counted as ArcRail's");
});

test("a duplicate payout's gas is ArcRail's too: marking it books no network fee to the merchant", () => {
  const { b, s } = paidOut();
  const dup = tx();
  observe(b, { txHash: dup, block: n, from: COLLECTION, to: MERCHANT, amount: s.net, at: new Date().toISOString(), direction: "out", gas: GAS.toString() });
  reconcile(b);
  const r = markDuplicatePayout(b, b.exceptions.find((e) => e.txHash === dup)!.id);
  assert.equal(balance(b, "6100"), 0n);
  assert.equal(balance(b, "2150"), 0n);
  assert.equal(balance(b, "1000"), -w(s.net), "only the duplicated amount (to be refunded) has left the merchant's collection balance");
  assert.equal(w(r.gas!), GAS);
  assert.equal(payoutGas(b), 2n * GAS);
  balanced(b);
});

test("one correction journal reverses payout gas booked to the merchant before, once", () => {
  const { b, s, out } = paidOut();
  // As the books were before this change: gas posted Dr 6100 / Cr 1000 and not tracked on the settlement.
  s.gas = undefined;
  post(b, `Outbound ${out.slice(0, 10)} settlement gas`, [{ account: "6100", amount: GAS }, { account: "1000", amount: -GAS }], out);
  assert.equal(balance(b, "1000"), -GAS);
  const entries = b.entries.length;
  assert.equal(correctPastPayoutGas(b), GAS);
  assert.equal(balance(b, "1000"), 0n);
  assert.equal(balance(b, "6100"), 0n);
  assert.equal(w(s.gas!), GAS, "now counted as ArcRail's");
  assert.equal(b.entries.length, entries + 2, "one journal, two lines");
  assert.ok(b.entries.at(-1)!.memo.startsWith("Correction: payout gas is ArcRail's cost"));
  assert.equal(correctPastPayoutGas(b), 0n, "idempotent");
  balanced(b);
});
