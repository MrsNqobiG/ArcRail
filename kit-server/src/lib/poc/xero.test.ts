import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addBankRule, applyBankRules, approveSales, balance, createIntent, createSales, emptyBooks, observe, post, reconcile, totals, type Books,
} from "./books.ts";
import { usdc, w } from "./money.ts";
import { addItem, findEntries, generateDue, lineFromItem, nextRepeat, NOT_MINE, plainUsdc, publicInvoice, recode, shareInvoice, xeroAction } from "./xero.ts";

const WALLET = "0x00000000000000000000000000000000000c0111";
const PAYER = "0x1111111111111111111111111111111111111111";
const LANDLORD = "0xAaAaAaAaaAaAaAaAaAaAAAaaaaAaAaAaaAAaAaAa";
let n = 0;
const tx = () => `0x${(++n).toString(16).padStart(64, "0")}`;
const pay = (b: Books, amount: bigint, from = PAYER) => { const h = tx(); observe(b, { txHash: h, block: n, from, to: WALLET, amount: amount.toString(), at: new Date().toISOString(), direction: "in" }); return h; };
const balanced = (b: Books) => assert.equal(b.entries.reduce((s, e) => s + w(e.amount), 0n), 0n);

function setup() {
  const b = emptyBooks(WALLET);
  b.contacts.push({ id: "c1", name: "Thabo Traders", kind: "customer" });
  return b;
}

/* ---------- bank rules ---------- */
test("bank rule: receipt from a known wallet is coded to its account instead of suspense", () => {
  const b = setup();
  addBankRule(b, { name: "Landlord refunds", from: LANDLORD, account: "4100", contactId: "c1" });
  const h = pay(b, usdc("0.30"), LANDLORD.toLowerCase());
  const [o] = reconcile(b);
  assert.equal(o!.txHash, h);
  assert.equal(o!.outcome, "policy");
  assert.match(o!.rule!, /bank rule: Landlord refunds/);
  assert.equal(balance(b, "2150"), 0n);
  assert.equal(balance(b, "4100"), -usdc("0.30"));
  assert.equal(b.exceptions.length, 0);
  assert.match(b.entries.at(-1)!.memo, /Thabo Traders/);
  balanced(b);
});

test("bank rule: amount range is inclusive; outside the range still goes to suspense", () => {
  const b = setup();
  addBankRule(b, { name: "Tips", min: usdc("0.01").toString(), max: usdc("0.05").toString(), account: "4100" });
  pay(b, usdc("0.05")); pay(b, usdc("0.06"));
  const [a, c] = reconcile(b);
  assert.equal(a!.outcome, "policy");
  assert.equal(c!.outcome, "exception");
  assert.equal(balance(b, "2150"), -usdc("0.06"));
  balanced(b);
});

test("bank rule: wallet and range must both match; first matching rule wins", () => {
  const b = setup();
  addBankRule(b, { name: "Small from landlord", from: LANDLORD, max: usdc("0.10").toString(), account: "4100" });
  addBankRule(b, { name: "Anything from landlord", from: LANDLORD, account: "3000" });
  pay(b, usdc("0.05"), LANDLORD); pay(b, usdc("0.50"), LANDLORD);
  const [a, c] = reconcile(b);
  assert.match(a!.rule!, /Small from landlord/);
  assert.match(c!.rule!, /Anything from landlord/);
});

test("bank rule: never overrides a payment reference match or a risk hold", () => {
  const b = setup();
  const inv = createSales(b, { kind: "invoice", contactId: "c1", dueDate: "2099-01-01", lines: [{ description: "X", qty: 1, unit: usdc("0.20").toString(), vatBp: 0, account: "4000" }] });
  approveSales(b, inv.id);
  const intent = createIntent(b, usdc("0.20"), inv.number, inv.id);
  addBankRule(b, { name: "Everything", min: "0", account: "4100" });
  pay(b, w(intent.amount));
  pay(b, usdc("0.01"), b.risk.blocklist[0]!);
  const [a, c] = reconcile(b);
  assert.equal(a!.outcome, "matched");
  assert.equal(c!.outcome, "blocked");
});

test("bank rule: needs a wallet or an amount range, and cannot code to control accounts", () => {
  const b = setup();
  assert.throws(() => addBankRule(b, { name: "Bad", account: "4100" }), /wallet or an amount/);
  for (const acct of ["1000", "1100", "2000", "2150", "2160"]) assert.throws(() => addBankRule(b, { name: "Bad", from: PAYER, account: acct }), /cannot/);
  assert.throws(() => addBankRule(b, { name: "Bad", from: PAYER, account: "9999" }), /Unknown account/);
  assert.throws(() => addBankRule(b, { name: "Bad", min: usdc("2").toString(), max: usdc("1").toString(), account: "4100" }), /minimum/);
});

test("bank rule: applying rules clears receipts already in suspense", () => {
  const b = setup();
  pay(b, usdc("0.07"), LANDLORD);
  reconcile(b);
  assert.equal(b.exceptions.filter((e) => !e.resolvedAt).length, 1);
  addBankRule(b, { name: "Landlord", from: LANDLORD, account: "4100" });
  assert.equal(applyBankRules(b), 1);
  assert.equal(applyBankRules(b), 0); // idempotent
  assert.equal(balance(b, "2150"), 0n);
  assert.equal(balance(b, "4100"), -usdc("0.07"));
  assert.equal(b.exceptions.filter((e) => !e.resolvedAt).length, 0);
  assert.match(b.observed[0]!.rule!, /bank rule: Landlord/);
  balanced(b);
});

test("bank rule actions: create parses USDC amounts and applies to suspense at once; delete removes", () => {
  const b = setup();
  pay(b, usdc("0.02"));
  reconcile(b);
  const r = xeroAction(b, "rule.create", { name: "Tips", min: "0.01", max: "0.05", account: "4100" }) as { rule: { id: string; min: string }; applied: number };
  assert.equal(r.rule.min, usdc("0.01").toString());
  assert.equal(r.applied, 1);
  xeroAction(b, "rule.delete", { id: r.rule.id });
  assert.equal(b.rules!.length, 0);
  assert.equal(xeroAction(b, "sales.create", {}), NOT_MINE);
});

/* ---------- find and recode ---------- */
function withBills() {
  const b = setup();
  post(b, "Printer ink", [{ account: "6000", amount: usdc("0.40") }, { account: "1010", amount: -usdc("0.40") }], "manual", "2026-03-02");
  post(b, "Hosting March", [{ account: "6000", amount: usdc("1.20") }, { account: "1010", amount: -usdc("1.20") }], "manual", "2026-03-05");
  post(b, "Hosting April", [{ account: "6000", amount: usdc("1.20") }, { account: "1010", amount: -usdc("1.20") }], "manual", "2026-04-05");
  return b;
}

test("find: filters by account, date, memo (case-insensitive) and absolute amount range", () => {
  const b = withBills();
  assert.equal(findEntries(b, { account: "6000" }).length, 3);
  assert.equal(findEntries(b, { account: "6000", memo: "hosting" }).length, 2);
  assert.equal(findEntries(b, { account: "6000", from: "2026-03-01", to: "2026-03-31" }).length, 2);
  assert.equal(findEntries(b, { min: usdc("1").toString(), max: usdc("1.2").toString() }).length, 4); // both sides of both hosting journals
  assert.equal(findEntries(b, { account: "1010", min: usdc("1").toString() }).length, 2); // credits match by absolute value
});

test("recode: posts a balanced reversal and reposting on the original date, never edits history", () => {
  const b = withBills();
  const before = structuredClone(b.entries);
  const hits = findEntries(b, { account: "6000", memo: "hosting" });
  const txns = recode(b, hits.map((e) => e.id), "6200");
  assert.equal(txns.length, 2);
  assert.deepEqual(b.entries.slice(0, before.length), before); // history untouched
  assert.equal(balance(b, "6000"), usdc("0.40"));
  assert.equal(balance(b, "6200"), usdc("2.40"));
  const march = b.entries.filter((e) => e.txn === txns[0]);
  assert.deepEqual(march.map((e) => [e.account, e.amount, e.date, e.ref]), [["6000", (-usdc("1.20")).toString(), "2026-03-05", hits[0]!.id], ["6200", usdc("1.20").toString(), "2026-03-05", hits[0]!.id]]);
  balanced(b);
});

test("recode: refuses control accounts, the same account, unknown or already recoded lines, and reversal lines", () => {
  const b = withBills();
  const [ink] = findEntries(b, { account: "6000", memo: "ink" });
  const [cash] = findEntries(b, { account: "1010", memo: "ink" });
  assert.throws(() => recode(b, [ink!.id], "6000"), /already on/);
  assert.throws(() => recode(b, [ink!.id], "1100"), /control/);
  assert.throws(() => recode(b, [cash!.id], "6200"), /control/);
  assert.throws(() => recode(b, ["ent_nope"], "6200"), /No entry/);
  const [txn] = recode(b, [ink!.id], "6200");
  assert.throws(() => recode(b, [ink!.id], "6100"), /already recoded/);
  const reversal = b.entries.find((e) => e.txn === txn && e.account === "6000")!;
  assert.throws(() => recode(b, [reversal.id], "6100"), /reversal/);
  const repost = b.entries.find((e) => e.txn === txn && e.account === "6200")!;
  recode(b, [repost.id], "6100"); // a reposting can be recoded again
  assert.equal(balance(b, "6100"), usdc("0.40"));
  balanced(b);
});

test("recode: all-or-nothing when one selected line is refused", () => {
  const b = withBills();
  const ok = findEntries(b, { account: "6000" })[0]!, bad = findEntries(b, { account: "1010" })[0]!;
  const n = b.entries.length;
  assert.throws(() => recode(b, [ok.id, bad.id], "6200"));
  assert.equal(b.entries.length, n);
});

/* ---------- repeating invoices ---------- */
function repeating(issueDate = "2026-01-31", dueDate = "2026-02-14") {
  const b = setup();
  const t = createSales(b, { kind: "invoice", contactId: "c1", issueDate, dueDate, repeating: "monthly", lines: [{ description: "Retainer", qty: 1, unit: usdc("1").toString(), vatBp: 1500, account: "4000" }] });
  approveSales(b, t.id);
  return { b, t };
}

test("repeating: generates one draft per due month with next dates, month ends clamped from the original day", () => {
  const { b, t } = repeating();
  const made = generateDue(b, "2026-04-30");
  assert.deepEqual(made.map((d) => [d.issueDate, d.dueDate, d.status, d.period]), [
    ["2026-02-28", "2026-03-14", "draft", "2026-02"], ["2026-03-31", "2026-04-14", "draft", "2026-03"], ["2026-04-30", "2026-05-14", "draft", "2026-04"],
  ]);
  for (const d of made) {
    assert.equal(d.repeatOf, t.id);
    assert.equal(d.repeating, null); // copies are not templates themselves
    assert.equal(d.total, t.total);
    assert.deepEqual(d.lines, t.lines);
    assert.notEqual(d.lines, t.lines);
  }
});

test("repeating: idempotent per period; nothing before the next date", () => {
  const { b } = repeating("2026-03-10", "2026-03-24");
  assert.equal(generateDue(b, "2026-04-09").length, 0);
  assert.equal(generateDue(b, "2026-04-10").length, 1);
  assert.equal(generateDue(b, "2026-04-10").length, 0);
  assert.equal(generateDue(b, "2026-04-30").length, 0);
  assert.equal(generateDue(b, "2026-05-10").length, 1);
  assert.equal(b.sales.filter((d) => d.repeatOf).length, 2);
});

test("repeating: void and draft templates generate nothing; generated drafts never seed more", () => {
  const { b, t } = repeating("2026-01-10", "2026-01-24");
  const draft = createSales(b, { kind: "invoice", contactId: "c1", issueDate: "2026-01-10", dueDate: "2026-01-24", repeating: "monthly", lines: t.lines });
  void draft;
  t.status = "void";
  assert.equal(generateDue(b, "2026-06-30").length, 0);
});

test("repeating: nextRepeat shows the next date for a template", () => {
  const { b, t } = repeating("2026-01-31", "2026-02-14");
  assert.equal(nextRepeat(b, t), "2026-02-28");
  generateDue(b, "2026-02-28");
  assert.equal(nextRepeat(b, t), "2026-03-31");
});

/* ---------- public invoice ---------- */
function issued() {
  const b = setup();
  b.contacts[0]!.email = "secret@thabo.co.za";
  b.contacts[0]!.wallet = "0x9999999999999999999999999999999999999999";
  const inv = createSales(b, { kind: "invoice", contactId: "c1", issueDate: "2026-03-01", dueDate: "2026-03-15", reference: "PO 77", lines: [{ description: "Design", qty: 2, unit: usdc("0.10").toString(), vatBp: 1500, account: "4000" }] });
  approveSales(b, inv.id);
  createSales(b, { kind: "invoice", contactId: "c1", dueDate: "2099-01-01", lines: [{ description: "Other client work", qty: 1, unit: usdc("9").toString(), vatBp: 0, account: "4000" }] });
  return { b, inv };
}

test("public invoice: only whitelisted fields of that invoice, no contact email, wallet, accounts or other documents", () => {
  const { b, inv } = issued();
  const p = publicInvoice(b, shareInvoice(b, inv.id));
  assert.deepEqual(Object.keys(p).sort(), ["contact", "credited", "dueDate", "issueDate", "lines", "number", "org", "outstanding", "paid", "payment", "reference", "status", "subtotal", "total", "vat"]);
  assert.deepEqual(Object.keys(p.org), ["name"]);
  assert.deepEqual(Object.keys(p.lines[0]!).sort(), ["amount", "description", "qty", "unit", "vatBp"]);
  assert.equal(p.contact, "Thabo Traders");
  const text = JSON.stringify(p);
  for (const leak of ["secret@thabo.co.za", "0x9999", "Other client work", "4000", WALLET]) assert.ok(!text.includes(leak), leak);
  assert.equal(p.payment, null);
  assert.equal(p.outstanding, usdc("0.23").toString());
});

test("public invoice: shows an open payment request, but never creates one", () => {
  const { b, inv } = issued();
  const token = shareInvoice(b, inv.id), before = b.intents.length;
  assert.equal(publicInvoice(b, token).payment, null);
  assert.equal(b.intents.length, before);
  const i = createIntent(b, usdc("0.23"), inv.number, inv.id);
  // The invoice link is itself a secret, so it may carry the pay link's secret.
  assert.deepEqual(publicInvoice(b, token).payment, { intentId: i.id, secret: i.secret, amount: i.amount, status: "open" });
  i.status = "expired";
  assert.equal(publicInvoice(b, token).payment, null);
});

test("public invoice: drafts, voided invoices, quotes and unknown ids are not found", () => {
  const { b, inv } = issued();
  const token = shareInvoice(b, inv.id);
  const draft = b.sales.find((d) => d.status === "draft")!;
  assert.throws(() => shareInvoice(b, draft.id), /No such invoice/);
  assert.throws(() => publicInvoice(b, "invoice_99999"), /No such invoice/);
  assert.throws(() => publicInvoice(b, ""), /No such invoice/);
  const q = createSales(b, { kind: "quote", contactId: "c1", dueDate: "2099-01-01", lines: inv.lines });
  approveSales(b, q.id);
  assert.throws(() => shareInvoice(b, q.id), /No such invoice/);
  inv.status = "void";
  assert.throws(() => publicInvoice(b, token), /No such invoice/);
});

/* ---------- products and services ---------- */
test("plain USDC: exact, ungrouped, round-trips through usdc() even at 1,000 and above", () => {
  for (const v of ["0", "0.12", "1250.5", "6500", "1000000.000001", "0.000001"]) assert.equal(usdc(plainUsdc(usdc(v))), usdc(v), v);
  assert.equal(plainUsdc(usdc("6500")), "6500");
  assert.equal(plainUsdc(usdc("1250.50")), "1250.5");
});

test("items: add with unique codes and an account that matches the side; delete", () => {
  const b = setup();
  const it = addItem(b, { code: "BR-1", name: "Brand refresh", unit: usdc("6500").toString(), vatBp: 1500, account: "4000", side: "sales" });
  assert.equal(b.items!.length, 1);
  assert.throws(() => addItem(b, { code: "br-1", name: "Dup", unit: "0", vatBp: 1500, account: "4000", side: "sales" }), /already used/);
  assert.throws(() => addItem(b, { code: "X", name: "Wrong side", unit: "0", vatBp: 1500, account: "6000", side: "sales" }), /income account/);
  assert.throws(() => addItem(b, { code: "Y", name: "Wrong side", unit: "0", vatBp: 1500, account: "4000", side: "purchases" }), /expense account/);
  assert.throws(() => addItem(b, { code: "Z", name: "Bad VAT", unit: "0", vatBp: 1400, account: "4000", side: "sales" }), /VAT/);
  assert.throws(() => addItem(b, { code: "", name: "No code", unit: "0", vatBp: 0, account: "4000", side: "sales" }), /code and a name/);
  assert.throws(() => addItem(b, { code: "N", name: "Negative", unit: (-1n).toString(), vatBp: 0, account: "4000", side: "sales" }), /negative/);
  xeroAction(b, "item.delete", { id: it.id });
  assert.equal(b.items!.length, 0);
});

test("items: a line filled from an item saves to the same totals as typing it", () => {
  const b = setup();
  const it = xeroAction(b, "item.create", { code: "HOST", name: "Hosting (monthly)", unit: "1640.25", vatBp: "1500", account: "6200", side: "purchases" }) as ReturnType<typeof addItem>;
  const line = lineFromItem(it, 2);
  assert.deepEqual(line, { description: "Hosting (monthly)", qty: "2", unit: "1640.25", vatBp: "1500", account: "6200" });
  const t = totals([{ description: line.description, qty: Number(line.qty), unit: usdc(line.unit).toString(), vatBp: Number(line.vatBp), account: line.account }]);
  assert.equal(t.subtotal, usdc("3280.5"));
});

test("public invoice: reachable only by an unguessable share token, never by the sequential id", () => {
  const { b, inv } = issued();
  assert.throws(() => publicInvoice(b, inv.id), /No such invoice/);
  const token = shareInvoice(b, inv.id);
  assert.match(token, /^[A-Za-z0-9_-]{22,}$/);
  assert.equal(shareInvoice(b, inv.id), token); // stable once issued
  assert.equal(publicInvoice(b, token).number, inv.number);
  const other = createSales(b, { kind: "invoice", contactId: "c1", dueDate: "2099-01-01", lines: inv.lines });
  approveSales(b, other.id);
  assert.notEqual(shareInvoice(b, other.id), token);
  assert.equal((xeroAction(b, "invoice.share", { id: inv.id }) as { token: string }).token, token);
});
