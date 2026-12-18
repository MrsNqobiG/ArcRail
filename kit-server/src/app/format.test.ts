/** Guards for the merchant app's display helpers (docs/AUDIT_BOOKS.md). */
import assert from "node:assert/strict";
import { test } from "node:test";
import { billPayOutcome, confirmText, errorsAfter, intervalText, reportCsvCell, shownError, walletProblem } from "./format.ts";

test("bill payment: an all-refused batch is a failure with the reasons, not 'done'", () => {
  const num = (id: string) => ({ b1: "BILL-0001", b2: "BILL-0002" })[id] ?? id;
  const refused = { id: "b1", refused: { detail: "This bill is 2760.000000 USDC. Nothing was signed." } };
  assert.deepEqual(billPayOutcome([refused], num), { paid: 0, problems: ["BILL-0001: This bill is 2760.000000 USDC. Nothing was signed."], failed: true });
  assert.deepEqual(billPayOutcome([refused, { id: "b2", txHash: "0xabc" }], num), { paid: 1, problems: ["BILL-0001: This bill is 2760.000000 USDC. Nothing was signed."], failed: false });
  assert.deepEqual(billPayOutcome([{ id: "b2", held: true }], num), { paid: 0, problems: ["BILL-0002: held by a risk rule for review"], failed: true });
  assert.equal(billPayOutcome([], num).failed, false);
});

test("report CSV: a cell left blank on screen is blank in the CSV too", () => {
  const f = (v: bigint) => v.toString();
  assert.equal(reportCsvCell("Opening balance", 0, 0n, f), "", "the GL opening row has no amount on screen");
  assert.equal(reportCsvCell("Closing balance", 0, 0n, f), "");
  assert.equal(reportCsvCell("Opening balance", 1, 0n, f), "0", "its running balance is shown");
  assert.equal(reportCsvCell("4000 Sales", 0, 0n, f), "0");
  assert.equal(reportCsvCell("Total", 0, 5n, f), "5");
});

test("status bar: a background refresh clears a load error but never an action's refusal", () => {
  let s = errorsAfter({ load: null, action: null }, { type: "action-failed", text: "Pay BILL-0003 failed. Nothing was paid." });
  s = errorsAfter(s, { type: "loaded" });
  assert.equal(shownError(s), "Pay BILL-0003 failed. Nothing was paid.", "the 5-second refresh must not wipe it");
  s = errorsAfter(s, { type: "load-failed", text: "offline" });
  assert.equal(shownError(s), "Pay BILL-0003 failed. Nothing was paid.");
  s = errorsAfter(s, { type: "action-started" });
  assert.equal(shownError(s), "offline");
  s = errorsAfter(s, { type: "loaded" });
  assert.equal(shownError(s), null);
  s = errorsAfter(errorsAfter(s, { type: "action-failed", text: "x" }), { type: "dismissed" });
  assert.equal(shownError(s), null);
});

test("confirm: every irreversible action names the document and what it will do", () => {
  const inv = { number: "INV-0004", kind: "invoice", status: "awaiting_payment", total: "11270000000000000000000", intentId: "pi_1" };
  assert.equal(confirmText({ action: "void", doc: inv, payLinkOpen: true }), "Void INV-0004? This reverses it in the ledger and closes its pay link. It cannot be undone.");
  assert.equal(confirmText({ action: "void", doc: { ...inv, status: "draft" }, payLinkOpen: false }), "Void INV-0004? It was never posted, so the ledger does not change. It cannot be undone.");
  assert.equal(confirmText({ action: "approve", doc: inv }), "Approve INV-0004? This posts 11,270.000000 USDC to the ledger: receivables, sales and VAT.");
  assert.equal(confirmText({ action: "approve", doc: { ...inv, number: "BILL-0002", kind: "bill" } }), "Approve BILL-0002? This posts 11,270.000000 USDC to the ledger: expenses, VAT and payables.");
  assert.equal(confirmText({ action: "approve", doc: { ...inv, number: "CN-0001", kind: "credit_note" } }), "Approve CN-0001? This posts 11,270.000000 USDC to the ledger and reduces the invoice it applies to.");
  assert.equal(confirmText({ action: "approve", doc: { ...inv, number: "QU-0001", kind: "quote" } }), "Approve QU-0001? It is marked as sent. Nothing is posted.");
  assert.equal(confirmText({ action: "markPaid", doc: { number: "BILL-0003" }, amount: 2760n * 10n ** 18n }), "Mark BILL-0003 paid? This records 2,760.000000 USDC paid from the demo operating wallet (1010). No transfer is sent.");
  assert.equal(confirmText({ action: "recode", count: 2, to: "6200 Software and subscriptions" }), "Recode 2 lines to 6200 Software and subscriptions? Each gets a reversing and reposting journal on its original date.");
  assert.equal(confirmText({ action: "recode", count: 1, to: "6200 Software" }), "Recode 1 line to 6200 Software? Each gets a reversing and reposting journal on its original date.");
  assert.equal(confirmText({ action: "deleteRule", name: "Market stall" }), 'Delete the bank rule "Market stall"? Receipts it would have coded will go to suspense instead.');
  assert.equal(confirmText({ action: "deleteItem", code: "FW", name: "Flat white" }), "Delete the item FW (Flat white)? Documents that already use it keep their lines.");
});

test("pct: a share of a whole as a whole percent for bar widths, from bigint wei with no floats on the money", async () => {
  const { pct } = await import("./format.ts");
  const u = 10n ** 18n;
  assert.equal(pct(u, 4n * u), 25);
  assert.equal(pct(0n, 0n), 0); // nothing to show, not NaN
  assert.equal(pct(5n * u, 4n * u), 100); // clamped
  assert.equal(pct(-u, 4n * u), 0); // a negative never draws backwards
  assert.equal(pct(1n, 10n ** 30n), 1); // tiny but non-zero still shows a sliver
  assert.equal(pct(2n * u, 3n * u), 67); // rounds half up
});

test("wallet check on the contact form: 0x and 40 hex characters, or blank for none", () => {
  assert.equal(walletProblem(""), null);
  assert.equal(walletProblem("  "), null);
  assert.equal(walletProblem("0x1111111111111111111111111111111111111111"), null);
  assert.equal(walletProblem(" 0xABCDEFabcdef0000000000000000000000000001 "), null);
  for (const bad of ["0x12", "1111111111111111111111111111111111111111", `0x${"g".repeat(40)}`, `0x${"1".repeat(41)}`])
    assert.match(walletProblem(bad) ?? "", /0x.*40/);
});

test("batch interval shown in plain words", () => {
  assert.equal(intervalText(60), "1 minute");
  assert.equal(intervalText(900), "15 minutes");
  assert.equal(intervalText(3600), "1 hour");
  assert.equal(intervalText(21_600), "6 hours");
  assert.equal(intervalText(90), "90 seconds");
});
