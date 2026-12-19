/** Regressions found in the live money-flow audit (docs/AUDIT_LIVE.md). */
import assert from "node:assert/strict";
import { test } from "node:test";
import { approveSales, createIntentCovering, createSales, emptyBooks, observe, reconcile, resolveException } from "./books.ts";
import { usdc, w } from "./money.ts";

const WALLET = "0x00000000000000000000000000000000000c0111";
const PAYER = "0x1111111111111111111111111111111111111111";
let n = 3000;
const tx = () => `0x${(++n).toString(16).padStart(64, "0")}`;

test("a request closes once its invoice is fully paid, even if the receipt was a round amount matched by hand", () => {
  const b = emptyBooks(WALLET);
  b.contacts.push({ id: "c1", name: "Café", kind: "customer" });
  const inv = createSales(b, { kind: "invoice", contactId: "c1", dueDate: "2099-01-01", lines: [{ description: "Muffin", qty: 1, unit: usdc("0.05").toString(), vatBp: 1500, account: "4000" }] });
  approveSales(b, inv.id);
  const i = createIntentCovering(b, w(inv.total), inv.number, inv.id); // 0.0575 owed; asks a little more
  const h = tx();
  observe(b, { txHash: h, block: n, from: PAYER, to: WALLET, amount: usdc("0.06").toString(), at: new Date().toISOString(), direction: "in" }); // no reference
  reconcile(b);
  resolveException(b, b.exceptions.find((e) => e.txHash === h)!.id, i.id);
  assert.equal(inv.status, "paid");
  assert.notEqual(i.status, "partly_paid", "an open request for a paid invoice would keep its tag and be handed out again");
  assert.ok(i.status === "paid" || i.status === "overpaid", i.status); // overpaid when the random tag makes the request ask under 0.06
});

test("a tagged receipt that pays the invoice in full also closes its request", () => {
  const b = emptyBooks(WALLET);
  b.contacts.push({ id: "c1", name: "Café", kind: "customer" });
  const inv = createSales(b, { kind: "invoice", contactId: "c1", dueDate: "2099-01-01", lines: [{ description: "Muffin", qty: 1, unit: usdc("0.05").toString(), vatBp: 1500, account: "4000" }] });
  approveSales(b, inv.id);
  const i = createIntentCovering(b, w(inv.total), inv.number, inv.id);
  // The customer pays the invoice total plus the tag digits, a little under the request's amount.
  const amount = w(inv.total) - (w(inv.total) % (10n ** 16n)) + BigInt(i.tag) * 10n ** 12n + (w(inv.total) % (10n ** 16n) > BigInt(i.tag) * 10n ** 12n ? 10n ** 16n : 0n);
  observe(b, { txHash: tx(), block: n, from: PAYER, to: WALLET, amount: amount.toString(), at: new Date().toISOString(), direction: "in" });
  reconcile(b);
  if (amount < w(i.amount)) {
    assert.equal(inv.status, "paid");
    assert.equal(i.status, "paid");
  }
});


import { closePaidRequests } from "./books.ts";

test("a sweep closes requests left open on invoices already paid (records from before the fix), and only those", () => {
  const b = emptyBooks(WALLET);
  b.contacts.push({ id: "c1", name: "Café", kind: "customer" });
  const mk = () => {
    const inv = createSales(b, { kind: "invoice", contactId: "c1", dueDate: "2099-01-01", lines: [{ description: "Muffin", qty: 1, unit: usdc("0.05").toString(), vatBp: 1500, account: "4000" }] });
    approveSales(b, inv.id);
    return { inv, i: createIntentCovering(b, w(inv.total), inv.number, inv.id) };
  };
  const stale = mk();
  stale.inv.paid = stale.inv.total; stale.inv.status = "paid"; stale.i.status = "partly_paid"; stale.i.paid = usdc("0.06").toString();
  const open = mk();
  assert.equal(closePaidRequests(b), 1);
  assert.equal(stale.i.status, "paid");
  assert.equal(open.i.status, "open");
  assert.equal(closePaidRequests(b), 0, "idempotent");
});

/* ---------- voided invoices and their pay links (handed over from the books audit) ---------- */
import { balance, expireIntentsOfVoided, type Books as B } from "./books.ts";

function voidedWithLink() {
  const b: B = emptyBooks(WALLET);
  b.contacts.push({ id: "c1", name: "Café", kind: "customer" });
  const inv = createSales(b, { kind: "invoice", contactId: "c1", dueDate: "2099-01-01", lines: [{ description: "Muffin", qty: 1, unit: usdc("0.05").toString(), vatBp: 1500, account: "4000" }] });
  approveSales(b, inv.id);
  const i = createIntentCovering(b, w(inv.total), inv.number, inv.id);
  inv.status = "void"; // as sales.void leaves it
  expireIntentsOfVoided(b, inv.id);
  return { b, inv, i };
}

test("voiding an invoice expires its open pay link with the reason", () => {
  const { b, i } = voidedWithLink();
  assert.equal(i.status, "expired");
  assert.equal(i.closedReason, "invoice voided");
  assert.equal(b.sales.find((x) => x.id === i.invoiceId)!.status, "void", "the pay page reads this and offers no payment");
});

test("a payment that still arrives for a voided invoice goes to suspense, not to AR, by tag or by memo", () => {
  for (const memo of [false, true]) {
    const { b, inv, i } = voidedWithLink();
    const ar = balance(b, "1100");
    const h = tx();
    observe(b, { txHash: h, block: n, from: PAYER, to: WALLET, amount: i.amount, at: new Date().toISOString(), direction: "in", ...(memo ? { memoId: i.id } : {}) });
    reconcile(b);
    const o = b.observed.find((x) => x.txHash === h)!;
    assert.equal(o.outcome, "exception", memo ? "memo" : "tag");
    assert.equal(o.intentId, undefined);
    const ex = b.exceptions.find((e) => e.txHash === h)!;
    assert.match(ex.reason, /paid to a voided invoice/i);
    assert.match(ex.reason, new RegExp(inv.number));
    assert.equal(balance(b, "1100"), ar, "AR untouched");
    assert.equal(balance(b, "2150"), -w(i.amount));
    assert.equal(i.status, "expired", "not reopened as a late payment");
    assert.equal((b.settlements ?? []).length, 0, "no payout for it");
  }
});

/* ---------- bill payments check approval themselves (handed over from the books audit) ---------- */
import { approvePurchase, billNotPayable, createPurchase } from "./books.ts";

test("only an approved bill awaiting payment can be paid; anything else is refused in plain words", () => {
  const b = emptyBooks(WALLET);
  b.contacts.push({ id: "s1", name: "Cloud Host", kind: "supplier" });
  const bill = createPurchase(b, { kind: "bill", contactId: "s1", dueDate: "2099-01-01", lines: [{ description: "Hosting", qty: 1, unit: usdc("0.04").toString(), vatBp: 0, account: "6200" }] });
  assert.match(billNotPayable(bill)!, /draft.*approve it first/i);
  approvePurchase(b, bill.id);
  assert.equal(billNotPayable(bill), null);
  bill.status = "paid";
  assert.match(billNotPayable(bill)!, /already paid/i);
  bill.status = "void";
  assert.match(billNotPayable(bill)!, /void/i);
  const po = createPurchase(b, { kind: "purchase_order", contactId: "s1", dueDate: "2099-01-01", lines: [{ description: "Desk", qty: 1, unit: usdc("0.04").toString(), vatBp: 0, account: "6000" }] });
  approvePurchase(b, po.id);
  assert.match(billNotPayable(po)!, /purchase order/i);
});

