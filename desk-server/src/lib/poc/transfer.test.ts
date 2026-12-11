/** Moving the merchant's own money from the operating wallet back to the collection wallet (e.g. restoring fees a bill used). */
import assert from "node:assert/strict";
import { test } from "node:test";
import { balance, beginTransfer, emptyBooks, enableSettlement, observe, post, reconcile, recordTransfer, refuseTransfer, type Books } from "./books.ts";
import { usdc, w } from "./money.ts";

const COLLECTION = "0x00000000000000000000000000000000000c0111";
const OPERATING = "0x00000000000000000000000000000000000d0222";
let n = 4400;
const tx = () => `0x${(++n).toString(16).padStart(64, "0")}`;
const balanced = (b: Books) => assert.equal(b.entries.reduce((s, e) => s + w(e.amount), 0n), 0n);

function books() {
  const b = emptyBooks(COLLECTION);
  enableSettlement(b, OPERATING);
  post(b, "Payouts received earlier", [{ account: "1020", amount: usdc("0.50") }, { account: "3000", amount: -usdc("0.50") }]);
  post(b, "Fees a bill used", [{ account: "6000", amount: usdc("0.01188") }, { account: "1000", amount: -usdc("0.01188") }]);
  return b;
}

test("a transfer is saved as sending under its request id before any send, once per request id", () => {
  const b = books();
  const t = beginTransfer(b, { requestId: "restore-fees-bill-0005", amount: usdc("0.01188"), memo: "Restore fees BILL-0005 used" });
  assert.equal(t.status, "sending");
  assert.equal(balance(b, "1000"), -usdc("0.01188"), "nothing booked until the engine confirms");
  assert.throws(() => beginTransfer(b, { requestId: "restore-fees-bill-0005", amount: usdc("0.01188"), memo: "again" }), /already/);
});

test("once sent: Dr 1000 / Cr 1020 with its memo; its arrival is that transfer, not a customer receipt", () => {
  const b = books();
  const t = beginTransfer(b, { requestId: "restore-fees-bill-0005", amount: usdc("0.01188"), memo: "Restore fees BILL-0005 used" });
  const h = tx();
  recordTransfer(b, t.id, h);
  assert.equal(t.status, "done");
  assert.equal(balance(b, "1000"), 0n, "the shortfall is restored");
  assert.equal(balance(b, "1020"), usdc("0.50") - usdc("0.01188"));
  assert.ok(b.entries.some((e) => e.memo.includes("Restore fees BILL-0005 used")));
  observe(b, { txHash: h, block: n, from: OPERATING, to: COLLECTION, amount: usdc("0.01188").toString(), at: new Date().toISOString(), direction: "in" });
  reconcile(b);
  const o = b.observed.find((x) => x.txHash === h)!;
  assert.equal(o.outcome, "matched");
  assert.match(o.rule!, /transfer from the operating wallet/);
  assert.equal(b.exceptions.length, 0);
  assert.equal((b.settlements ?? []).length, 0, "no fee, no payout");
  assert.equal(balance(b, "1000"), 0n);
  balanced(b);
});

test("a transfer cut off after signing is settled by its arrival (wallets, amount, within the hour); a refusal books nothing", () => {
  const b = books();
  const t = beginTransfer(b, { requestId: "r1", amount: usdc("0.01188"), memo: "m" });
  const h = tx();
  observe(b, { txHash: h, block: n, from: OPERATING, to: COLLECTION, amount: usdc("0.01188").toString(), at: new Date().toISOString(), direction: "in" });
  reconcile(b);
  assert.equal(t.status, "done");
  assert.equal(t.txHash, h);
  assert.equal(balance(b, "1000"), 0n);
  const r = beginTransfer(b, { requestId: "r2", amount: usdc("0.01"), memo: "m" });
  refuseTransfer(b, r.id, "Hourly cap reached.");
  assert.equal(r.status, "refused");
  assert.equal(balance(b, "1000"), 0n);
  balanced(b);
});

import { bookTransferGas } from "./books.ts";
import { journalRecord } from "./payouts.ts";
import { GENESIS, sealLine } from "../arcrail/journal.ts";

test("a transfer's gas is booked from the operating wallet: with the send, or once afterwards from the journal", () => {
  const b = books();
  const t = beginTransfer(b, { requestId: "g1", amount: usdc("0.01"), memo: "m" });
  recordTransfer(b, t.id, tx(), new Date(), usdc("0.00042"));
  assert.equal(balance(b, "6100"), usdc("0.00042"));
  assert.equal(balance(b, "1020"), usdc("0.50") - usdc("0.01") - usdc("0.00042"));
  // A transfer recorded before gas was booked: booked once, then never again.
  const u = beginTransfer(b, { requestId: "g2", amount: usdc("0.01"), memo: "m" });
  recordTransfer(b, u.id, tx());
  assert.equal(bookTransferGas(b, u.id, usdc("0.00042")), true);
  assert.equal(bookTransferGas(b, u.id, usdc("0.00042")), false);
  assert.equal(bookTransferGas(b, t.id, usdc("0.00042")), false, "already booked with the send");
  assert.equal(balance(b, "6100"), 2n * usdc("0.00042"));
  balanced(b);
});

test("the journal record carries the engine's gas for a request id", () => {
  const line = sealLine(GENESIS, { id: "g1", status: "success", txHash: "0x01", gasUsdc: "0.000420" });
  assert.deepEqual(journalRecord(line + "\n", "g1"), { status: "success", txHash: "0x01", gasUsdc: "0.000420" });
});
