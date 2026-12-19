/** Disclosures: testnet and "not legal tender" wording, the fee shown before payment, draft terms, and no claim of approval. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createIntent, emptyBooks, enableSettlement } from "../books.ts";
import { usdc } from "../money.ts";
import { intentView } from "../payview.ts";
import { LEGAL_STATUS, TERMS, TESTNET_NOTICE, feeDisclosure } from "./disclosures.ts";
import { PRIVACY_NOTICE } from "./privacy.ts";

const root = join(import.meta.dirname, "..", "..", "..", "..");
const CLAIM = /\b(is|are|being) (fully |now )?(compliant|approved|licensed|authori[sz]ed)\b|\bFSCA[- ]approved\b|\bregulated by\b/i;

test("the testnet notice says testnet, no value, not money, not legal tender", () => {
  for (const want of [/testnet/i, /no value/i, /not money/i, /not legal tender/i]) assert.match(TESTNET_NOTICE, want);
});

test("fee disclosure: who pays, how much, and that nothing is added for the payer", () => {
  const t = feeDisclosure(150);
  assert.match(t, /1\.50%/);
  assert.match(t, /No fee is added for you/);
  assert.match(t, /merchant pays/i);
  assert.match(feeDisclosure(0), /no processing fee/i);
});

test("the pay page can show the fee before payment: intentView carries the fee rate with no settlement yet", () => {
  const b = emptyBooks("0x00000000000000000000000000000000000c0111");
  enableSettlement(b, "0x00000000000000000000000000000000000d0222");
  const i = createIntent(b, usdc("0.1"), "Quick sale");
  const v = intentView(b, i.id)!;
  assert.equal(v.settlement, null);
  assert.equal(v.feeBp, 150);
});

test("draft terms are marked for counsel and cover fees, refunds, screening, records and what is not offered", () => {
  const text = JSON.stringify(TERMS);
  assert.match(TERMS.status, /DRAFT FOR COUNSEL/);
  for (const want of [/fee/i, /refund/i, /screening/i, /five years/i, /not legal tender/i, /no financial advice/i]) assert.match(text, want);
});

test("no notice, page text or the compliance map claims ArcRail is compliant, approved or licensed", () => {
  const texts = [TESTNET_NOTICE, LEGAL_STATUS, JSON.stringify(TERMS), JSON.stringify(PRIVACY_NOTICE)];
  const map = readFileSync(join(root, "docs/COMPLIANCE.md"), "utf8");
  for (const t of [...texts, map]) assert.doesNotMatch(t, CLAIM);
  assert.match(map, /controls in place; legal review required/i);
  assert.match(LEGAL_STATUS, /legal review required/i);
});
