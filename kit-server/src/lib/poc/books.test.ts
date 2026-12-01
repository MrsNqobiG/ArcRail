import assert from "node:assert/strict";
import { test } from "node:test";
import {
  approvePurchase, approveSales, balance, createIntent, createPurchase, createSales, emptyBooks, observe, post,
  reconcile, recordBillPayment, releaseHeld, resolveException, runClose, type Books,
} from "./books.ts";
import { MICRO, usdc, w } from "./money.ts";
import { aged, balanceSheet, dashboard, profitLoss, trialBalance, vat201 } from "./reports.ts";

const WALLET = "0x00000000000000000000000000000000000c0111";
const PAYER = "0x1111111111111111111111111111111111111111";
let n = 0;
const tx = () => `0x${(++n).toString(16).padStart(64, "0")}`;
const pay = (b: Books, amount: bigint, from = PAYER) => observe(b, { txHash: tx(), block: n, from, to: WALLET, amount: amount.toString(), at: new Date().toISOString(), direction: "in" });

function setup() {
  const b = emptyBooks(WALLET);
  b.contacts.push({ id: "c1", name: "Thabo Traders", kind: "customer" }, { id: "s1", name: "Cloud Host", kind: "supplier" });
  const inv = createSales(b, { kind: "invoice", contactId: "c1", dueDate: "2099-01-01", lines: [{ description: "Design", qty: 2, unit: usdc("0.10").toString(), vatBp: 1500, account: "4000" }] });
  approveSales(b, inv.id);
  const intent = createIntent(b, usdc("0.23"), inv.number, inv.id); // 0.20 + 15% VAT = 0.23
  return { b, inv, intent };
}
const balanced = (b: Books) => assert.equal(b.entries.reduce((s, e) => s + w(e.amount), 0n), 0n);

test("invoice totals: 15% VAT in bigint, posted Dr AR / Cr sales / Cr VAT", () => {
  const { b, inv } = setup();
  assert.equal(inv.subtotal, usdc("0.20").toString());
  assert.equal(inv.vat, usdc("0.03").toString());
  assert.equal(balance(b, "1100"), usdc("0.23"));
  balanced(b);
});

test("unbalanced postings are refused", () => {
  const b = emptyBooks(WALLET);
  assert.throws(() => post(b, "bad", [{ account: "1000", amount: 1n }]), /Unbalanced/);
});

test("exact payment matches by tag and pays the invoice", () => {
  const { b, inv, intent } = setup();
  pay(b, w(intent.amount));
  const [o] = reconcile(b);
  assert.equal(o!.outcome, "matched");
  assert.equal(inv.status, "paid");
  assert.equal(balance(b, "1100"), 0n);
  balanced(b);
});

test("two partial payments: partly_paid then paid", () => {
  const { b, inv, intent } = setup();
  const tag = BigInt(intent.tag) * MICRO;
  pay(b, usdc("0.10") + tag);
  reconcile(b);
  assert.equal(inv.status, "partly_paid");
  // Each part carries the tag so it matches; the second tag lands past the invoice total.
  pay(b, usdc("0.13") + tag);
  const [o] = reconcile(b);
  assert.equal(o!.intentId, intent.id);
  assert.equal(inv.status, "paid");
  assert.equal(balance(b, "1100"), 0n);
  balanced(b);
});

test("overpayment: excess becomes customer credit", () => {
  const { b, intent } = setup();
  pay(b, w(intent.amount) + usdc("0.05"));
  const [o] = reconcile(b);
  assert.equal(o!.outcome, "policy");
  assert.match(o!.rule!, /overpaid/);
  assert.equal(balance(b, "2200"), -usdc("0.05"));
  balanced(b);
});

test("duplicate payment is held as credit for refund", () => {
  const { b, intent } = setup();
  pay(b, w(intent.amount)); reconcile(b);
  pay(b, w(intent.amount));
  const [o] = reconcile(b);
  assert.match(o!.rule!, /duplicate/);
  balanced(b);
});

test("late payment on an expired intent reopens and matches", () => {
  const { b, intent } = setup();
  intent.expiresAt = new Date(Date.now() - 1000).toISOString();
  reconcile(b);
  assert.equal(intent.status, "expired");
  pay(b, w(intent.amount));
  const [o] = reconcile(b);
  assert.match(o!.rule!, /late payment/);
  assert.equal(intent.status, "paid");
});

test("unknown amount goes to exceptions with suggestions, then resolves", () => {
  const { b, inv, intent } = setup();
  pay(b, usdc("0.23")); // no tag
  const [o] = reconcile(b);
  assert.equal(o!.outcome, "exception");
  const ex = b.exceptions[0]!;
  assert.deepEqual(ex.suggestions, [intent.id]);
  resolveException(b, ex.id, intent.id);
  assert.equal(balance(b, "2150"), 0n);
  assert.ok(["paid", "partly_paid"].includes(inv.status));
  balanced(b);
});

test("resolving an exception caps the receivable at the invoice's outstanding", () => {
  const { b, inv, intent } = setup();
  const tag = BigInt(intent.tag) * MICRO;
  pay(b, usdc("0.30")); // no tag; more than the intent and the invoice
  reconcile(b);
  resolveException(b, b.exceptions[0]!.id, intent.id);
  assert.equal(balance(b, "1100"), 0n, "AR is cleared, not driven negative");
  assert.equal(inv.paid, inv.total);
  assert.equal(inv.status, "paid");
  assert.equal(balance(b, "4100"), -tag, "the tag within the intent is rounding income");
  assert.equal(balance(b, "2200"), -(usdc("0.30") - w(intent.amount)), "the rest is customer credit");
  assert.equal(balance(b, "2150"), 0n);
  balanced(b);
});

test("reconcile is idempotent", () => {
  const { b, intent } = setup();
  pay(b, w(intent.amount));
  reconcile(b);
  const before = b.entries.length;
  reconcile(b); reconcile(b);
  assert.equal(b.entries.length, before);
  assert.equal(pay(b, 0n) && false, false);
});

test("risk: blocklisted payer is blocked, never matched", () => {
  const { b, intent } = setup();
  pay(b, w(intent.amount), b.risk.blocklist[0]!);
  const [o] = reconcile(b);
  assert.equal(o!.outcome, "blocked");
  assert.equal(intent.status, "open");
  assert.equal(balance(b, "2160"), -w(intent.amount));
});

test("risk: velocity breach goes to review, release then matches", () => {
  const { b, intent } = setup();
  b.risk.velocityCount = 1;
  pay(b, usdc("0.01")); pay(b, usdc("0.01")); pay(b, w(intent.amount));
  const out = reconcile(b);
  const held = out.filter((o) => o.outcome === "held");
  assert.ok(held.length >= 1);
  const last = held.at(-1)!;
  releaseHeld(b, last.txHash);
  assert.notEqual(last.outcome, "held");
  balanced(b);
});

test("risk rules change decisions without code changes", () => {
  const { b, intent } = setup();
  b.risk.reviewAbove = usdc("0.01").toString();
  pay(b, w(intent.amount));
  assert.equal(reconcile(b)[0]!.outcome, "held");
});

test("bill: approve then pay; credit note reduces invoice; VAT201 nets", () => {
  const { b, inv } = setup();
  const bill = createPurchase(b, { kind: "bill", contactId: "s1", dueDate: "2099-01-01", lines: [{ description: "Hosting", qty: 1, unit: usdc("0.10").toString(), vatBp: 1500, account: "6200" }] });
  approvePurchase(b, bill.id);
  recordBillPayment(b, bill.id, w(bill.total), "1010");
  assert.equal(bill.status, "paid");
  const cn = createSales(b, { kind: "credit_note", contactId: "c1", dueDate: "2099-01-01", appliesTo: inv.id, lines: [{ description: "Discount", qty: 1, unit: usdc("0.10").toString(), vatBp: 1500, account: "4000" }] });
  approveSales(b, cn.id);
  assert.equal(w(inv.credited), usdc("0.115"));
  const v = vat201(b);
  assert.equal(v.output, usdc("0.03") - usdc("0.015"));
  assert.equal(v.input, usdc("0.015"));
  balanced(b);
});

test("reports: trial balance zero, balance sheet balances, aged AR buckets", () => {
  const { b } = setup();
  post(b, "Opening balance", [{ account: "1000", amount: usdc("5") }, { account: "3000", amount: -usdc("5") }]);
  const tb = trialBalance(b);
  assert.equal(tb.debit, tb.credit);
  const bs = balanceSheet(b);
  assert.equal(bs.totalAssets, bs.totalLiabilities + bs.totalEquity);
  assert.equal(aged(b, "receivables", "2099-03-15").totals[3], usdc("0.23"));
  assert.equal(profitLoss(b).netProfit, usdc("0.20"));
  const d = dashboard(b);
  assert.equal(d.invoicesOwed.awaiting.count, 1);
});

test("daily close: zero difference when chain equals ledger", () => {
  const { b, intent } = setup();
  pay(b, w(intent.amount)); reconcile(b);
  assert.equal(runClose(b, w(intent.amount)).ok, true);
  assert.equal(runClose(b, w(intent.amount) + 1n).ok, false);
});

/* ---------- Arc Memo references ---------- */
const payMemo = (b: Books, amount: bigint, memoId: string) =>
  observe(b, { txHash: tx(), block: n, from: PAYER, to: WALLET, amount: amount.toString(), at: new Date().toISOString(), direction: "in", memoId });

test("memo: matches its intent even when the amount carries no tag", () => {
  const { b, inv, intent } = setup();
  payMemo(b, usdc("0.23"), intent.id); // the invoice total, without the micro-USDC tag
  const [o] = reconcile(b);
  assert.equal(o!.intentId, intent.id);
  assert.match(o!.rule!, new RegExp(`memo ${intent.id}`));
  assert.equal(inv.status, "paid", "the whole invoice total reached AR");
  assert.equal(intent.status, "paid", "the invoice is paid in full, so its request is done (live audit: an open request kept its tag)");
  assert.equal(b.exceptions.length, 0);
  balanced(b);
});

test("memo: the invoice id works as the reference too", () => {
  const { b, inv, intent } = setup();
  payMemo(b, usdc("0.23"), inv.id);
  const [o] = reconcile(b);
  assert.equal(o!.intentId, intent.id);
  assert.equal(inv.status, "paid");
  balanced(b);
});

test("memo and amount tag disagree: the memo wins and the rule says so", () => {
  const { b, intent } = setup();
  const other = createIntent(b, usdc("0.30"), "Quick sale"); // under the 0.5 USDC review threshold
  payMemo(b, w(other.amount), intent.id); // amount tagged for `other`, memo names `intent`
  const [o] = reconcile(b);
  assert.equal(o!.intentId, intent.id);
  assert.match(o!.rule!, new RegExp(`memo ${intent.id} wins over the amount tag \\(${other.id}\\)`));
  assert.equal(other.status, "open");
  balanced(b);
});

test("memo not recognised: falls back to the amount tag", () => {
  const { b, inv, intent } = setup();
  payMemo(b, w(intent.amount), "pi_99999");
  const [o] = reconcile(b);
  assert.equal(o!.intentId, intent.id);
  assert.equal(o!.outcome, "matched");
  assert.match(o!.rule!, /memo pi_99999 not recognised; matched by amount tag/);
  assert.equal(inv.status, "paid");
  balanced(b);
});
