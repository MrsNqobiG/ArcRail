import assert from "node:assert/strict";
import { test } from "node:test";
import { approvePurchase, approveSales, createPurchase, createSales, emptyBooks, manualJournal, voidSales, type Books, type Tracking } from "./books.ts";
import { usdc } from "./money.ts";
import { generalLedger, profitLoss } from "./reports.ts";
import { addCategory, addOption, deleteOption, generalLedgerTracked, profitLossByTracking, profitLossTracked, renameOption, trackingAction } from "./tracking.ts";
import { findEntries, recode } from "./xero.ts";
import { WALLET } from "./handbooks.ts";
import { NOT_MINE } from "./xero.ts";

const ln = (unit: string, account: string, tracking?: Tracking, vatBp = 0) => ({ description: account, qty: 1, unit: usdc(unit).toString(), vatBp, account, tracking });

function base() {
  const b = emptyBooks(WALLET);
  b.contacts.push({ id: "c1", name: "Thabo", kind: "customer" }, { id: "s1", name: "Cloud", kind: "supplier" });
  const region = addCategory(b, "Region");
  const north = addOption(b, region.id, "North"), south = addOption(b, region.id, "South");
  const product = addCategory(b, "Product line");
  const coffee = addOption(b, product.id, "Coffee"), food = addOption(b, product.id, "Food");
  return { b, R: region.id, P: product.id, north: north.id, south: south.id, coffee: coffee.id, food: food.id };
}

/**
 * March 2026, by hand. INV A: 10 (North, Coffee) + 5 (South) on 4000, 15% VAT. INV B: 4 (South, Food), approved then voided.
 * CN against A: 2 (North, Coffee). BILL: 3 on 6000 (North) + 1 on 6200 (none). Journal: 0.50 to 6000 (South).
 * Then A's South line (5 on 4000) is recoded to 4100 and keeps its tracking.
 */
function tracked() {
  const t = base();
  const { b, R, P } = t;
  const a = createSales(b, { kind: "invoice", contactId: "c1", issueDate: "2026-03-02", dueDate: "2026-04-02", lines: [ln("10", "4000", { [R]: t.north, [P]: t.coffee }, 1500), ln("5", "4000", { [R]: t.south }, 1500)] });
  approveSales(b, a.id);
  const v = createSales(b, { kind: "invoice", contactId: "c1", issueDate: "2026-03-05", dueDate: "2026-04-05", lines: [ln("4", "4000", { [R]: t.south, [P]: t.food })] });
  approveSales(b, v.id);
  voidSales(b, v.id);
  const cn = createSales(b, { kind: "credit_note", contactId: "c1", issueDate: "2026-03-06", dueDate: "2026-03-06", appliesTo: a.id, lines: [ln("2", "4000", { [R]: t.north, [P]: t.coffee })] });
  approveSales(b, cn.id);
  const bill = createPurchase(b, { kind: "bill", contactId: "s1", issueDate: "2026-03-06", dueDate: "2026-04-06", lines: [ln("3", "6000", { [R]: t.north }), ln("1", "6200")] });
  approvePurchase(b, bill.id);
  manualJournal(b, "Owner paid", [{ account: "6000", amount: usdc("0.5"), tracking: { [R]: t.south } }, { account: "3000", amount: -usdc("0.5") }], "2026-03-07");
  const south = findEntries(b, { account: "4000", from: "2026-03-02", to: "2026-03-02" }).find((e) => e.amount === (-usdc("5")).toString())!;
  recode(b, [south.id], "4100");
  return t;
}
const F = "2026-03-01", T = "2026-03-31";

test("tracking: at most two categories, unique names, options unique within a category", () => {
  const { b, R } = base();
  assert.throws(() => addCategory(b, "Project"), /at most two/);
  assert.throws(() => addOption(b, R, "north"), /already/);
  assert.throws(() => addOption(b, R, "  "), /name/);
  assert.throws(() => addOption(b, "nope", "East"), /No tracking category/);
  const b2 = emptyBooks(WALLET);
  addCategory(b2, "Region");
  assert.throws(() => addCategory(b2, "region"), /already/);
});

test("tracking: lines must use known categories and options, and only income or expense accounts", () => {
  const { b, R, north } = base();
  const bad = (tracking: Tracking) => () => createSales(b, { kind: "invoice", contactId: "c1", dueDate: "2026-04-01", lines: [ln("1", "4000", tracking)] });
  assert.throws(bad({ nope: north }), /Line 1: Unknown tracking category/);
  assert.throws(bad({ [R]: "opt_x" }), /Line 1: Region has no option/);
  assert.throws(() => manualJournal(b, "x", [{ account: "6000", amount: 1n, tracking: { [R]: north } }, { account: "3000", amount: -1n, tracking: { [R]: north } }]), /income and expense lines/);
  const ok = createSales(b, { kind: "invoice", contactId: "c1", dueDate: "2026-04-01", lines: [ln("1", "4000", { [R]: north, other: "" })] });
  assert.deepEqual(ok.lines[0]!.tracking, { [R]: north }); // an empty choice is dropped
});

test("tracking: an approved invoice tags its income lines, not receivables or VAT", () => {
  const { b, R, P, north, coffee } = base();
  const a = createSales(b, { kind: "invoice", contactId: "c1", issueDate: "2026-03-02", dueDate: "2026-04-02", lines: [ln("10", "4000", { [R]: north, [P]: coffee }, 1500)] });
  approveSales(b, a.id);
  const es = b.entries.filter((e) => e.ref === a.id);
  assert.deepEqual(es.map((e) => [e.account, e.tracking]), [["1100", undefined], ["4000", { [R]: north, [P]: coffee }], ["2100", undefined]]);
});

test("tracking: P&L split by region, by hand, after a void, a credit note, a journal and a recode", () => {
  const { b, R, north, south } = tracked();
  const r = profitLossByTracking(b, R, F, T);
  assert.deepEqual(r.columns, [{ id: north, name: "North" }, { id: south, name: "South" }, { id: null, name: "Unassigned" }]);
  assert.deepEqual(r.income.map((x) => [x.code, x.amounts, x.total]), [["4000", [usdc("8"), 0n, 0n], usdc("8")], ["4100", [0n, usdc("5"), 0n], usdc("5")]]);
  assert.deepEqual(r.expenses.map((x) => [x.code, x.amounts, x.total]), [["6000", [usdc("3"), usdc("0.5"), 0n], usdc("3.5")], ["6200", [0n, 0n, usdc("1")], usdc("1")]]);
  assert.deepEqual(r.netProfit, [usdc("5"), usdc("4.5"), -usdc("1")]);
  assert.equal(r.total.netProfit, usdc("8.5"));
});

test("tracking: for every category, options plus unassigned add up to the untracked P&L, account by account", () => {
  const { b, R, P } = tracked();
  const pl = profitLoss(b, F, T);
  for (const cat of [R, P]) {
    const r = profitLossByTracking(b, cat, F, T);
    for (const [rows, plain] of [[r.income, pl.income], [r.expenses, pl.expenses]] as const) {
      assert.deepEqual(rows.map((x) => [x.code, x.amounts.reduce((s, v) => s + v, 0n)]), plain.map((x) => [x.code, x.amount]), cat);
    }
    assert.equal(r.netProfit.reduce((s, v) => s + v, 0n), pl.netProfit);
  }
  const p = profitLossByTracking(b, P, F, T);
  assert.deepEqual(p.netProfit, [usdc("8"), 0n, usdc("0.5")]); // Coffee, Food (voided away), Unassigned
});

test("tracking: P&L filtered to one option, or to lines with none", () => {
  const { b, R, north } = tracked();
  const n = profitLossTracked(b, F, T, { category: R, option: north });
  assert.equal(n.totalIncome, usdc("8"));
  assert.equal(n.totalExpenses, usdc("3"));
  const none = profitLossTracked(b, F, T, { category: R, option: null });
  assert.deepEqual(none.expenses.map((x) => [x.code, x.amount]), [["6200", usdc("1")]]);
  assert.equal(none.totalIncome, 0n);
});

test("tracking: general ledger filtered by option, opening balance from the same lines", () => {
  const { b, R, north, south } = tracked();
  const g = generalLedgerTracked(b, "4000", F, T, { category: R, option: north });
  assert.deepEqual(g.rows.map((e) => e.amount), [(-usdc("10")).toString(), usdc("2").toString()]);
  assert.equal(g.closing, -usdc("8"));
  const s = generalLedgerTracked(b, "4000", "2026-03-03", T, { category: R, option: south });
  assert.equal(s.opening, 0n); // the 5 posted on the 2nd was recoded away on the same day
  assert.equal(generalLedgerTracked(b, "4000", F, T).closing, generalLedger(b, "4000", F, T).closing);
});

test("tracking: an option in use cannot be deleted; renaming keeps every line on it", () => {
  const { b, R, north, food, P } = tracked();
  assert.throws(() => deleteOption(b, R, north), /in use/);
  renameOption(b, R, north, "Northern Cape");
  assert.equal(profitLossByTracking(b, R, F, T).columns[0]!.name, "Northern Cape");
  assert.throws(() => deleteOption(b, P, food), /in use/); // the voided invoice still used it
  const extra = addOption(b, R, "East");
  deleteOption(b, R, extra.id);
  assert.equal(b.tracking![0]!.options.length, 2);
});

test("tracking: API actions create categories and options and leave others alone", () => {
  const b = emptyBooks(WALLET);
  const c = trackingAction(b, "tracking.category.create", { name: "Region" }) as { id: string };
  const o = trackingAction(b, "tracking.option.create", { categoryId: c.id, name: "North" }) as { id: string };
  assert.equal(b.tracking![0]!.options[0]!.id, o.id);
  trackingAction(b, "tracking.option.rename", { categoryId: c.id, id: o.id, name: "N" });
  assert.equal(b.tracking![0]!.options[0]!.name, "N");
  trackingAction(b, "tracking.option.delete", { categoryId: c.id, id: o.id });
  assert.equal(b.tracking![0]!.options.length, 0);
  assert.equal(trackingAction(b, "sales.create", {}), NOT_MINE);
});

test("tracking: an account that nets to zero overall still shows when its options differ", () => {
  const { b, R, north, south } = base();
  manualJournal(b, "Move", [{ account: "6000", amount: usdc("1"), tracking: { [R]: north } }, { account: "6000", amount: -usdc("1"), tracking: { [R]: south } }], "2026-03-10");
  const r = profitLossByTracking(b, R, F, T);
  assert.deepEqual(r.expenses.map((x) => [x.code, x.amounts, x.total]), [["6000", [usdc("1"), -usdc("1"), 0n], 0n]]);
});

test("tracking: books saved before tracking have no categories and an empty split", () => {
  const b: Books = emptyBooks(WALLET);
  assert.throws(() => profitLossByTracking(b, "x", F, T), /No tracking category/);
  assert.equal(profitLossTracked(b, F, T).netProfit, 0n);
});
