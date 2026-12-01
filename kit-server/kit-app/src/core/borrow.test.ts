import assert from "node:assert/strict";
import test from "node:test";
import { healthWords } from "./format.ts";
import { classifyLoan, COLLATERAL_CAP_SATS, TOTAL_COLLATERAL_CAP_SATS, reviewAddCollateral, reviewBorrowMore, reviewWithdrawCollateral, reviewBorrow, reviewClose, reviewRepay, sats, type BorrowInput } from "./borrow.ts";

const ONE = 10n ** 18n;
const M = "0xf8a71f6df9dc7725d1c2fd848e4635d1e9ddca11da4e2dc2f9801005bd2b5d58";

test("cirBTC has 8 decimals: amounts are counted in whole units of the smallest part, never rounded", () => {
  assert.equal(sats("0.00000959"), 959n);
  assert.equal(sats("1"), 100_000_000n);
  assert.equal(sats("0.1"), 10_000_000n);
  for (const bad of ["0.000000001", "abc", "-1", "", null, undefined]) assert.equal(sats(bad), null, String(bad));
});

const quote = { collateral: "0.00000959", band: "SAFE", healthFactor: 1.237, ltv: 0.695, liquidationPrice: "60625.28797", feeWei: ONE / 50n };
const base: BorrowInput = { market: M, markets: [M], amount: "0.5", usdcWei: 3n * ONE, cirbtcSats: 1000n, lockedSats: 0n, signer: "sca", quote };
const code = (over: Partial<BorrowInput>) => {
  const r = reviewBorrow({ ...base, ...over });
  return r.ok ? "OK" : r.code;
};

test("a loan is at most 1 USDC, in a market the kit lists", () => {
  assert.equal(code({}), "OK");
  assert.equal(code({ amount: "1" }), "OK");
  assert.equal(code({ amount: "1.000001" }), "BAD_AMOUNT");
  assert.equal(code({ market: "0xabc" }), "BAD_MARKET");
});

test("before a quote exists the loan is only checked for amount and market", () => {
  assert.equal(code({ quote: undefined, cirbtcSats: null, usdcWei: null, lockedSats: null }), "OK");
});

test("a loan is refused unless the kit calls it safe and gave every number", () => {
  for (const band of ["WARN", "URGENT", "IMMINENT", "LIQUIDATABLE", "", "safe"]) assert.equal(code({ quote: { ...quote, band } }), "NOT_SAFE", band);
  assert.equal(code({ quote: { ...quote, healthFactor: null } }), "QUOTE_INCOMPLETE");
  assert.equal(code({ quote: { ...quote, ltv: null } }), "QUOTE_INCOMPLETE");
  assert.equal(code({ quote: { ...quote, liquidationPrice: null } }), "QUOTE_INCOMPLETE");
  assert.equal(code({ quote: { ...quote, collateral: "lots" } }), "QUOTE_INCOMPLETE");
  assert.equal(code({ quote: { ...quote, feeWei: null } }), "QUOTE_INCOMPLETE");
});

test("the cirBTC put up for one loan is capped at 0.00003 (a 1 USDC loan locked about 0.00002), and must be in the wallet", () => {
  assert.equal(COLLATERAL_CAP_SATS, 3_000n);
  assert.equal(code({ quote: { ...quote, collateral: "0.00003" }, cirbtcSats: 10_000n }), "OK");
  assert.equal(code({ quote: { ...quote, collateral: "0.00003001" }, cirbtcSats: 99_999n }), "COLLATERAL_CAP");
  assert.equal(code({ cirbtcSats: null }), "COLLATERAL_UNKNOWN");
  assert.equal(code({ cirbtcSats: 958n }), "NO_COLLATERAL");
  assert.equal(code({ cirbtcSats: 959n }), "OK");
});

test("a wallet held by Circle cannot open a loan: Circle's kit refused it (code 1008), so it is refused up front", () => {
  // Circle's kit: borrowing needs a wallet that can settle a combined step. A plain key wallet cannot either.
  assert.equal(code({ signer: "circle" }), "WALLET_CANNOT_BORROW");
  assert.equal(code({ signer: "key" }), "WALLET_CANNOT_BORROW");
  assert.equal(code({ signer: "sca" }), "OK");
  assert.equal(code({ signer: "circle", quote: undefined }), "OK", "a quote can still be shown");
});

test("all open loans together may lock at most 0.00006 cirBTC; an unknown total refuses", () => {
  assert.equal(TOTAL_COLLATERAL_CAP_SATS, 6_000n);
  assert.equal(code({ lockedSats: 6_000n - 959n }), "OK");
  assert.equal(code({ lockedSats: 6_000n - 958n }), "TOTAL_COLLATERAL_CAP");
  assert.equal(code({ lockedSats: null }), "LOANS_UNKNOWN");
});

test("fee money must be in the wallet: 0.05 USDC or twice the quoted fee, whichever is more", () => {
  assert.equal(code({ usdcWei: null }), "BALANCE_UNKNOWN");
  assert.equal(code({ usdcWei: ONE / 20n - 1n }), "NOT_ENOUGH_FEE");
  assert.equal(code({ usdcWei: ONE / 20n }), "OK");
  assert.equal(code({ usdcWei: ONE / 2n - 1n, quote: { ...quote, feeWei: ONE / 4n } }), "NOT_ENOUGH_FEE");
});

const loan = { loanId: "L1", owedWei: ONE / 2n };
const repay = { loanId: "L1", loans: [loan], amount: "0.25", balanceWei: 3n * ONE, hourSpentWei: 0n };
const repayCode = (over: object) => {
  const r = reviewRepay({ ...repay, ...over });
  return r.ok ? "OK" : r.code;
};

test("a repayment counts against the limits, must be for one of your loans, and is never more than is owed", () => {
  assert.equal(repayCode({}), "OK");
  assert.equal(repayCode({ loanId: "L2" }), "BAD_LOAN");
  assert.equal(repayCode({ amount: "1.5" }), "BAD_AMOUNT");
  assert.equal(repayCode({ amount: "0.500001" }), "MORE_THAN_OWED");
  assert.equal(repayCode({ loans: [{ loanId: "L1", owedWei: null }] }), "OWED_UNKNOWN");
  assert.equal(repayCode({ balanceWei: null }), "BALANCE_UNKNOWN");
  assert.equal(repayCode({ balanceWei: ONE / 4n + ONE / 20n - 1n }), "NOT_ENOUGH");
  assert.equal(repayCode({ hourSpentWei: 5n * ONE }), "HOUR_CAP");
});

test("closing a loan repays what is left, so it counts too and is refused above 1 USDC", () => {
  const closeCode = (over: object) => {
    const r = reviewClose({ loanId: "L1", loans: [loan], repaymentWei: ONE / 2n, balanceWei: 3n * ONE, hourSpentWei: 0n, ...over });
    return r.ok ? "OK" : r.code;
  };
  assert.equal(closeCode({}), "OK");
  assert.equal(closeCode({ loanId: "nope" }), "BAD_LOAN");
  assert.equal(closeCode({ repaymentWei: null }), "OWED_UNKNOWN");
  assert.equal(closeCode({ repaymentWei: ONE + 1n }), "OVER_CAP");
  assert.equal(closeCode({ balanceWei: ONE / 2n }), "NOT_ENOUGH");
  assert.equal(closeCode({ hourSpentWei: 4n * ONE + ONE / 2n + 1n }), "HOUR_CAP");
});

test("a loan action is done only when the kit confirmed it; submitted is checking", () => {
  assert.deepEqual(classifyLoan({ kind: "result", status: "confirmed", txHash: "0xaa" }), { status: "done", txHash: "0xaa" });
  assert.equal(classifyLoan({ kind: "result", status: "confirmed-details-unavailable", txHash: "0xaa" }).status, "done");
  assert.equal(classifyLoan({ kind: "result", status: "confirmed" }).status, "checking");
  assert.equal(classifyLoan({ kind: "result", status: "submitted" }).status, "checking");
  assert.equal(classifyLoan({ kind: "thrown", reason: "x", refusedBeforeSending: true }).status, "failed");
  assert.equal(classifyLoan({ kind: "thrown", reason: "x", refusedBeforeSending: false }).status, "checking");
});

test("loan health reads in plain words; an unknown band is unknown, never safe", () => {
  assert.equal(healthWords("SAFE"), "Safe");
  assert.equal(healthWords("WARN"), "Getting close");
  assert.equal(healthWords("LIQUIDATABLE"), "Can be sold off now");
  assert.equal(healthWords(null), "unknown");
  assert.equal(healthWords("something"), "unknown");
});

const open = { loanId: "L1", owedWei: ONE / 2n, collateralSats: 1000n };

test("borrowing more keeps the whole loan at 1 USDC or less, safe, and within the cirBTC limits", () => {
  const more = { loanId: "L1", loans: [open], amount: "0.25", usdcWei: ONE, lockedSats: 1000n, quote: { ...quote, collateral: "0.000005" } };
  const c = (over: object) => {
    const r = reviewBorrowMore({ ...more, ...over });
    return r.ok ? "OK" : r.code;
  };
  assert.equal(c({}), "OK");
  assert.equal(c({ loanId: "L9" }), "BAD_LOAN");
  assert.equal(c({ amount: "0.500001" }), "OVER_CAP");
  assert.equal(c({ loans: [{ ...open, owedWei: null }] }), "OWED_UNKNOWN");
  assert.equal(c({ quote: { ...quote, band: "WARN" } }), "NOT_SAFE");
  assert.equal(c({ quote: { ...quote, healthFactor: null } }), "QUOTE_INCOMPLETE");
  assert.equal(c({ lockedSats: null }), "LOANS_UNKNOWN");
  assert.equal(c({ lockedSats: 5600n }), "TOTAL_COLLATERAL_CAP");
  assert.equal(c({ usdcWei: null }), "BALANCE_UNKNOWN");
});

test("adding collateral is bound by both cirBTC limits and by what is in the wallet", () => {
  const add = { loanId: "L1", loans: [open], amount: "0.00001", cirbtcSats: 5000n, lockedSats: 1000n, usdcWei: ONE };
  const c = (over: object) => {
    const r = reviewAddCollateral({ ...add, ...over });
    return r.ok ? "OK" : r.code;
  };
  assert.equal(c({}), "OK");
  assert.equal(c({ loanId: "L9" }), "BAD_LOAN");
  assert.equal(c({ amount: "0" }), "BAD_AMOUNT");
  assert.equal(c({ amount: "0.00003001" }), "COLLATERAL_CAP");
  assert.equal(c({ lockedSats: 5001n }), "TOTAL_COLLATERAL_CAP");
  assert.equal(c({ lockedSats: null }), "LOANS_UNKNOWN");
  assert.equal(c({ cirbtcSats: 999n }), "NO_COLLATERAL");
  assert.equal(c({ cirbtcSats: null }), "COLLATERAL_UNKNOWN");
  assert.equal(c({ usdcWei: ONE / 20n - 1n }), "NOT_ENOUGH_FEE");
});

test("taking collateral back must leave the loan safe, and any repayment it needs counts against the limits", () => {
  const wd = { loanId: "L1", loans: [open], amount: "0.000004", balanceWei: 3n * ONE, hourSpentWei: 0n, quote: { band: "SAFE", repaymentWei: 0n, feeWei: 0n } };
  const c = (over: object) => {
    const r = reviewWithdrawCollateral({ ...wd, ...over });
    return r.ok ? "OK" : r.code;
  };
  assert.equal(c({}), "OK");
  assert.equal(c({ loanId: "L9" }), "BAD_LOAN");
  assert.equal(c({ amount: "0.00001001" }), "MORE_THAN_LOCKED");
  assert.equal(c({ loans: [{ ...open, collateralSats: null }] }), "COLLATERAL_UNKNOWN");
  assert.equal(c({ quote: { band: "WARN", repaymentWei: 0n, feeWei: 0n } }), "NOT_SAFE");
  assert.equal(c({ quote: { band: "SAFE", repaymentWei: null, feeWei: 0n } }), "QUOTE_INCOMPLETE");
  assert.equal(c({ quote: { band: "SAFE", repaymentWei: ONE + 1n, feeWei: 0n } }), "OVER_CAP");
  assert.equal(c({ quote: { band: "SAFE", repaymentWei: ONE / 2n, feeWei: 0n }, hourSpentWei: 5n * ONE }), "HOUR_CAP");
  assert.equal(c({ quote: { band: "SAFE", repaymentWei: ONE / 2n, feeWei: 0n }, balanceWei: ONE / 2n }), "NOT_ENOUGH");
  const r = reviewWithdrawCollateral({ ...wd, quote: { band: "SAFE", repaymentWei: ONE / 4n, feeWei: 0n } });
  assert.ok(r.ok);
  assert.equal(r.capWei, ONE / 4n);
});
