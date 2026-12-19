/** Travel-rule readiness: every outbound transfer shows the originator and beneficiary details it would need, never blocks. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { beginTransfer, emptyBooks, enableSettlement, recordTransfer } from "../books.ts";
import { usdc } from "../money.ts";
import { complianceOf } from "./state.ts";
import { TRAVEL_NOTE, saveTravelInfo, setTravelThreshold, travelRows } from "./travel.ts";

const WALLET = "0x00000000000000000000000000000000000c0111";
const MERCHANT = "0x00000000000000000000000000000000000d0222";

function withTransfer(amount = "0.5") {
  const b = emptyBooks(WALLET);
  enableSettlement(b, MERCHANT);
  b.org.rate = "20.00"; // 1 USDC = R20
  const t = beginTransfer(b, { requestId: "r1", amount: usdc(amount), memo: "Top up" }, new Date("2026-11-21T09:00:00Z"));
  recordTransfer(b, t.id, `0x${"a".repeat(64)}`, new Date("2026-11-21T09:00:03Z"));
  return { b, t };
}

test("every outbound transfer is listed, valued in rand at the books' rate, with the tier that applies", () => {
  const { b, t } = withTransfer("0.5");
  const [row] = travelRows(b);
  assert.equal(row!.id, t.id);
  assert.equal(row!.zarCents, 1000n); // R10.00
  assert.equal(row!.tier, "reduced"); // below the R5,000 default
  assert.equal(row!.enforced, false);
});

test("below the threshold the reduced details are asked for: names and wallets; known wallets are filled in", () => {
  const { b } = withTransfer();
  const [row] = travelRows(b);
  assert.equal(row!.originator.wallet, MERCHANT);
  assert.equal(row!.beneficiary.wallet, WALLET);
  assert.deepEqual(row!.missing, ["originator.name", "beneficiary.name"]);
});

test("at or over a configurable threshold the full details are asked for, including identity and address", () => {
  const { b } = withTransfer("0.5");
  setTravelThreshold(b, "10"); // R10: this R10.00 transfer is at the threshold
  const [row] = travelRows(b);
  assert.equal(row!.tier, "full");
  for (const f of ["originator.name", "originator.identity", "originator.address", "beneficiary.name"]) assert.ok(row!.missing.includes(f), f);
});

test("saved details clear what they cover; identity and address are never collected on testnet", () => {
  const { b, t } = withTransfer("0.5");
  setTravelThreshold(b, "10");
  saveTravelInfo(b, t.id, { originator: { name: "Novatechnology Co", wallet: MERCHANT, account: "r1" }, beneficiary: { name: "Novatechnology Co", wallet: WALLET } }, new Date("2026-11-21T10:00:00Z"));
  const [row] = travelRows(b);
  assert.deepEqual(row!.missing, ["originator.identity", "originator.address"]);
  assert.equal(complianceOf(b).travelRecords.length, 1);
  saveTravelInfo(b, t.id, { beneficiary: { name: "Changed", wallet: WALLET } });
  assert.equal(complianceOf(b).travelRecords.length, 1, "one record per transfer, updated in place");
  assert.equal(travelRows(b)[0]!.beneficiary.name, "Changed");
});

test("bad input is refused: unknown transfer, bad wallet, ID-looking text, bad threshold", () => {
  const { b, t } = withTransfer();
  assert.throws(() => saveTravelInfo(b, "nope", {}), /No outbound transfer/);
  assert.throws(() => saveTravelInfo(b, t.id, { originator: { name: "A", wallet: "0x1" } }), /wallet/);
  assert.throws(() => saveTravelInfo(b, t.id, { originator: { name: "A 8001015009087", wallet: MERCHANT } }), /ID number/);
  assert.throws(() => setTravelThreshold(b, "-1"), /threshold/);
  assert.throws(() => setTravelThreshold(b, "abc"), /threshold/);
});

test("the note says plainly that the travel rule is not enforced on testnet", () => {
  assert.match(TRAVEL_NOTE, /not enforced on testnet/i);
  assert.match(TRAVEL_NOTE, /Directive 9/);
});
