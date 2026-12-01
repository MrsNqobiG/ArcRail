/** Rand in the books (SIMULATION): ZAR invoices, rand payments, settlement currency, T+1, and the close. */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  approveSales, backfillSettlements, beginTransfer, recordTransfer, balance, createIntentCovering, createSales, emptyBooks, enableSettlement, manualJournal, observe,
  outstanding, reconcile, retainedFees, runClose, usdcHeldForRand, type Books,
} from "./books.ts";
import { enableFiat, makeZarInvoice, payInRand, randDeposit, randOutstanding, releaseRandPayouts, setSettleIn } from "./fiatbooks.ts";
import { paymentPipeline } from "./pipeline.ts";
import { usdc, w } from "./money.ts";
import { zarCentsToUsdc as zarCentsToUsdcRaw } from "./fiat/fx.ts";
const zarCentsToUsdcExport = (c: bigint) => zarCentsToUsdcRaw(c, "18.10");

const COLLECTION = "0x00000000000000000000000000000000000c0111";
const MERCHANT = "0x00000000000000000000000000000000000d0222";
const PAYER = "0x3333333333333333333333333333333333333333";
const FRI = new Date("2026-11-27T10:00:00Z");
const MON = new Date("2026-11-30T08:00:00Z");
let n = 7700;
const tx = () => `0x${(++n).toString(16).padStart(64, "0")}`;
/** A float top-up as the API sends it: transfer kind "float", recorded once the engine has sent it. */
function topUpFloat(b: Books, amount: bigint) {
  const t = beginTransfer(b, { requestId: `float-${++n}`, amount, memo: "On-ramp float top-up", kind: "float" });
  recordTransfer(b, t.id, tx());
}
const balanced = (b: Books) => assert.equal(b.entries.reduce((s, e) => s + w(e.amount), 0n), 0n);

function books(settleIn: "USDC" | "ZAR" = "ZAR") {
  const b = emptyBooks(COLLECTION);
  enableSettlement(b, MERCHANT);
  b.settlement!.gasQuote = { perGas: "0", source: "local", at: "" };
  enableFiat(b, settleIn);
  b.contacts.push({ id: "c1", name: "Cafe", kind: "customer" });
  return b;
}
function invoice(b: Books, amount: string, zar = false) {
  const d = createSales(b, { kind: "invoice", contactId: "c1", dueDate: "2026-12-31", lines: [{ description: "Coffee", qty4: "10000", unit: usdc(amount).toString(), vatBp: 0, account: "4000" }] });
  approveSales(b, d.id, "2026-11-27");
  if (zar) makeZarInvoice(b, d.id);
  return d;
}

test("fiat accounts are added once and are closed to manual journals", () => {
  const b = books();
  enableFiat(b, "ZAR");
  for (const code of ["1030", "1040", "1060"]) assert.equal(b.accounts.filter((a) => a.code === code).length, 1);
  assert.match(b.accounts.find((a) => a.code === "1040")!.name, /SIMULATED/);
  assert.throws(() => manualJournal(b, "x", [{ account: "1040", amount: 5n }, { account: "6000", amount: -5n }]), /cannot take a manual journal/);
});

test("a ZAR invoice freezes the demo rate and shows its rand total", () => {
  const b = books();
  const d = invoice(b, "10", true);
  assert.equal(d.currency, "ZAR");
  assert.equal(d.zarRate, "18.10");
  assert.equal(d.zarTotalCents, "18100");
  b.org.rate = "20.00";
  assert.equal(randOutstanding(b, d), 18100n, "the frozen rate, not today's");
});

test("card pays at once: AR cleared, fee taken in rand, net scheduled for T+1 into the simulated bank", () => {
  const b = books("ZAR");
  const d = invoice(b, "10", true);
  const p = payInRand(b, { invoiceId: d.id, method: "card", amountCents: 18100n, requestId: "r1" }, FRI);
  assert.equal(p.status, "paid");
  assert.equal(outstanding(d), 0n);
  assert.equal(d.status, "paid");
  assert.equal(balance(b, "1100"), 0n);
  const s = b.fiat!.randSettlements[0]!;
  assert.equal(s.valueDate, "2026-11-30");
  assert.equal(s.status, "scheduled");
  assert.equal(balance(b, "6300"), w(p.fee));
  assert.equal(balance(b, "1030"), w(p.net), "rand clearing holds the net until the value date");
  assert.equal(balance(b, "1000"), 0n, "the collection wallet is never touched by rand");
  assert.equal(retainedFees(b), 0n, "rand fees are not on chain, so not in the close's fee term");
  assert.deepEqual(releaseRandPayouts(b, new Date("2026-11-29T12:00:00Z")), []);
  assert.equal(releaseRandPayouts(b, MON).length, 1);
  assert.equal(balance(b, "1040"), w(p.net));
  assert.equal(balance(b, "1030"), 0n);
  assert.equal(releaseRandPayouts(b, MON).length, 0, "released once");
  balanced(b);
});

test("the same request id never pays twice, and a payment above what is owed is refused", () => {
  const b = books();
  const d = invoice(b, "10", true);
  const a = payInRand(b, { invoiceId: d.id, method: "instant_eft", amountCents: 9050n, requestId: "same" }, FRI);
  const again = payInRand(b, { invoiceId: d.id, method: "instant_eft", amountCents: 9050n, requestId: "same" }, FRI);
  assert.equal(again.id, a.id);
  assert.equal(b.fiat!.payments.length, 1);
  assert.throws(() => payInRand(b, { invoiceId: d.id, method: "card", amountCents: 9051n, requestId: "r2" }, FRI), /more than the R90\.50 still owed/);
  balanced(b);
});

test("halves and thirds in rand leave AR at exactly zero", () => {
  for (const parts of [[9050n, 9050n], [3333n, 3333n, 3334n]]) {
    const b = books();
    const d = invoice(b, parts.length === 2 ? "10" : "5.524861", true);
    assert.equal(randOutstanding(b, d), parts.reduce((a, c) => a + c, 0n));
    parts.forEach((c, k) => payInRand(b, { invoiceId: d.id, method: "card", amountCents: c, requestId: `p${k}` }, FRI));
    assert.equal(outstanding(d), 0n);
    assert.equal(balance(b, "1100"), 0n);
    assert.equal(d.status, "paid");
    balanced(b);
  }
});

test("a bank transfer waits for its deposit; the deposit is matched by reference and then posts", () => {
  const b = books();
  const d = invoice(b, "10", true);
  const p = payInRand(b, { invoiceId: d.id, method: "bank_transfer", amountCents: 18100n, requestId: "bt" }, FRI);
  assert.equal(p.status, "pending");
  assert.match(p.reference, /^ARC-/);
  assert.equal(b.entries.length > 0 && balance(b, "1030"), 0n, "nothing posts before the money arrives");
  assert.equal(outstanding(d), w(d.total));
  const r = randDeposit(b, { reference: p.reference.toLowerCase(), amountCents: 18100n }, FRI);
  assert.equal(r.payment?.id, p.id);
  assert.equal(p.status, "paid");
  assert.equal(outstanding(d), 0n);
  balanced(b);
});

test("a deposit with an unknown reference goes to suspense with an exception, never dropped", () => {
  const b = books();
  const r = randDeposit(b, { reference: "WHO-KNOWS", amountCents: 1200n }, FRI);
  assert.equal(r.payment, null);
  assert.equal(b.fiat!.unmatched.length, 1);
  assert.ok(balance(b, "2150") < 0n);
  assert.equal(balance(b, "1030"), -balance(b, "2150"));
  balanced(b);
});

test("float top-up: operating wallet → collection wallet, booked to the on-ramp float (1060), not to the merchant's collection balance", () => {
  const b = books("USDC");
  topUpFloat(b, usdc("1"));
  assert.equal(balance(b, "1060"), usdc("1"));
  assert.equal(balance(b, "1000"), 0n, "the float is not the merchant's receipts");
  assert.equal(balance(b, "1020"), -usdc("1"));
  balanced(b);
});

test("rand in, USDC out: rand received, USDC drawn from the float into the collection wallet, then the usual USDC settlement", () => {
  const b = books("USDC");
  topUpFloat(b, usdc("1"));
  const d = invoice(b, "0.5", true);
  const cents = randOutstanding(b, d);
  const p = payInRand(b, { invoiceId: d.id, method: "card", amountCents: cents, requestId: "u" }, FRI);
  assert.equal(outstanding(d), 0n);
  assert.equal(balance(b, "1060"), usdc("1") - w(p.gross), "drawn from the float");
  assert.equal(balance(b, "1030"), w(p.gross), "the rand, held by the on-ramp against the float");
  const st = b.settlements!.find((x) => x.receiptTx === p.id)!;
  assert.ok(st, "a real USDC payout is queued, as for a USDC receipt");
  assert.equal(st.invoiceId, d.id);
  assert.equal(w(st.gross), w(p.gross));
  assert.equal(p.settlementId, st.id);
  assert.equal(balance(b, "1000"), w(p.gross) - w(st.fee), "the merchant's collection balance holds the USDC, less the fee");
  // the chain holds the float top-up; the close: chain = ledger 1000 + ArcRail's fees + the float
  const onChain = usdc("1");
  assert.equal(runClose(b, onChain - retainedFees(b) - balance(b, "1060")).ok, true);
  balanced(b);
});

test("a rand payment is refused with a plain reason when the float is short", () => {
  const b = books("USDC");
  topUpFloat(b, usdc("0.1"));
  const d = invoice(b, "0.5", true);
  assert.throws(() => payInRand(b, { invoiceId: d.id, method: "card", amountCents: randOutstanding(b, d), requestId: "s" }, FRI), /on-ramp float holds 0\.100000 USDC.*top it up/i);
  assert.equal(b.fiat!.payments.length, 0, "nothing recorded");
});

test("USDC in, rand out: the payout is rand T+1, no USDC send, and the close counts the USDC kept in the wallet", () => {
  const b = books("ZAR");
  const d = invoice(b, "0.3"); // under the 0.5 USDC risk-review limit
  const i = createIntentCovering(b, w(d.total), d.number, d.id);
  const h = tx();
  observe(b, { txHash: h, block: n, from: PAYER, to: COLLECTION, amount: i.amount, at: FRI.toISOString(), direction: "in" });
  reconcile(b, FRI);
  assert.equal((b.settlements ?? []).length, 0, "no USDC payout queued");
  const s = b.fiat!.randSettlements.find((x) => x.sourceId === h)!;
  assert.equal(s.source, "usdc");
  assert.equal(s.valueDate, "2026-11-30");
  assert.equal(usdcHeldForRand(b), w(i.amount));
  assert.equal(runClose(b, w(i.amount) - usdcHeldForRand(b)).ok, true);
  assert.deepEqual(backfillSettlements(b), [], "never paid out twice (USDC and rand)");
  const row = paymentPipeline(b).find((r) => r.txs.includes(h))!;
  assert.ok(!row.flags.some((f) => f.kind === "no_payout"));
  releaseRandPayouts(b, MON);
  assert.equal(balance(b, "1040"), w(s.net));
  balanced(b);
});

test("settlement currency is per merchant, overridable per invoice", () => {
  const b = books("USDC");
  const d = invoice(b, "10", true);
  setSettleIn(b, d.id, "ZAR");
  const p = payInRand(b, { invoiceId: d.id, method: "card", amountCents: 18100n, requestId: "o" }, FRI);
  assert.equal(p.settleIn, "ZAR");
  assert.equal(b.fiat!.randSettlements.length, 1);
});

test("rand payments are tracker rows, marked simulated, with the value date and no tx hash", () => {
  const b = books("ZAR");
  const d = invoice(b, "10", true);
  const p = payInRand(b, { invoiceId: d.id, method: "card", amountCents: 18100n, requestId: "t" }, FRI);
  const row = paymentPipeline(b).find((r) => r.id === p.id)!;
  assert.equal(row.kind, "rand");
  assert.match(row.title, /SIMULATED/);
  assert.deepEqual(row.txs, []);
  assert.match(row.status, /2026-11-30/);
  assert.equal(row.inProgress, true);
  releaseRandPayouts(b, MON);
  const done = paymentPipeline(b).find((r) => r.id === p.id)!;
  assert.equal(done.current, "done");
  assert.equal(done.inProgress, false);
});

test("the pay page sees the rand side of its own invoice only: owed, rate, references waiting, labelled simulated", async () => {
  const { intentView } = await import("./payview.ts");
  const b = books("ZAR");
  const d = invoice(b, "10", true);
  const i = createIntentCovering(b, w(d.total), d.number, d.id);
  const p = payInRand(b, { invoiceId: d.id, method: "bank_transfer", amountCents: 9050n, requestId: "pv" }, FRI);
  const v = intentView(b, i.id)!.rand!;
  assert.equal(v.simulated, true);
  assert.equal(v.currency, "ZAR");
  assert.equal(v.totalCents, "18100");
  assert.equal(v.owedCents, "9050", "a bank transfer awaiting its deposit is not owed twice");
  assert.equal(v.rate, "18.10");
  assert.deepEqual(v.waiting, [{ reference: p.reference, amountCents: "9050" }]);
  payInRand(b, { invoiceId: d.id, method: "card", amountCents: 9050n, requestId: "pv2" }, FRI);
  assert.equal(intentView(b, i.id)!.rand!.last!.valueDate, "2026-11-30");
});

test("a late deposit on an invoice already paid in USDC: AR stays 0, the surplus is customer credit, the payout matches the ledger", async () => {
  const b = books("ZAR");
  const d = invoice(b, "0.3");
  makeZarInvoice(b, d.id);
  const cents = randOutstanding(b, d);
  const p = payInRand(b, { invoiceId: d.id, method: "bank_transfer", amountCents: cents, requestId: "late" }, FRI);
  const i = createIntentCovering(b, w(d.total), d.number, d.id);
  observe(b, { txHash: tx(), block: n, from: PAYER, to: COLLECTION, amount: i.amount, at: FRI.toISOString(), direction: "in" });
  reconcile(b, FRI);
  assert.equal(outstanding(d), 0n);
  const before1030 = balance(b, "1030");
  randDeposit(b, { reference: p.reference, amountCents: cents }, FRI);
  assert.equal(balance(b, "1100"), 0n, "AR never goes negative");
  assert.equal(balance(b, "1030") - before1030 + w(p.fee), w(p.gross), "1030 takes the whole deposit, less the fee");
  assert.ok(w(p.gross) > 0n);
  assert.ok(balance(b, "2200") <= -w(p.gross), "the surplus is held as customer credit");
  const s = b.fiat!.randSettlements.find((x) => x.sourceId === p.id)!;
  assert.equal(w(s.net) + w(s.fee), w(p.gross), "fee and net come from what was posted");
  balanced(b);
});

test("a late deposit on a voided invoice goes to suspense; the invoice stays void", async () => {
  const { voidSales } = await import("./books.ts");
  const b = books("ZAR");
  const d = invoice(b, "10", true);
  const p = payInRand(b, { invoiceId: d.id, method: "bank_transfer", amountCents: 18100n, requestId: "v" }, FRI);
  voidSales(b, d.id);
  const r = randDeposit(b, { reference: p.reference, amountCents: 18100n }, FRI);
  assert.equal(d.status, "void");
  assert.equal(r.payment?.id, p.id);
  assert.match(r.reason ?? "", /voided/);
  assert.equal(balance(b, "2150"), -zarCentsToUsdcExport(18100n));
  assert.equal(b.fiat!.randSettlements.length, 0, "nothing is paid out for a void invoice");
  assert.equal(b.fiat!.unmatched.length, 1);
  assert.equal(paymentPipeline(b).find((x) => x.id === p.id)!.inProgress, true, "held in suspense needs a person");
  balanced(b);
});

test("tracker: a request paid entirely in rand says so, not 'Waiting for payment'", () => {
  const b = books("ZAR");
  const d = invoice(b, "10", true);
  const i = createIntentCovering(b, w(d.total), d.number, d.id);
  payInRand(b, { invoiceId: d.id, method: "card", amountCents: 18100n, requestId: "rq" }, FRI);
  const row = paymentPipeline(b).find((r) => r.id === i.id)!;
  assert.doesNotMatch(row.status, /Waiting for payment/);
  assert.match(row.status, /rand/i);
  assert.equal(row.inProgress, false);
});

test("tracker: a bank-rule receipt settled in rand has no 'no payout' flag", async () => {
  const { addBankRule } = await import("./books.ts");
  const b = books("ZAR");
  addBankRule(b, { name: "Stall", from: PAYER, account: "4100" });
  const h = tx();
  observe(b, { txHash: h, block: n, from: PAYER, to: COLLECTION, amount: usdc("0.03").toString(), at: FRI.toISOString(), direction: "in" });
  reconcile(b, FRI);
  assert.ok(b.fiat!.randSettlements.some((x) => x.sourceId === h));
  const row = paymentPipeline(b).find((r) => r.id === h)!;
  assert.ok(!row.flags.some((f) => f.kind === "no_payout"));
  assert.match(row.status, /rand/i);
});

test("a repeating rand invoice repeats in rand, at its own frozen rate and settlement currency", async () => {
  const { generateDue } = await import("./xero.ts");
  const b = books("USDC");
  const t = createSales(b, { kind: "invoice", contactId: "c1", issueDate: "2026-10-01", dueDate: "2026-10-15", repeating: "monthly", lines: [{ description: "Beans", qty4: "10000", unit: usdc("10").toString(), vatBp: 0, account: "4000" }] });
  approveSales(b, t.id, "2026-10-01");
  makeZarInvoice(b, t.id);
  setSettleIn(b, t.id, "ZAR");
  b.org.rate = "19.00";
  const [d] = generateDue(b, "2026-11-01");
  assert.equal(d!.currency, "ZAR");
  assert.equal(d!.zarRate, "18.10");
  assert.equal(d!.zarTotalCents, "18100");
  assert.equal(d!.settleIn, "ZAR");
});

test("rule 3: one simulated EFT per business day covers all the merchant's rand payouts, shown as one line with its payments", () => {
  const b = books("ZAR");
  const d1 = invoice(b, "10", true), d2 = invoice(b, "5", true);
  const p1 = payInRand(b, { invoiceId: d1.id, method: "card", amountCents: 18100n, requestId: "e1" }, FRI);
  const p2 = payInRand(b, { invoiceId: d2.id, method: "instant_eft", amountCents: 9050n, requestId: "e2" }, new Date("2026-11-27T15:00:00Z"));
  assert.equal(b.fiat!.efts.length, 1, "same value date, one EFT");
  const eft = b.fiat!.efts[0]!;
  assert.equal(eft.valueDate, "2026-11-30");
  assert.equal(eft.settlementIds.length, 2);
  const nets = b.fiat!.randSettlements.map((x) => BigInt(x.netCents));
  assert.equal(BigInt(eft.netCents), nets[0]! + nets[1]!);
  releaseRandPayouts(b, MON);
  assert.equal(b.fiat!.provider.payouts.length, 1, "one payout at the (simulated) bank");
  assert.equal(b.fiat!.provider.payouts[0]!.amountCents, eft.netCents);
  assert.equal(eft.status, "paid");
  assert.equal(b.entries.filter((e) => e.account === "1040").length, 1, "one ledger line for the EFT");
  assert.equal(balance(b, "1040"), w(p1.net) + w(p2.net));
  const p3 = payInRand(b, { invoiceId: invoice(b, "1", true).id, method: "card", amountCents: 1810n, requestId: "e3" }, MON);
  assert.notEqual(b.fiat!.randSettlements.find((x) => x.sourceId === p3.id)!.eftId, eft.id, "a later business day is a new EFT");
  balanced(b);
});
