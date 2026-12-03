import assert from "node:assert/strict";
import test from "node:test";
import {
  addContact,
  billHashes,
  billPayable,
  bookAction,
  bookFee,
  bookPayout,
  bookReceipt,
  closeBooks,
  invoicePayable,
  newBill,
  newInvoice,
  openBooks,
  payBill,
  undoForeignFees,
  ownMoveHashes,
  undoOwnReceipts,
  whoOwes,
  billHeld,
  screenStop,
  refundable,
  bookRefund,
  screenPayout,
  settlePockets,
  reviewBatch,
  voidInvoice,
} from "./books.ts";
import { balance, post } from "../shared/desk.ts";

const ONE = 10n ** 18n;
const WALLET = "0x1111111111111111111111111111111111111111";
const SUPPLIER = "0x2222222222222222222222222222222222222222";
const D = "2026-12-01";

function start() {
  const b = openBooks(WALLET, 10n * ONE, D);
  const customer = addContact(b, { name: "Thandi's Cafe", kind: "customer" });
  const supplier = addContact(b, { name: "Bean Supplier", kind: "supplier", wallet: SUPPLIER });
  return { b, customer, supplier };
}

test("books open with what the wallet holds, as owner's money, and the ledger ties to it", () => {
  const { b } = start();
  assert.equal(balance(b, "1000"), 10n * ONE);
  assert.equal(balance(b, "3000"), -10n * ONE);
});

test("an invoice is owed once issued, and a matching payment settles it exactly once", () => {
  const { b, customer } = start();
  const inv = newInvoice(b, { contactId: customer.id, description: "Coffee order", amount: "0.5", dueDate: D, date: D });
  assert.equal(inv.status, "awaiting_payment");
  assert.equal(balance(b, "1100"), ONE / 2n);
  assert.equal(invoicePayable(b, inv.id), null);
  assert.equal(bookReceipt(b, { txHash: "0xaa", valueWei: ONE / 2n, invoiceId: inv.id, date: D }), true);
  assert.equal(bookReceipt(b, { txHash: "0xaa", valueWei: ONE / 2n, invoiceId: inv.id, date: D }), false, "the same payment is never booked twice");
  assert.equal(b.sales[0]!.status, "paid");
  assert.equal(balance(b, "1100"), 0n);
  assert.equal(balance(b, "1000"), 10n * ONE + ONE / 2n);
});

test("a pay link is refused for an invoice that is void, paid or unknown", () => {
  const { b, customer } = start();
  const a = newInvoice(b, { contactId: customer.id, description: "A", amount: "0.5", dueDate: D, date: D });
  const c = newInvoice(b, { contactId: customer.id, description: "C", amount: "0.5", dueDate: D, date: D });
  voidInvoice(b, a.id);
  bookReceipt(b, { txHash: "0xbb", valueWei: ONE / 2n, invoiceId: c.id, date: D });
  assert.match(invoicePayable(b, a.id) ?? "", /void/);
  assert.match(invoicePayable(b, c.id) ?? "", /paid/);
  assert.match(invoicePayable(b, "nope") ?? "", /No such invoice/);
  assert.equal(balance(b, "1100"), 0n, "a voided invoice is no longer owed");
});

test("money that pays too much, pays a void invoice, or has no invoice is kept apart, never counted as sales", () => {
  const { b, customer } = start();
  const inv = newInvoice(b, { contactId: customer.id, description: "A", amount: "0.5", dueDate: D, date: D });
  bookReceipt(b, { txHash: "0x01", valueWei: ONE, invoiceId: inv.id, date: D });
  assert.equal(balance(b, "2200"), -ONE / 2n, "the extra is a customer credit");
  bookReceipt(b, { txHash: "0x02", valueWei: ONE / 4n, invoiceId: null, date: D });
  assert.equal(balance(b, "2150"), -ONE / 4n, "money with no invoice waits in suspense");
  const dead = newInvoice(b, { contactId: customer.id, description: "B", amount: "0.5", dueDate: D, date: D });
  voidInvoice(b, dead.id);
  bookReceipt(b, { txHash: "0x03", valueWei: ONE / 2n, invoiceId: dead.id, date: D });
  assert.equal(balance(b, "2150"), -(ONE / 4n + ONE / 2n), "a payment for a void invoice waits in suspense too");
  assert.equal(balance(b, "4000"), -(ONE / 2n), "only the one real sale is income");
});

test("a part payment leaves the rest owed", () => {
  const { b, customer } = start();
  const inv = newInvoice(b, { contactId: customer.id, description: "A", amount: "0.5", dueDate: D, date: D });
  bookReceipt(b, { txHash: "0x04", valueWei: ONE / 5n, invoiceId: inv.id, date: D });
  assert.equal(b.sales[0]!.status, "partly_paid");
  assert.equal(balance(b, "1100"), ONE / 2n - ONE / 5n);
  assert.equal(invoicePayable(b, inv.id), null);
});

test("a bill can be paid only once it is approved, to the supplier's wallet, within 1 USDC", () => {
  const { b, supplier } = start();
  const draft = newBill(b, { contactId: supplier.id, description: "Beans", amount: "0.4", dueDate: D, date: D, approve: false });
  assert.match(billPayable(b, draft.id).ok ? "" : billPayable(b, draft.id).message!, /draft/i);
  const bill = newBill(b, { contactId: supplier.id, description: "Beans", amount: "0.4", dueDate: D, date: D });
  const ok = billPayable(b, bill.id);
  assert.ok(ok.ok);
  assert.equal(ok.to, SUPPLIER);
  assert.equal(ok.wei, (ONE * 4n) / 10n);
  const big = newBill(b, { contactId: supplier.id, description: "Machine", amount: "1.5", dueDate: D, date: D });
  assert.match(billPayable(b, big.id).message ?? "", /1 USDC/);
  const noWallet = addContact(b, { name: "No Wallet Ltd", kind: "supplier" });
  const stuck = newBill(b, { contactId: noWallet.id, description: "Thing", amount: "0.1", dueDate: D, date: D });
  assert.match(billPayable(b, stuck.id).message ?? "", /wallet address/);
  assert.match(billPayable(b, "nope").message ?? "", /No such bill/);
});

test("paying a bill clears what is owed and takes the money from the wallet; a paid bill cannot be paid again", () => {
  const { b, supplier } = start();
  const bill = newBill(b, { contactId: supplier.id, description: "Beans", amount: "0.4", dueDate: D, date: D });
  assert.equal(balance(b, "2000"), -(ONE * 4n) / 10n);
  payBill(b, bill.id, "0xcc", D);
  assert.equal(balance(b, "2000"), 0n);
  assert.equal(balance(b, "1000"), 10n * ONE - (ONE * 4n) / 10n);
  assert.match(billPayable(b, bill.id).message ?? "", /already paid/);
  assert.throws(() => payBill(b, bill.id, "0xdd", D), /already paid/);
});

test("a pay-out with no bill behind it is booked once, to be explained later", () => {
  const { b } = start();
  assert.equal(bookPayout(b, { id: "p1", wei: ONE / 10n, txHash: "0xee", date: D }), true);
  assert.equal(bookPayout(b, { id: "p1", wei: ONE / 10n, txHash: "0xee", date: D }), false);
  assert.equal(balance(b, "6900"), ONE / 10n);
  assert.equal(balance(b, "1000"), 10n * ONE - ONE / 10n);
});

test("the app's own money moves are booked as moves between its own pockets, once each", () => {
  const { b } = start();
  const done = (kind: string, wei: bigint, id: string) => bookAction(b, { id, kind, wei: wei.toString(), status: "done", createdAt: Date.parse(D) });
  assert.equal(done("deposit", ONE, "a1"), true);
  assert.equal(done("deposit", ONE, "a1"), false);
  assert.equal(balance(b, "1050"), ONE);
  done("earn-in", ONE / 2n, "a2");
  done("earn-out", ONE / 4n, "a3");
  assert.equal(balance(b, "1070"), ONE / 4n);
  done("loan-fund", ONE, "a4");
  assert.equal(balance(b, "1090"), ONE);
  done("bridge-out", ONE / 2n, "a5");
  done("bridge-in", ONE / 2n, "a6");
  assert.equal(balance(b, "1095"), 0n);
  assert.equal(balance(b, "1000"), 10n * ONE - ONE - ONE / 4n - ONE);
  assert.equal(bookAction(b, { id: "a7", kind: "deposit", wei: "5", status: "failed", createdAt: 1 }), false, "only finished moves are booked");
  assert.equal(bookAction(b, { id: "a8", kind: "delegate", wei: "0", status: "done", createdAt: 1 }), false, "moves that carry no money are not booked");
});

test("a network fee is booked only from what the chain says was paid, once per transaction", () => {
  const { b } = start();
  assert.equal(bookFee(b, "0xaa", 9n * 10n ** 15n, D), true);
  assert.equal(bookFee(b, "0xaa", 9n * 10n ** 15n, D), false);
  assert.equal(bookFee(b, "0xbb", 0n, D), false);
  assert.equal(balance(b, "6100"), 9n * 10n ** 15n);
});

test("a close compares the wallet on Arc with the books and shows any difference instead of hiding it", () => {
  const { b } = start();
  const tied = closeBooks(b, 10n * ONE, new Date(D));
  assert.equal(tied.ok, true);
  assert.equal(tied.difference, "0");
  const off = closeBooks(b, 10n * ONE - 7n, new Date(D));
  assert.equal(off.ok, false);
  assert.equal(off.difference, "-7");
  assert.equal(balance(b, "1000"), 10n * ONE, "the difference is never plugged");
});

test("a batch of bill payments is one action: at most 1 USDC in all, every bill payable, none twice", () => {
  const { b, supplier } = start();
  const b1 = newBill(b, { contactId: supplier.id, description: "A", amount: "0.4", dueDate: D, date: D });
  const b2 = newBill(b, { contactId: supplier.id, description: "B", amount: "0.5", dueDate: D, date: D });
  const b3 = newBill(b, { contactId: supplier.id, description: "C", amount: "0.2", dueDate: D, date: D });
  const ok = reviewBatch(b, [b1.id, b2.id]);
  assert.ok(ok.ok);
  assert.equal(ok.totalWei, (ONE * 9n) / 10n);
  assert.equal(ok.payments.length, 2);
  assert.match(reviewBatch(b, [b1.id, b2.id, b3.id]).message ?? "", /1 USDC/);
  assert.match(reviewBatch(b, [b1.id, b1.id]).message ?? "", /twice/);
  assert.match(reviewBatch(b, []).message ?? "", /Pick/);
  assert.match(reviewBatch(b, [b1.id, "nope"]).message ?? "", /No such bill/);
});

test("every bill payment's own transaction is listed, so each one's network fee can be read from the chain", () => {
  const { b, supplier } = start();
  const b1 = newBill(b, { contactId: supplier.id, description: "A", amount: "0.1", dueDate: D, date: D });
  const b2 = newBill(b, { contactId: supplier.id, description: "B", amount: "0.1", dueDate: D, date: D });
  newBill(b, { contactId: supplier.id, description: "C", amount: "0.1", dueDate: D, date: D });
  payBill(b, b1.id, "0xa1", D);
  payBill(b, b2.id, "0xa2", D);
  assert.deepEqual(billHashes(b).sort(), ["0xa1", "0xa2"]);
});

test("money that comes back from a pocket the books never saw filled is the owner's own money, not a negative pocket", () => {
  const { b } = start();
  const done = (kind: string, wei: bigint, id: string) => bookAction(b, { id, kind, wei: wei.toString(), status: "done", createdAt: Date.parse(D) });
  done("loan-fund", ONE / 4n, "f1");
  done("loan-sweep", ONE, "f2");
  assert.equal(balance(b, "1090"), 0n, "the pocket never goes below nothing");
  assert.equal(balance(b, "1000"), 10n * ONE - ONE / 4n + ONE);
  assert.equal(balance(b, "3000"), -(10n * ONE) - (ONE * 3n) / 4n, "the part the books never saw is owner's money");
});

test("money put into someone else's shared balance leaves the wallet and waits to be explained", () => {
  const { b } = start();
  assert.equal(bookAction(b, { id: "g1", kind: "deposit-for", wei: (ONE / 100n).toString(), status: "done", createdAt: Date.parse(D) }), true);
  assert.equal(balance(b, "6900"), ONE / 100n);
  assert.equal(balance(b, "1000"), 10n * ONE - ONE / 100n);
});

test("a pocket showing a minus is put right as owner's money held before the books opened, and only while it is minus", () => {
  const { b } = start();
  post(b, "old style", [{ account: "1000", amount: ONE }, { account: "1090", amount: -ONE }], "act:old", D);
  assert.equal(settlePockets(b, D), 1);
  assert.equal(balance(b, "1090"), 0n);
  assert.equal(balance(b, "1000"), 11n * ONE);
  assert.equal(settlePockets(b, D), 0);
});

test("a pay-out is screened: a known payee and a small amount pass; a new payee or a large amount asks for a second look; a blocked one is refused", () => {
  const { b } = start();
  const NEW = "0x3333333333333333333333333333333333333333";
  assert.equal(screenPayout(b, { to: SUPPLIER, wei: ONE / 10n, known: [] }).decision, "allow", "a saved supplier's wallet is known");
  assert.equal(screenPayout(b, { to: NEW, wei: ONE / 10n, known: [NEW.toUpperCase().replace("0X", "0x")] }).decision, "allow", "someone paid before is known");
  const fresh = screenPayout(b, { to: NEW, wei: ONE / 10n, known: [] });
  assert.equal(fresh.decision, "review");
  assert.match(fresh.reasons.join(" "), /not paid this wallet before/);
  const large = screenPayout(b, { to: SUPPLIER, wei: (ONE * 6n) / 10n, known: [] });
  assert.equal(large.decision, "review");
  assert.match(large.reasons.join(" "), /more than 0.5 USDC/);
  assert.equal(screenPayout(b, { to: "0xbad0000000000000000000000000000000000bad", wei: 1n, known: [] }).decision, "block");
  assert.equal(b.decisions.length, 5, "every screening is kept on record");
});

test("a refund goes back only on a paid invoice, never for more than was paid, and reduces sales", () => {
  const { b, customer } = start();
  const inv = newInvoice(b, { contactId: customer.id, description: "A", amount: "0.5", dueDate: D, date: D });
  assert.equal(refundable(b, inv.id).ok, false, "nothing was paid yet");
  bookReceipt(b, { txHash: "0xr1", valueWei: ONE / 2n, invoiceId: inv.id, date: D });
  const can = refundable(b, inv.id);
  assert.equal(can.ok && can.maxWei, ONE / 2n);
  assert.throws(() => bookRefund(b, { invoiceId: inv.id, wei: ONE, txHash: "0xf0", date: D }), /more than/);
  bookRefund(b, { invoiceId: inv.id, wei: ONE / 5n, txHash: "0xf1", date: D });
  assert.equal(bookRefund(b, { invoiceId: inv.id, wei: ONE / 5n, txHash: "0xf1", date: D }), false, "the same refund is booked once");
  assert.equal(balance(b, "1000"), 10n * ONE + ONE / 2n - ONE / 5n);
  assert.equal(balance(b, "4000"), -(ONE / 2n) + ONE / 5n);
  const left = refundable(b, inv.id);
  assert.equal(left.ok && left.maxWei, ONE / 2n - ONE / 5n);
  assert.equal(refundable(b, "nope").ok, false);
});

test("a screened payment goes ahead only when it passed, or when the person ticked that they took a second look", () => {
  assert.equal(screenStop({ decision: "allow", reasons: [] }, undefined), null);
  assert.match(screenStop({ decision: "review", reasons: ["This is more than 0.5 USDC."] }, undefined)!, /second look.*0\.5 USDC/);
  assert.match(screenStop({ decision: "review", reasons: [] }, "true")!, /second look/, "only a real tick counts");
  assert.equal(screenStop({ decision: "review", reasons: [] }, true), null);
  assert.match(screenStop({ decision: "block", reasons: ["This wallet is on the blocklist."] }, true)!, /refused/, "a tick never overrides a refusal");
});

test("a bill whose payment is still running or unclear cannot be paid again until a person clears it", () => {
  const holds = { bill_1: "a1", bill_2: "a2", bill_3: "a3", bill_4: "gone" };
  const actions = [
    { id: "a1", status: "checking" },
    { id: "a2", status: "running" },
    { id: "a3", status: "failed" },
  ];
  assert.match(billHeld(holds, actions, "bill_1")!, /not sure/);
  assert.match(billHeld(holds, actions, "bill_2")!, /being paid/);
  assert.equal(billHeld(holds, actions, "bill_3"), null, "a payment that clearly failed frees the bill");
  assert.match(billHeld(holds, actions, "bill_4")!, /not sure/, "a payment with no record is treated as unclear");
  assert.equal(billHeld(holds, actions, "bill_9"), null);
});

test("who owes: a paid invoice or bill drops off; a part-paid one shows the rest; late ones are marked", () => {
  const { b, customer, supplier } = start();
  const paid = newInvoice(b, { contactId: customer.id, description: "A", amount: "0.5", dueDate: D, date: D });
  bookReceipt(b, { txHash: "0xw1", valueWei: ONE / 2n, invoiceId: paid.id, date: D });
  const part = newInvoice(b, { contactId: customer.id, description: "B", amount: "0.4", dueDate: "2026-11-01", date: "2026-10-20" });
  bookReceipt(b, { txHash: "0xw2", valueWei: ONE / 10n, invoiceId: part.id, date: D });
  const gone = newInvoice(b, { contactId: customer.id, description: "C", amount: "0.3", dueDate: D, date: D });
  voidInvoice(b, gone.id);
  const settled = newBill(b, { contactId: supplier.id, description: "X", amount: "0.2", dueDate: D, date: D });
  payBill(b, settled.id, "0xw3", D);
  newBill(b, { contactId: supplier.id, description: "Y", amount: "0.1", dueDate: "2026-12-20", date: D });
  newBill(b, { contactId: supplier.id, description: "Z", amount: "0.1", dueDate: D, date: D, approve: false });
  const mine = whoOwes(b, "customers", D);
  assert.deepEqual(mine.rows, [{ contact: "Thandi's Cafe", wei: (ONE * 3n) / 10n, overdueWei: (ONE * 3n) / 10n }]);
  assert.equal(mine.totalWei, (ONE * 3n) / 10n);
  assert.equal(mine.totalWei, balance(b, "1100"), "it agrees with the ledger");
  const theirs = whoOwes(b, "suppliers", D);
  assert.deepEqual(theirs.rows, [{ contact: "Bean Supplier", wei: ONE / 10n, overdueWei: 0n }]);
  assert.equal(theirs.totalWei, -balance(b, "2000"), "a draft bill is not owed yet, and it agrees with the ledger");
});

test("money the app moved between its own pockets is not also booked as money received", () => {
  const { b } = start();
  const actions = [
    { id: "s1", kind: "loan-sweep", wei: (ONE / 2n).toString(), status: "done", createdAt: Date.parse(D), txHash: "0xAA" },
    { id: "s2", kind: "contract-step", wei: "0", status: "done", createdAt: Date.parse(D), txHash: "0xbb" },
    { id: "s3", kind: "earn-out", wei: ONE.toString(), status: "failed", createdAt: Date.parse(D), txHash: "0xcc" },
  ];
  assert.deepEqual(ownMoveHashes(actions), ["0xaa"], "only finished moves that the books record as the app's own");
  // An older version booked the arrival as a receipt too. That is undone once, and the wallet is right again.
  bookAction(b, actions[0]!);
  bookReceipt(b, { txHash: "0xaa:3", valueWei: ONE / 2n, invoiceId: null, date: D });
  assert.equal(balance(b, "1000"), 11n * ONE);
  assert.equal(undoOwnReceipts(b, ["0xaa"], D), 1);
  assert.equal(balance(b, "1000"), 10n * ONE + ONE / 2n);
  assert.equal(balance(b, "2150"), 0n);
  assert.equal(undoOwnReceipts(b, ["0xaa"], D), 0, "undone once only");
});

test("a network fee booked for a transaction the wallet did not send is taken back once, and only when the full list is known", () => {
  const { b } = start();
  bookFee(b, "0xAA", ONE / 100n, D);
  bookFee(b, "0xbb", ONE / 50n, D);
  assert.equal(undoForeignFees(b, new Set(["0xaa"]), false, D), 0, "with only part of the list nothing is taken back");
  assert.equal(undoForeignFees(b, new Set(["0xaa"]), true, D), 1);
  assert.equal(balance(b, "1000"), 10n * ONE - ONE / 100n);
  assert.equal(balance(b, "6100"), ONE / 100n);
  assert.equal(undoForeignFees(b, new Set(["0xaa"]), true, D), 0, "taken back once");
});
