import assert from "node:assert/strict";
import { test } from "node:test";
import { approveSales, balance, createIntent, createSales, observe, reconcile } from "./books.ts";
import { usdc, w } from "./money.ts";
import { handBooks, line, WALLET } from "./handbooks.ts";
import { followMoney, moneyMap } from "./moneymap.ts";

const RECEIPT = "0x" + "ab".repeat(32), PAYOUT = "0x" + "cd".repeat(32);

/**
 * The hand books plus, at the end of March: INV-0005 paid 2.000003 on the 29th with its payout (1.970003, fee 0.03)
 * still queued; a 0.70 receipt held for risk review on the 30th; a 0.40 receipt with no reference on the 30th.
 */
function busy() {
  const b = handBooks();
  const inv5 = createSales(b, { kind: "invoice", contactId: "c2", issueDate: "2026-03-28", dueDate: "2026-04-28", lines: [line("2", "4000", 0)] });
  approveSales(b, inv5.id);
  const i = createIntent(b, usdc("2"), inv5.number, inv5.id, 10 * 365 * 86400, new Date("2026-03-28T00:00:00Z"), 3);
  observe(b, { txHash: "0x" + "ef".repeat(32), block: 2, from: "0x1111111111111111111111111111111111111111", to: WALLET, amount: w(i.amount).toString(), at: "2026-03-29T10:00:00.000Z", direction: "in" });
  reconcile(b, new Date("2026-03-29T10:00:00Z"));
  b.risk.reviewAbove = usdc("0.5").toString();
  observe(b, { txHash: "0x" + "77".repeat(32), block: 3, from: "0x3333333333333333333333333333333333333333", to: WALLET, amount: usdc("0.7").toString(), at: "2026-03-30T08:00:00.000Z", direction: "in" });
  observe(b, { txHash: "0x" + "99".repeat(32), block: 4, from: "0x2222222222222222222222222222222222222222", to: WALLET, amount: usdc("0.4").toString(), at: "2026-03-30T09:00:00.000Z", direction: "in" });
  reconcile(b, new Date("2026-03-30T09:00:00Z"));
  return b;
}

test("money map: every unit in the collection wallet has a named owner and a reason, and they add up to the chain", () => {
  const b = busy();
  const m = moneyMap(b, "2026-03-31", { collection: usdc("3.472503") });
  const c = m.collection;
  assert.deepEqual(c.parts.map((p) => [p.key, p.amount]), [
    ["payouts_waiting", usdc("1.970003")], // INV-0005's payout, queued
    ["held", usdc("0.7")], // held for risk review
    ["suspense", usdc("0.4")], // no payment reference
    ["credits", 0n],
    ["yours_free", 0n],
    ["arcrail_fees", usdc("0.2025")], // 0.1725 + 0.03 kept as fees
    ["routed_bills", 0n],
  ]);
  assert.equal(c.merchantLedger, balance(b, "1000", "2026-03-31"));
  assert.equal(c.merchantLedger, usdc("3.070003"));
  assert.equal(c.expectedOnChain, usdc("3.272503"));
  assert.equal(c.parts.reduce((s, p) => s + p.amount, 0n), c.expectedOnChain);
  assert.deepEqual([c.onChain, c.difference, c.ties], [usdc("3.472503"), usdc("0.2"), false]);
  assert.equal(moneyMap(b, "2026-03-31", { collection: usdc("3.272503") }).collection.ties, true);
});

test("money map: each part names the Arc transactions behind it, and the wallets to check", () => {
  const b = busy();
  const m = moneyMap(b, "2026-03-31");
  const tx = (k: string) => m.collection.parts.find((p) => p.key === k)!.txs;
  assert.deepEqual(tx("payouts_waiting"), ["0x" + "ef".repeat(32)]);
  assert.deepEqual(tx("held"), ["0x" + "77".repeat(32)]);
  assert.deepEqual(tx("suspense"), ["0x" + "99".repeat(32)]);
  assert.deepEqual(tx("arcrail_fees"), [RECEIPT, "0x" + "ef".repeat(32)]);
  assert.deepEqual(m.wallets, { collection: WALLET, operating: "0x00000000000000000000000000000000000d0222" });
  assert.deepEqual(moneyMap(b, "2026-03-29").collection.parts.find((p) => p.key === "held")!.txs, []); // not there yet
});

test("money map: the other wallets, what is owed both ways, and the single total", () => {
  const m = moneyMap(busy(), "2026-03-31");
  assert.equal(m.operating.ledger, usdc("11.327507"));
  assert.equal(m.demo.ledger, usdc("97.7"));
  assert.equal(m.collection.onChain, undefined);
  assert.deepEqual(m.owedToYou, { total: usdc("9.9"), overdue: usdc("6.9") });
  assert.deepEqual(m.youOwe, { total: usdc("4.725"), overdue: usdc("1.725") });
  // Yours on Arc: the collection wallet's merchant share and the operating wallet. Demo history is not on chain.
  assert.equal(m.yoursOnChain, usdc("3.070003") + usdc("11.327507"));
});

test("money map at an earlier date: before the receipt nothing was there; the day it arrived it was paid out the same day", () => {
  const b = busy();
  const before = moneyMap(b, "2026-02-11");
  assert.equal(before.collection.expectedOnChain, 0n);
  assert.equal(before.operating.ledger, 0n);
  const day = moneyMap(b, "2026-02-12");
  assert.deepEqual(day.collection.parts.filter((p) => p.amount !== 0n).map((p) => [p.key, p.amount]), [["arcrail_fees", usdc("0.1725")]]);
  assert.equal(day.operating.ledger, usdc("11.327507"));
  const mid = moneyMap(b, "2026-03-29"); // INV-0005's payout queued that day; held and unidentified came the next day
  assert.deepEqual(mid.collection.parts.filter((p) => p.amount !== 0n).map((p) => p.key), ["payouts_waiting", "arcrail_fees"]);
});

test("money map: in flight and waiting lists name each payout with its reason", () => {
  const b = busy();
  b.settlements![1]!.reason = "The hourly cap is used up.";
  const m = moneyMap(b, "2026-03-31");
  assert.deepEqual(m.waiting.map((x) => [x.what, x.amount, x.status, x.note]), [["Payout for INV-0005", usdc("1.970003"), "queued", "The hourly cap is used up."]]);
  b.settlements![1]!.status = "sending"; b.settlements![1]!.sendingAt = "2026-03-31T12:00:00.000Z";
  assert.equal(moneyMap(b, "2026-03-31").waiting[0]!.status, "sending");
});

test("follow the money: an invoice adds up to what is owed, credited and paid, and each receipt to its fee and payout", () => {
  const b = busy();
  const f = followMoney(b, "INV-0001")!;
  assert.equal(f.title, "INV-0001 to Thabo");
  assert.deepEqual(f.parts.map((p) => [p.label, p.amount]), [["Paid", usdc("11.5")], ["Still owed", 0n]]);
  assert.equal(f.parts.reduce((s, p) => s + p.amount, 0n), f.amount);
  assert.deepEqual(f.receipts.map((r) => [r.tx, r.amount, r.fee, r.payout?.status, r.payout?.net, r.payout?.tx, r.payout?.at]), [
    [RECEIPT, usdc("11.500007"), usdc("0.1725"), "settled", usdc("11.327507"), PAYOUT, "2026-02-12T09:01:00.000Z"],
  ]);
  assert.equal(f.receipts[0]!.fee + f.receipts[0]!.payout!.net, f.receipts[0]!.amount);
  assert.match(f.summary, /paid out to your operating wallet/);
  const inv3 = followMoney(b, "INV-0003")!;
  assert.deepEqual(inv3.parts.map((p) => [p.label, p.amount]), [["Credited by CN-0001", usdc("1")], ["Still owed", usdc("3")]]);
  const inv5 = followMoney(b, b.sales.find((d) => d.number === "INV-0005")!.id)!; // by id as well as number
  assert.equal(inv5.receipts[0]!.payout!.status, "queued");
  assert.match(inv5.summary, /waiting to be paid out/);
});

test("follow the money: by transaction, for a receipt, a payout, a held receipt and one with no reference", () => {
  const b = busy();
  const r = followMoney(b, RECEIPT)!;
  assert.equal(r.kind, "receipt");
  assert.match(r.summary, /INV-0001/);
  const p = followMoney(b, PAYOUT)!;
  assert.equal(p.kind, "payout");
  assert.match(p.summary, /^Payout of 11\.327507 USDC to your operating wallet for INV-0001/);
  assert.match(followMoney(b, "0x" + "77".repeat(32))!.summary, /held for risk review/i);
  assert.match(followMoney(b, "0x" + "99".repeat(32))!.summary, /no payment reference/i);
});

test("follow the money: a bill and its payment; anything unknown is null", () => {
  const b = busy();
  const f = followMoney(b, "BILL-0001")!;
  assert.deepEqual(f.parts.map((p) => [p.label, p.amount]), [["Paid from the operating wallet (demo history)", usdc("2.3")], ["Still owed", 0n]]);
  assert.equal(followMoney(b, "nothing"), null);
});
