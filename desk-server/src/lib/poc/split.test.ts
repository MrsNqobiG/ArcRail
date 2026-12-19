/** Paying in parts sums to exactly the amount due (user: "clean up the smaller leftovers too"). */
import assert from "node:assert/strict";
import { test } from "node:test";
import { approveSales, balance, createIntent, createIntentCovering, createSales, emptyBooks, observe, reconcile } from "./books.ts";
import { planParts } from "./caps.ts";
import { usdc, w } from "./money.ts";

const WALLET = "0x00000000000000000000000000000000000c0111";
const PAYER = "0x1111111111111111111111111111111111111111";
let n = 8800;
const tx = () => `0x${(++n).toString(16).padStart(64, "0")}`;

/* ---------- paying in parts sums to exactly the amount due (user: "clean up the smaller leftovers too") ---------- */

function bigInvoice(unit: string) {
  const b = emptyBooks(WALLET);
  b.contacts.push({ id: "c1", name: "Café", kind: "customer" });
  const inv = createSales(b, { kind: "invoice", contactId: "c1", dueDate: "2099-01-01", lines: [{ description: "Catering", qty: 1, unit: usdc(unit).toString(), vatBp: 1500, account: "4000" }] });
  approveSales(b, inv.id);
  b.risk.reviewAbove = usdc("5").toString(); b.risk.blockAbove = usdc("5").toString(); b.risk.velocityCount = 100; // risk is not under test here
  return { b, inv, i: createIntentCovering(b, w(inv.total), inv.number, inv.id) };
}

test("a 3-part plan pays the request exactly: matched to the same request, no credit, invoice exactly paid", () => {
  const { b, inv, i } = bigInvoice("2.00"); // 2.30 owed
  const parts = planParts(w(i.due), i.tag);
  assert.equal(parts.length, 3);
  for (const p of parts) {
    observe(b, { txHash: tx(), block: n, from: PAYER, to: WALLET, amount: p.toString(), at: new Date().toISOString(), direction: "in" });
    reconcile(b);
  }
  assert.equal(b.observed.filter((o) => o.intentId === i.id).length, 3, "every part matched to the request");
  assert.equal(b.exceptions.length, 0);
  assert.equal(i.status, "paid");
  assert.equal(w(i.paid), w(i.due));
  assert.equal(inv.status, "paid");
  assert.equal(balance(b, "2200"), 0n, "no customer credit");
});

test("the exact rest only matches a single request; two with the same remainder go to suspense", () => {
  const b = emptyBooks(WALLET);
  b.risk.velocityCount = 100; // risk is not under test here
  const a = createIntent(b, usdc("0.20"), "A", undefined, 3600, new Date(), 1111);
  const c = createIntent(b, usdc("0.20"), "C", undefined, 3600, new Date(), 2222);
  for (const r of [a, c]) {
    observe(b, { txHash: tx(), block: n, from: PAYER, to: WALLET, amount: (usdc("0.10") + BigInt(r.tag) * 10n ** 12n).toString(), at: new Date().toISOString(), direction: "in" });
    reconcile(b);
  }
  assert.equal(w(a.due) - w(a.paid), usdc("0.10"));
  assert.equal(w(c.due) - w(c.paid), usdc("0.10"));
  const h = tx();
  observe(b, { txHash: h, block: n, from: PAYER, to: WALLET, amount: usdc("0.10").toString(), at: new Date().toISOString(), direction: "in" });
  reconcile(b);
  assert.equal(b.observed.find((x) => x.txHash === h)!.outcome, "exception", "ambiguous: never guess between two requests");
  // With only one such request, the exact rest is that request's.
  const d = createIntent(b, usdc("0.30"), "D", undefined, 3600, new Date(), 3333);
  observe(b, { txHash: tx(), block: n, from: PAYER, to: WALLET, amount: (usdc("0.10") + 3333n * 10n ** 12n).toString(), at: new Date().toISOString(), direction: "in" });
  reconcile(b);
  const h2 = tx();
  observe(b, { txHash: h2, block: n, from: PAYER, to: WALLET, amount: usdc("0.20").toString(), at: new Date().toISOString(), direction: "in" });
  reconcile(b);
  assert.equal(b.observed.find((x) => x.txHash === h2)!.intentId, d.id);
  assert.equal(d.status, "paid");
});
