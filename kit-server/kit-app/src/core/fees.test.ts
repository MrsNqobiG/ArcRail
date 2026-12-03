import assert from "node:assert/strict";
import test from "node:test";
import { feeIfSentBy, sentFees } from "./fees.ts";

const ME = "0x1111111111111111111111111111111111111111";
const item = (o: Record<string, unknown>) => ({ hash: "0xaa", block_number: 10, from: { hash: ME }, fee: { value: "5" }, ...o });

test("network fees are read for every transaction the wallet itself sent after the books opened", () => {
  const page = {
    items: [
      item({ hash: "0x01", block_number: 12, fee: { value: "7" } }),
      item({ hash: "0x02", block_number: 11, from: { hash: ME.toUpperCase().replace("0X", "0x") } }),
      item({ hash: "0x03", block_number: 9 }),
      item({ hash: "0x04", block_number: 12, from: { hash: "0x2222222222222222222222222222222222222222" } }),
    ],
  };
  assert.deepEqual(sentFees(page, ME, 10), [
    { txHash: "0x01", feeWei: 7n },
    { txHash: "0x02", feeWei: 5n },
  ]);
});

test("an answer that is not a list of transactions, or has a fee that is not a whole number, gives nothing rather than a guess", () => {
  assert.deepEqual(sentFees(null, ME, 0), []);
  assert.deepEqual(sentFees({ items: "no" }, ME, 0), []);
  assert.deepEqual(sentFees({ items: [item({ fee: { value: "1.5" } }), item({ fee: null }), item({ hash: 5 })] }, ME, 0), []);
});

test("a fee read from a receipt counts only when the wallet itself sent that transaction", () => {
  assert.equal(feeIfSentBy({ from: ME, gasUsed: 10n, effectiveGasPrice: 3n }, ME), 30n);
  assert.equal(feeIfSentBy({ from: ME.toUpperCase().replace("0X", "0x"), gasUsed: 10n, effectiveGasPrice: 3n }, ME), 30n);
  assert.equal(feeIfSentBy({ from: "0x2222222222222222222222222222222222222222", gasUsed: 10n, effectiveGasPrice: 3n }, ME), null, "another wallet paid that fee");
});
