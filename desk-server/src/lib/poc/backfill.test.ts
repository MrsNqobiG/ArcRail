import assert from "node:assert/strict";
import { test } from "node:test";
import { approveSales, backfillSettlements, balance, createIntent, createSales, emptyBooks, enableSettlement, feeSplit, observe, reconcile, type Books } from "./books.ts";
import { usdc, w } from "./money.ts";

const WALLET = "0x00000000000000000000000000000000000c0111";
const MERCHANT = "0x00000000000000000000000000000000000d0222";
const PAYER = "0x1111111111111111111111111111111111111111";
let n = 7000;
const tx = () => `0x${(++n).toString(16).padStart(64, "0")}`;
const balanced = (b: Books) => assert.equal(b.entries.reduce((s, e) => s + w(e.amount), 0n), 0n);

/** Two invoices paid while instant settlement was still off, then settlement switched on. */
function paidBeforeSettlement() {
  const b = emptyBooks(WALLET);
  b.contacts.push({ id: "c1", name: "Café", kind: "customer" });
  const receipts: string[] = [];
  for (const unit of ["0.20", "0.40"]) {
    const inv = createSales(b, { kind: "invoice", contactId: "c1", dueDate: "2099-01-01", lines: [{ description: "Latte", qty: 1, unit: usdc(unit).toString(), vatBp: 1500, account: "4000" }] });
    approveSales(b, inv.id);
    const i = createIntent(b, w(inv.total), inv.number, inv.id);
    const h = tx();
    observe(b, { txHash: h, block: n, from: PAYER, to: WALLET, amount: i.amount, at: "2026-11-27T14:00:00Z", direction: "in" });
    reconcile(b);
    receipts.push(h);
  }
  // an unmatched receipt: never paid out
  observe(b, { txHash: tx(), block: n, from: PAYER, to: WALLET, amount: usdc("0.07").toString(), at: "2026-11-27T14:05:00Z", direction: "in" });
  reconcile(b);
  enableSettlement(b, MERCHANT);
  return { b, receipts };
}

test("backfill queues one payout per matched receipt that has none, with the fee posted once", () => {
  const { b, receipts } = paidBeforeSettlement();
  assert.equal(b.settlements!.length, 0);
  const one = backfillSettlements(b, receipts[0]);
  assert.equal(one.length, 1);
  assert.equal(one[0]!.receiptTx, receipts[0]);
  assert.equal(one[0]!.status, "queued");
  const gross = w(b.observed.find((o) => o.txHash === receipts[0])!.amount);
  assert.equal(w(one[0]!.gross), gross);
  assert.equal(w(one[0]!.fee), feeSplit(gross, 150).fee);
  assert.equal(balance(b, "6300"), feeSplit(gross, 150).fee);
  const rest = backfillSettlements(b);
  assert.deepEqual(rest.map((s) => s.receiptTx), [receipts[1]], "only the other matched receipt; never the unmatched one");
  assert.equal(b.settlements!.length, 2);
  balanced(b);
});

test("re-running backfill does nothing and posts no second fee", () => {
  const { b, receipts } = paidBeforeSettlement();
  backfillSettlements(b);
  const fees = balance(b, "6300"), entries = b.entries.length;
  assert.deepEqual(backfillSettlements(b), []);
  assert.deepEqual(backfillSettlements(b, receipts[0]), []);
  assert.equal(balance(b, "6300"), fees);
  assert.equal(b.entries.length, entries);
});

test("backfill does nothing while settlement is off, and refuses an unknown or unmatched receipt", () => {
  const { b } = paidBeforeSettlement();
  const off = emptyBooks(WALLET);
  assert.deepEqual(backfillSettlements(off), []);
  assert.throws(() => backfillSettlements(b, tx()), /not a matched receipt/);
  const stray = b.observed.find((o) => o.outcome === "exception")!.txHash;
  assert.throws(() => backfillSettlements(b, stray), /not a matched receipt/);
});

/* ---------- pay links: the amount covers the invoice, at most a cent over ---------- */
import { createIntentCovering } from "./books.ts";
import { MICRO } from "./money.ts";

test("a pay link asks for at least what the invoice owes and less than a cent more, whatever the tag", () => {
  const b = emptyBooks(WALLET);
  for (const owed of ["0.046", "0.115", "0.23", "0.000001", "0.009999", "4600.000001"]) {
    for (let k = 0; k < 40; k++) {
      const i = createIntentCovering(b, usdc(owed), "test");
      const amount = w(i.amount);
      assert.ok(amount >= usdc(owed), `${owed}: ${amount} is below the invoice`);
      assert.ok(amount - usdc(owed) < MICRO * 10000n, `${owed}: ${amount} is a cent or more over`);
      assert.equal(Number((amount / MICRO) % 10000n), i.tag, "the last four digits are still the tag");
      assert.equal(w(i.base) % (MICRO * 10000n), 0n);
      i.status = "paid"; // free the tag for the next draw
    }
  }
});
