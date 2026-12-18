/** POPIA controls: the minimum-data rule, a data subject's export, and erasure that anonymises without breaking the ledger. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { approveSales, createIntent, createSales, emptyBooks, observe, reconcile, type Books } from "../books.ts";
import { usdc } from "../money.ts";
import { trialBalance } from "../reports.ts";
import { publicInvoice, shareInvoice } from "../xero.ts";
import { PRIVACY_NOTICE, eraseContact, exportContact, minimalContact, updateContact } from "./privacy.ts";
import { complianceOf } from "./state.ts";

const WALLET = "0x00000000000000000000000000000000000c0111";
const PAYER = "0x1111111111111111111111111111111111111111";
let n = 9000;
const big = (_k: string, v: unknown) => (typeof v === "bigint" ? v.toString() : v);
const tx = () => `0x${(++n).toString(16).padStart(64, "0")}`;

function withCustomer(): { b: Books; token: string } {
  const b = emptyBooks(WALLET);
  b.contacts.push(minimalContact(b, { name: "Thandi Mokoena", kind: "customer", email: "thandi@example.co.za", wallet: PAYER }));
  const id = b.contacts[0]!.id;
  const inv = createSales(b, { kind: "invoice", contactId: id, dueDate: "2099-01-01", reference: "Thandi Mokoena order", lines: [{ description: "Flat white", qty: 1, unit: usdc("0.20").toString(), vatBp: 0, account: "4000" }] });
  approveSales(b, inv.id);
  const intent = createIntent(b, usdc("0.10"), inv.number, inv.id);
  observe(b, { txHash: tx(), block: n, from: PAYER, to: WALLET, amount: intent.amount, at: new Date().toISOString(), direction: "in" });
  reconcile(b);
  return { b, token: shareInvoice(b, inv.id) };
}

test("minimum data: only name, kind, email and wallet are kept; anything else is dropped", () => {
  const b = emptyBooks(WALLET);
  const c = minimalContact(b, { name: " Lumen ", kind: "supplier", email: "a@b.co", wallet: PAYER, idNumber: "8001015009087", phone: "0821234567", notes: "x" } as never);
  assert.deepEqual(Object.keys(c).sort(), ["email", "id", "kind", "name", "wallet"]);
  assert.equal(c.name, "Lumen");
  assert.equal(c.wallet, PAYER.toLowerCase());
});

test("minimum data: an ID number, a malformed email or wallet is refused, not stored", () => {
  const b = emptyBooks(WALLET);
  assert.throws(() => minimalContact(b, { name: "Sipho 8001015009087", kind: "customer" }), /ID number/);
  assert.throws(() => minimalContact(b, { name: "Sipho", kind: "customer", email: "not an email" }), /email/);
  assert.throws(() => minimalContact(b, { name: "Sipho", kind: "customer", wallet: "0x12" }), /wallet/);
  assert.throws(() => minimalContact(b, { name: " ", kind: "customer" }), /name/);
});

test("export: everything held about one contact, and nothing about anyone else", () => {
  const { b } = withCustomer();
  b.contacts.push({ id: "other", name: "Other Person", kind: "customer", email: "o@x.co" });
  const id = b.contacts[0]!.id;
  const e = exportContact(b, id);
  assert.equal(e.contact.name, "Thandi Mokoena");
  assert.equal(e.documents.length, 1);
  assert.equal(e.payments.length, 1);
  assert.match(e.notice, /Information Regulator/);
  assert.doesNotMatch(JSON.stringify(e), /Other Person|o@x\.co/);
  assert.throws(() => exportContact(b, "nobody"), /No contact/);
});

test("erase: personal details go, the ledger and the trial balance stay identical", () => {
  const { b, token } = withCustomer();
  const id = b.contacts[0]!.id;
  const tbBefore = JSON.stringify(trialBalance(b), big);
  const amounts = b.entries.map((e) => [e.id, e.account, e.amount]);
  const er = eraseContact(b, id, new Date("2026-11-28T00:00:00Z"));
  assert.equal(JSON.stringify(trialBalance(b), big), tbBefore);
  assert.deepEqual(b.entries.map((e) => [e.id, e.account, e.amount]), amounts);
  const c = b.contacts.find((x) => x.id === id)!;
  assert.equal(c.email, undefined);
  assert.equal(c.wallet, undefined);
  assert.doesNotMatch(c.name, /Thandi/);
  assert.doesNotMatch(publicInvoice(b, token).contact, /Thandi/);
  assert.doesNotMatch(JSON.stringify(b.sales), /Thandi/);
  assert.doesNotMatch(JSON.stringify(b.entries), /Thandi/);
  // the erasure log names fields, never the values
  assert.deepEqual(er.fields.sort(), ["email", "name", "wallet"]);
  assert.doesNotMatch(JSON.stringify(complianceOf(b).erasures), /Thandi|thandi@|0x1111/);
  // chain evidence (a public tx and its sending wallet) is kept for the retention period
  assert.equal(b.observed[0]!.from, PAYER.toLowerCase());
  assert.equal(er.keptEvidence, 1);
});

test("export and erase also cover a payment from the contact's own wallet with no invoice of theirs", () => {
  const { b } = withCustomer();
  observe(b, { txHash: tx(), block: n, from: PAYER, to: WALLET, amount: usdc("0.03").toString(), at: new Date().toISOString(), direction: "in" });
  reconcile(b);
  const id = b.contacts[0]!.id;
  assert.equal(exportContact(b, id).payments.length, 2);
  assert.equal(eraseContact(b, id).keptEvidence, 2);
});

test("erase scrubs the name from travel-rule details too", () => {
  const { b } = withCustomer();
  complianceOf(b).travelRecords.push({ id: "trv_1", subject: "x", at: "2026-11-01T00:00:00Z", beneficiary: { name: "Thandi Mokoena", wallet: PAYER } });
  eraseContact(b, b.contacts[0]!.id);
  assert.doesNotMatch(JSON.stringify(complianceOf(b).travelRecords), /Thandi/);
});

test("erase under the 'hold' rule is refused while the contact's records are under retention", () => {
  const { b } = withCustomer();
  complianceOf(b).retention.erasure = "hold";
  assert.throws(() => eraseContact(b, b.contacts[0]!.id), /retention/);
  assert.equal(b.contacts[0]!.name, "Thandi Mokoena");
});

test("erase twice is refused; a contact with no records can be erased under 'hold'", () => {
  const { b } = withCustomer();
  const id = b.contacts[0]!.id;
  eraseContact(b, id);
  assert.throws(() => eraseContact(b, id), /already erased/);
  complianceOf(b).retention.erasure = "hold";
  b.contacts.push({ id: "fresh", name: "No Records", kind: "customer", email: "n@r.co" });
  assert.equal(eraseContact(b, "fresh").keptEvidence, 0);
});

test("privacy notice covers the POPIA s18 items and is marked for legal review", () => {
  const text = JSON.stringify(PRIVACY_NOTICE);
  for (const want of [/responsible party/i, /purpose/i, /voluntary|mandatory/i, /Information Regulator/, /object/i, /correct/i, /five years|5 years/i, /across a border|outside South Africa/i, /legal review required/i])
    assert.match(text, want);
  assert.doesNotMatch(text, /\b(is|are) (fully )?(compliant|approved)\b/i);
});

test("update: name, email and wallet change under the same minimum-data rules; kind and id stay", () => {
  const b = emptyBooks(WALLET);
  b.contacts.push(minimalContact(b, { name: "Lumen", kind: "supplier", email: "a@b.co", wallet: PAYER }));
  const id = b.contacts[0]!.id;
  const c = updateContact(b, id, { name: " Lumen Roasters ", email: "orders@lumen.co.za", wallet: "0xABCDEFabcdef0000000000000000000000000001", kind: "customer", idNumber: "8001015009087" } as never);
  assert.equal(c, b.contacts[0]);
  assert.equal(c.id, id);
  assert.equal(c.kind, "supplier");
  assert.equal(c.name, "Lumen Roasters");
  assert.equal(c.email, "orders@lumen.co.za");
  assert.equal(c.wallet, "0xabcdefabcdef0000000000000000000000000001");
  assert.deepEqual(Object.keys(c).sort(), ["email", "id", "kind", "name", "wallet"]);
});

test("update: an empty email or wallet removes it; a field left out is kept", () => {
  const b = emptyBooks(WALLET);
  b.contacts.push(minimalContact(b, { name: "Lumen", kind: "supplier", email: "a@b.co", wallet: PAYER }));
  const id = b.contacts[0]!.id;
  updateContact(b, id, { email: "" });
  assert.equal(b.contacts[0]!.email, undefined);
  assert.equal(b.contacts[0]!.wallet, PAYER.toLowerCase());
  assert.equal(b.contacts[0]!.name, "Lumen");
  updateContact(b, id, { wallet: " " });
  assert.equal(b.contacts[0]!.wallet, undefined);
});

test("update: a bad wallet, email, ID number or blank name is refused and nothing changes", () => {
  const b = emptyBooks(WALLET);
  b.contacts.push(minimalContact(b, { name: "Lumen", kind: "supplier", email: "a@b.co", wallet: PAYER }));
  const id = b.contacts[0]!.id;
  const before = JSON.stringify(b.contacts[0]);
  assert.throws(() => updateContact(b, id, { wallet: "0x12" }), /wallet/);
  assert.throws(() => updateContact(b, id, { wallet: `0x${"g".repeat(40)}` }), /wallet/);
  assert.throws(() => updateContact(b, id, { wallet: PAYER.slice(2) + "00" }), /wallet/);
  assert.throws(() => updateContact(b, id, { email: "nope", name: "Changed" }), /email/);
  assert.throws(() => updateContact(b, id, { name: "Sipho 8001015009087" }), /ID number/);
  assert.throws(() => updateContact(b, id, { name: "  " }), /name/);
  assert.throws(() => updateContact(b, "nobody", { name: "X" }), /No contact/);
  assert.equal(JSON.stringify(b.contacts[0]), before);
});

test("update: an erased contact cannot be given details again", () => {
  const { b } = withCustomer();
  const id = b.contacts[0]!.id;
  eraseContact(b, id);
  assert.throws(() => updateContact(b, id, { name: "Thandi Mokoena" }), /erased/);
});
