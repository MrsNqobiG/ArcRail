import assert from "node:assert/strict";
import { test } from "node:test";
import { approveSales, createIntent, createSales, emptyBooks, enableSettlement, observe, reconcile } from "./books.ts";
import { usdc } from "./money.ts";
import { intentView } from "./payview.ts";
import { sameOrigin } from "../arcrail/origin.ts";

const WALLET = "0x4d222afef3d3d82c11b1c4e3a1ee0e8e77b7fcd4";

function books() {
  const b = emptyBooks(WALLET);
  b.contacts.push({ id: "c1", name: "Secret Customer Ltd", kind: "customer", email: "private@example.com" });
  const inv = createSales(b, { kind: "invoice", contactId: "c1", dueDate: "2026-12-01", lines: [{ description: "Flat white", qty: 1, unit: usdc("0.2").toString(), vatBp: 1500, account: "4000" }] });
  approveSales(b, inv.id);
  const i = createIntent(b, usdc("0.23"), inv.number, inv.id, 3600);
  return { b, inv, i };
}

test("the public intent view has only the pay-page fields", () => {
  const { b, inv, i } = books();
  const v = intentView(b, i.id)!;
  assert.deepEqual(Object.keys(v).sort(), ["amount", "due", "expiresAt", "feeBp", "id", "invoiceNumber", "invoiceStatus", "items", "label", "last", "merchant", "paid", "rand", "settlement", "status", "tag", "wallet"]);
  assert.equal(v.settlement, null);
  assert.equal(v.merchant, b.org.name);
  assert.equal(v.invoiceNumber, inv.number);
  assert.equal(v.wallet, WALLET);
  assert.equal(v.tag, i.tag);
  assert.equal(v.last, null);
  const text = JSON.stringify(v);
  assert.doesNotMatch(text, /Secret Customer|private@example/);
});

test("the last result is the latest transfer matched to this intent, with only its public fields", () => {
  const { b, i } = books();
  observe(b, { txHash: "0x" + "a".repeat(64), block: 1, from: "0x" + "1".repeat(40), to: WALLET, amount: i.amount, at: "2026-11-27T12:00:00.000Z", direction: "in" });
  reconcile(b);
  const v = intentView(b, i.id)!;
  assert.deepEqual(Object.keys(v.last!).sort(), ["at", "outcome", "rule", "txHash"]);
  assert.equal(v.last!.outcome, "matched");
  assert.equal(v.status, "paid");
  assert.equal(v.invoiceStatus, "paid");
});

test("with settlement on, the view shows the last receipt's gross, fee, net and payout status only", () => {
  const { b, i } = books();
  enableSettlement(b, "0x" + "2".repeat(40));
  observe(b, { txHash: "0x" + "b".repeat(64), block: 1, from: "0x" + "1".repeat(40), to: WALLET, amount: i.amount, at: "2026-11-27T12:00:00.000Z", direction: "in" });
  reconcile(b);
  const s = intentView(b, i.id)!.settlement!;
  assert.deepEqual(Object.keys(s).sort(), ["feeBp", "fee", "gross", "net", "reason", "status", "txHash"].sort());
  assert.equal(s.status, "queued");
  assert.equal(s.feeBp, 150);
  assert.equal(BigInt(s.gross), BigInt(i.amount));
  assert.equal(BigInt(s.fee) + BigInt(s.net), BigInt(i.amount));
});

test("an unknown intent is null", () => {
  assert.equal(intentView(books().b, "pi_nope"), null);
});

const req = (headers: Record<string, string>) => new Request("http://127.0.0.1:8080/api/poc/action", { method: "POST", headers });

test("same-origin gate: own page and tools pass, other sites are refused", () => {
  assert.equal(sameOrigin(req({})), true);
  assert.equal(sameOrigin(req({ origin: "http://127.0.0.1:8080", "sec-fetch-site": "same-origin" })), true);
  assert.equal(sameOrigin(req({ "sec-fetch-site": "none" })), true);
  assert.equal(sameOrigin(req({ origin: "https://evil.example" })), false);
  assert.equal(sameOrigin(req({ "sec-fetch-site": "cross-site" })), false);
  assert.equal(sameOrigin(req({ "sec-fetch-site": "same-site", origin: "http://127.0.0.1:8080" })), false);
});
