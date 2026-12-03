/** Guards for defects found by the books audit (docs/AUDIT_BOOKS.md). */
import assert from "node:assert/strict";
import { test } from "node:test";
import { approvePurchase, approveSales, balance, convertPo, convertQuote, createPurchase, createSales, addBankRule, emptyBooks, post, enableSettlement, manualJournal, markBillPaidDemo, outstanding, voidSales, type Books } from "./books.ts";
import { fmtZar, toZarCents, usdc, w } from "./money.ts";
import { recode } from "./xero.ts";
import { aged, cashSummary, generalLedger } from "./reports.ts";

const WALLET = "0x00000000000000000000000000000000000c0111";
const L = (unit: string, vatBp = 1500, account = "4000", qty = 1) => ({ description: "Work", qty, unit: usdc(unit).toString(), vatBp, account });
const balanced = (b: Books) => { const t = new Map<string, bigint>(); for (const e of b.entries) t.set(e.txn, (t.get(e.txn) ?? 0n) + w(e.amount)); for (const [k, v] of t) assert.equal(v, 0n, k); };

function books() {
  const b = emptyBooks(WALLET);
  b.contacts.push({ id: "c1", name: "Thabo", kind: "customer" }, { id: "c2", name: "Lumen", kind: "customer" }, { id: "s1", name: "Cloud", kind: "supplier" });
  const inv = createSales(b, { kind: "invoice", contactId: "c1", issueDate: "2026-10-01", dueDate: "2026-10-15", lines: [L("100")] });
  approveSales(b, inv.id);
  return { b, inv };
}
/** AR must equal what the approved invoices still owe. */
const arMatches = (b: Books) => assert.equal(balance(b, "1100"), b.sales.filter((d) => d.kind === "invoice" && !["draft", "awaiting_approval", "void"].includes(d.status)).reduce((s, d) => s + outstanding(d), 0n));

test("void: reverses an approved invoice once, on its own date, and refuses what cannot be voided", () => {
  const { b, inv } = books();
  voidSales(b, inv.id);
  assert.equal(inv.status, "void");
  assert.equal(balance(b, "1100"), 0n);
  assert.equal(balance(b, "4000", "2026-10-31"), 0n, "the reversal sits in the invoice's own period");
  assert.throws(() => voidSales(b, inv.id), /already void/);
  assert.equal(balance(b, "1100"), 0n, "a second void posts nothing");
  const draft = createSales(b, { kind: "invoice", contactId: "c1", dueDate: "2026-12-01", lines: [L("5")] });
  const before = b.entries.length;
  voidSales(b, draft.id);
  assert.equal(b.entries.length, before, "a draft never posted, so voiding it posts nothing");
  const cnTarget = createSales(b, { kind: "invoice", contactId: "c1", issueDate: "2026-10-02", dueDate: "2026-11-01", lines: [L("100")] });
  approveSales(b, cnTarget.id);
  const cn = createSales(b, { kind: "credit_note", contactId: "c1", dueDate: "2026-11-01", appliesTo: cnTarget.id, lines: [L("10")] });
  approveSales(b, cn.id);
  assert.throws(() => voidSales(b, cnTarget.id), /credit note/);
  assert.throws(() => voidSales(b, cn.id), /Only invoices/);
  const q = createSales(b, { kind: "quote", contactId: "c1", dueDate: "2026-11-01", lines: [L("10")] });
  approveSales(b, q.id);
  assert.throws(() => voidSales(b, q.id), /Only invoices/);
  arMatches(b);
  balanced(b);
});

test("convert: a quote or purchase order converts once, and only an approved one", () => {
  const { b } = books();
  const q = createSales(b, { kind: "quote", contactId: "c1", dueDate: "2026-11-01", lines: [L("10")] });
  assert.throws(() => convertQuote(b, q.id, "2026-12-01"), /approve/i, "a draft quote is not yet sent");
  approveSales(b, q.id);
  const inv = convertQuote(b, q.id, "2026-12-01");
  assert.equal(inv.kind, "invoice");
  assert.throws(() => convertQuote(b, q.id, "2026-12-01"), /already invoiced/);
  const po = createPurchase(b, { kind: "purchase_order", contactId: "s1", dueDate: "2026-11-01", lines: [L("10", 1500, "6000")] });
  assert.throws(() => convertPo(b, po.id, "2026-12-01"), /approve/i);
  approvePurchase(b, po.id);
  convertPo(b, po.id, "2026-12-01");
  assert.throws(() => convertPo(b, po.id, "2026-12-01"), /already billed/);
  const bill = createPurchase(b, { kind: "bill", contactId: "s1", dueDate: "2026-11-01", lines: [L("10", 1500, "6000")] });
  approvePurchase(b, bill.id);
  assert.throws(() => convertPo(b, bill.id, "2026-12-01"), /Not a purchase order/);
  assert.equal(bill.status, "awaiting_payment");
  assert.throws(() => convertQuote(b, inv.id, "2026-12-01"), /Not a quote/);
  assert.equal(b.sales.filter((d) => d.kind === "invoice").length, 2);
  assert.equal(b.purchases.filter((d) => d.kind === "bill").length, 2);
});

test("mark paid (demo): only an approved bill with something owing, and AP stays equal to the bills", () => {
  const { b } = books();
  const draft = createPurchase(b, { kind: "bill", contactId: "s1", dueDate: "2026-11-01", lines: [L("640", 1500, "6200")] });
  assert.throws(() => markBillPaidDemo(b, draft.id), /Approve/);
  const po = createPurchase(b, { kind: "purchase_order", contactId: "s1", dueDate: "2026-11-01", lines: [L("10", 1500, "6000")] });
  approvePurchase(b, po.id);
  assert.throws(() => markBillPaidDemo(b, po.id), /Only bills/);
  approvePurchase(b, draft.id);
  markBillPaidDemo(b, draft.id);
  assert.equal(draft.status, "paid");
  assert.throws(() => markBillPaidDemo(b, draft.id), /already paid/);
  assert.equal(balance(b, "2000"), 0n);
  assert.equal(balance(b, "1010"), -usdc("736"));
  balanced(b);
});

test("documents: lines, contact and accounts are checked when a draft is saved", () => {
  const { b } = books();
  const inv = (lines: ReturnType<typeof L>[], contactId = "c1") => createSales(b, { kind: "invoice", contactId, dueDate: "2026-12-01", lines });
  assert.equal(inv([L("10", 1500, "4000", 1.5)]).subtotal, usdc("15").toString(), "fractional quantities are allowed (qty.test.ts)");
  assert.throws(() => inv([L("10", 1500, "4000", 0)]), /quantity/);
  assert.throws(() => inv([L("10", 1500, "4000", -1)]), /quantity/);
  assert.throws(() => inv([L("10", 1500, "4000", 1.23456)]), /4 decimal places/);
  assert.throws(() => inv([L("-10")]), /negative/);
  assert.throws(() => inv([L("0")]), /more than zero/);
  assert.throws(() => inv([]), /at least one line/);
  assert.throws(() => inv([L("10", 1400)]), /VAT/);
  assert.throws(() => inv([L("10", 1500, "1000")]), /income account/, "an invoice line cannot credit the collection wallet");
  assert.throws(() => inv([L("10")], "s1"), /customer/);
  assert.throws(() => inv([L("10")], "nobody"), /customer/);
  assert.throws(() => createSales(b, { kind: "invoice", contactId: "c1", dueDate: "", lines: [L("10")] }), /due date/);
  assert.throws(() => createPurchase(b, { kind: "bill", contactId: "s1", dueDate: "2026-12-01", lines: [L("10", 1500, "4000")] }), /expense account/);
  assert.throws(() => createPurchase(b, { kind: "bill", contactId: "c1", dueDate: "2026-12-01", lines: [L("10", 1500, "6000")] }), /supplier/);
  assert.equal(inv([L("10", 0, "4100", 3)]).total, usdc("30").toString());
});

test("credit note: applies to one approved invoice of the same customer, never more than it owes", () => {
  const { b, inv } = books(); // 115 owing
  const cn = (unit: string, appliesTo: string | undefined, contactId = "c1") => createSales(b, { kind: "credit_note", contactId, dueDate: "2026-12-01", appliesTo, lines: [L(unit)] });
  assert.throws(() => cn("10", undefined), /Choose the invoice/);
  assert.throws(() => cn("10", inv.id, "c2"), /same customer/);
  const draft = createSales(b, { kind: "invoice", contactId: "c1", dueDate: "2026-12-01", lines: [L("10")] });
  assert.throws(() => cn("1", draft.id), /approved invoice/);
  assert.throws(() => cn("200", inv.id), /more than/);
  const a = cn("60", inv.id), c = cn("60", inv.id); // 69 each: both fit alone, not together
  approveSales(b, a.id);
  assert.equal(outstanding(inv), usdc("46"));
  assert.throws(() => approveSales(b, c.id), /more than/);
  assert.equal(c.status, "draft");
  const rest = cn("40", inv.id); // exactly 46
  approveSales(b, rest.id);
  assert.equal(inv.status, "paid");
  arMatches(b);
  balanced(b);
});

test("manual journal, recode and bank rules never touch wallets on chain or the receivable and payable controls", () => {
  const { b } = books();
  enableSettlement(b, "0x00000000000000000000000000000000000000d1");
  for (const code of ["1000", "1020", "1100", "2000"]) assert.throws(() => manualJournal(b, "x", [{ account: code, amount: usdc("5") }, { account: "4100", amount: -usdc("5") }]), new RegExp(code));
  assert.throws(() => manualJournal(b, "x", [{ account: "6000", amount: 0n }]), /two lines/);
  const txn = manualJournal(b, "Accrue audit fee", [{ account: "6000", amount: usdc("5") }, { account: "3000", amount: -usdc("5") }]);
  assert.ok(b.entries.some((e) => e.txn === txn && e.ref === "manual"));
  const line = b.entries.find((e) => e.account === "6000")!;
  assert.throws(() => recode(b, [line.id], "1020"), /control/);
  assert.throws(() => addBankRule(b, { name: "r", min: usdc("0.01").toString(), account: "1020" }), /1020/);
  arMatches(b);
  balanced(b);
});

test("aged receivables and payables as at a date: only what was owed then, bucketed by days past due", () => {
  const { b, inv } = books(); // issued 2026-10-01, due 2026-10-15, 115 owing
  const late = createSales(b, { kind: "invoice", contactId: "c1", issueDate: "2026-11-20", dueDate: "2026-12-20", lines: [L("10")] });
  approveSales(b, late.id);
  post(b, `${inv.number} paid`, [{ account: "1010", amount: usdc("115") }, { account: "1100", amount: -usdc("115") }], inv.id, "2026-11-05");
  inv.paid = inv.total; inv.status = "paid";
  const bucket = (asOf: string) => aged(b, "receivables", asOf).totals.findIndex((x) => x === usdc("115"));
  assert.equal(bucket("2026-10-15"), 0, "due today is current");
  assert.equal(bucket("2026-10-16"), 1);
  assert.equal(bucket("2026-11-04"), 1, "20 days");
  assert.equal(aged(b, "receivables", "2026-10-20").total, usdc("115"), "paid later, still owed on the 20th");
  assert.equal(aged(b, "receivables", "2026-11-10").total, 0n, "paid on the 5th; the November invoice was not issued yet");
  assert.equal(aged(b, "receivables", "2026-11-20").total, usdc("11.5"));
  const bill = createPurchase(b, { kind: "bill", contactId: "s1", issueDate: "2026-09-01", dueDate: "2026-09-10", lines: [L("100", 0, "6000")] });
  approvePurchase(b, bill.id);
  assert.equal(aged(b, "payables", "2026-08-31").total, 0n);
  assert.equal(aged(b, "payables", "2026-10-10").totals[1], usdc("100"), "30 days past due");
  assert.equal(aged(b, "payables", "2026-10-11").totals[2], usdc("100"), "31 days past due");
  for (const asOf of ["2026-10-20", "2026-11-10", "2026-11-30"]) assert.equal(aged(b, "receivables", asOf).total, balance(b, "1100", asOf), asOf);
});

test("general ledger: rows in date order, so a back-dated line sits in its place in the running balance", () => {
  const { b } = books();
  post(b, "Later", [{ account: "6000", amount: usdc("5") }, { account: "3000", amount: -usdc("5") }], undefined, "2026-11-20");
  post(b, "Back-dated", [{ account: "6000", amount: usdc("2") }, { account: "3000", amount: -usdc("2") }], undefined, "2026-11-09");
  const g = generalLedger(b, "6000", "2026-11-01", "2026-11-30");
  assert.deepEqual(g.rows.map((r) => [r.date, r.running]), [["2026-11-09", usdc("2")], ["2026-11-20", usdc("7")]]);
});

test("cash summary: moving money between the merchant's own wallets is neither cash in nor cash out", () => {
  const { b } = books();
  enableSettlement(b, "0x00000000000000000000000000000000000000d1");
  const m = new Date().toISOString().slice(0, 10);
  post(b, "Receipt", [{ account: "1000", amount: usdc("10") }, { account: "4100", amount: -usdc("10") }], undefined, m);
  post(b, "Settlement to merchant", [{ account: "1020", amount: usdc("9.85") }, { account: "1000", amount: -usdc("9.85") }], undefined, m);
  post(b, "Fee", [{ account: "6300", amount: usdc("0.15") }, { account: "1000", amount: -usdc("0.15") }], undefined, m);
  const c = cashSummary(b).at(-1)!;
  assert.equal(c.cashIn, usdc("10"));
  assert.equal(c.cashOut, usdc("0.15"));
});

test("ZAR column: rate applied to the cent, rounded half up, sign kept below R 1", () => {
  const zar = (v: string) => fmtZar(toZarCents(usdc(v), "18.10"));
  assert.equal(zar("1250.5"), "R 22,634.05");
  assert.equal(zar("-0.001"), "R -0.02", "-0.0181 rounds to -2 cents, not +1");
  assert.equal(zar("-0.2"), "R -3.62");
  assert.equal(zar("-1.5"), "R -27.15");
  assert.equal(zar("0.0005"), "R 0.01", "0.00905 rounds up");
  assert.equal(zar("1.2345"), "R 22.34");
  assert.equal(zar("0"), "R 0.00");
});
