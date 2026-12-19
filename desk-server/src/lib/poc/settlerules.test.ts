/** Smart settlement (user: "rules approved"): instant when it pays for itself, else batched; a priced instant option; gas reserve from the live fee. */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  approveSales, balance, createIntentCovering, createSales, dueBatches, emptyBooks, enableSettlement, feeSplit, instantPayout, observe,
  reconcile, retainedFees, type Books,
} from "./books.ts";
import { expectedGas, gasReserve, instantLine, instantPrice, paysForItself, TRANSFER_GAS } from "./settlerules.ts";
import { GAS_RESERVE_WEI } from "../arcrail/policy.ts";
import { usdc, w } from "./money.ts";

const COLLECTION = "0x00000000000000000000000000000000000c0111";
const MERCHANT = "0x00000000000000000000000000000000000d0222";
const PAYER = "0x1111111111111111111111111111111111111111";
const T0 = Date.parse("2026-11-28T10:00:00Z");
const at = (min: number) => new Date(T0 + min * 60_000);
const GWEI_95 = "95238095238"; // 21,000 gas at this fee is just under 0.002 USDC
let n = 9900;
const tx = () => `0x${(++n).toString(16).padStart(64, "0")}`;
const balanced = (b: Books) => assert.equal(b.entries.reduce((s, e) => s + w(e.amount), 0n), 0n);

function books(perGas = GWEI_95) {
  const b = emptyBooks(COLLECTION);
  enableSettlement(b, MERCHANT);
  b.settlement!.gasQuote = { perGas, source: "circle", at: at(0).toISOString() };
  b.risk.reviewAbove = usdc("5").toString(); b.risk.blockAbove = usdc("5").toString(); b.risk.velocityCount = 100;
  b.contacts.push({ id: "c1", name: "Café", kind: "customer" });
  return b;
}
function pay(b: Books, unit: string, when: Date) {
  const inv = createSales(b, { kind: "invoice", contactId: "c1", dueDate: "2099-01-01", lines: [{ description: "Item", qty4: "10000", unit: usdc(unit).toString(), vatBp: 0, account: "4000" }] });
  approveSales(b, inv.id);
  const i = createIntentCovering(b, w(inv.total), inv.number, inv.id, 3600, when);
  const h = tx();
  observe(b, { txHash: h, block: n, from: PAYER, to: COLLECTION, amount: i.amount, at: when.toISOString(), direction: "in" });
  reconcile(b, when);
  return b.settlements!.find((s) => s.receiptTx === h)!;
}

test("expected gas is 21,000 × the live fee; the reserve never drops below the fixed one", () => {
  assert.equal(TRANSFER_GAS, 21_000n);
  assert.equal(expectedGas({ perGas: "1000000000", source: "local", at: "" }), 21_000n * 1_000_000_000n);
  assert.equal(gasReserve({ perGas: "1000000000", source: "local", at: "" }), GAS_RESERVE_WEI, "a cheap fee keeps the fixed reserve");
  assert.equal(gasReserve({ perGas: "200000000000", source: "circle", at: "" }), 21_000n * 200_000_000_000n, "above about 95 gwei the live fee wins");
  assert.equal(gasReserve(undefined), GAS_RESERVE_WEI);
});

test("rule 1: a payment pays out on its own only when its gas is at most a third of ArcRail's fee", () => {
  const gas = usdc("0.002");
  assert.equal(paysForItself(usdc("0.006"), gas), true);
  assert.equal(paysForItself(usdc("0.005999"), gas), false);
  const line = instantLine(150, gas);
  assert.equal(line, usdc("0.4"));
  assert.equal(paysForItself(feeSplit(line, 150).fee, gas), true);
  assert.equal(paysForItself(feeSplit(line - usdc("0.01"), 150).fee, gas), false);
});

test("rule 1 in the books: above the live line instant, below it batched", () => {
  const b = books();
  assert.equal(pay(b, "0.60", at(0)).batchId, undefined, "0.60 pays for itself at 95 gwei");
  assert.ok(pay(b, "0.10", at(1)).batchId, "0.10 does not: it is batched");
  const cheap = books("1000000000"); // 1 gwei: gas 0.000021, so even 0.01 pays for itself
  assert.equal(pay(cheap, "0.01", at(0)).batchId, undefined);
});

test("rule 2: a batch is due after 15 minutes, once its fees pay for its gas, or when sealed at the cap", () => {
  const b = books();
  const s1 = pay(b, "0.10", at(0));
  assert.deepEqual(dueBatches(b, at(14)), []);
  assert.deepEqual(dueBatches(b, at(15)).map((x) => x.id), [s1.batchId]);
  const b2 = books();
  pay(b2, "0.30", at(0));
  const s2 = pay(b2, "0.30", at(1)); // fees 0.0045 + 0.0045 ≥ 3 × 0.002
  assert.deepEqual(dueBatches(b2, at(1)).map((x) => x.id), [s2.batchId]);
});

test("rule 4: instant payout for a flat fee that covers the gas, priced before confirming", () => {
  const b = books();
  const s = pay(b, "0.10", at(0));
  const price = instantPrice(expectedGas(b.settlement!.gasQuote!));
  assert.ok(price >= expectedGas(b.settlement!.gasQuote!) && price % 10n ** 12n === 0n, "covers the gas, in whole micro-USDC");
  const netBefore = w(s.net), feeBefore = w(s.fee);
  assert.throws(() => instantPayout(b, s.id, price - 10n ** 12n), /price is now/);
  instantPayout(b, s.id, price);
  assert.equal(s.batchId, undefined, "out of its batch");
  assert.equal(w(s.net), netBefore - price);
  assert.equal(w(s.fee), feeBefore + price);
  assert.equal(w(s.instantFee!), price);
  assert.equal((b.batches ?? []).filter((x) => x.status === "open" && x.settlementIds.includes(s.id)).length, 0);
  assert.equal(retainedFees(b), feeBefore + price, "the instant fee stays in the collection wallet as ArcRail's");
  assert.equal(balance(b, "6300"), feeBefore + price);
  assert.throws(() => instantPayout(b, s.id, price), /not waiting in a batch/);
  balanced(b);
});

test("rule 4: refused when the payout is too small to carry the fee", () => {
  const b = books("2000000000000"); // 2,000 gwei: gas 0.042
  const s = pay(b, "0.03", at(0));
  assert.throws(() => instantPayout(b, s.id, instantPrice(expectedGas(b.settlement!.gasQuote!))), /too small/);
});
