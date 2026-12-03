import assert from "node:assert/strict";
import test from "node:test";
import { loanWarnings, maxFeeFor, loanAddressFrom, pickLoanSca, parseLoanAddress, parseLoanKey, reviewBridgeOut, reviewDelegate, reviewRecoveryStart, reviewSellCirbtc, swapFee, walletChains, type SellInput } from "./more.ts";

const ONE = 10n ** 18n;

const sell: SellInput = { amount: "0.00000378", cirbtcSats: 378n, usdcWei: ONE, hourSpentWei: 0n, quotedOutWei: ONE / 4n, priceValueWei: ONE / 5n };
const sellCode = (over: Partial<SellInput>) => {
  const r = reviewSellCirbtc({ ...sell, ...over });
  return r.ok ? "OK" : r.code;
};

test("selling cirBTC counts the larger of its price value and the quoted USDC, and at most 1 USDC", () => {
  const r = reviewSellCirbtc(sell);
  assert.ok(r.ok);
  assert.equal(r.kit, "0.00000378");
  assert.equal(r.sats, 378n);
  assert.equal(r.capWei, ONE / 4n);
  assert.equal(sellCode({ priceValueWei: ONE + 1n }), "OVER_CAP");
  assert.equal(sellCode({ quotedOutWei: ONE + 1n, priceValueWei: null }), "OVER_CAP");
  assert.equal(sellCode({ quotedOutWei: null, priceValueWei: ONE / 5n }), "OK");
  assert.equal(sellCode({ quotedOutWei: null, priceValueWei: null }), "VALUE_UNKNOWN");
});

test("selling cirBTC needs the cirBTC itself, fee money, and room under the hour limit", () => {
  for (const amount of ["0", "abc", "0.000000001", "-1", ""]) assert.equal(sellCode({ amount }), "BAD_AMOUNT", amount);
  assert.equal(sellCode({ cirbtcSats: null }), "BALANCE_UNKNOWN");
  assert.equal(sellCode({ cirbtcSats: 377n }), "NOT_ENOUGH");
  assert.equal(sellCode({ usdcWei: null }), "BALANCE_UNKNOWN");
  assert.equal(sellCode({ usdcWei: ONE / 5n - 1n }), "NOT_ENOUGH_FEE");
  assert.equal(sellCode({ hourSpentWei: 5n * ONE - ONE / 4n + 1n }), "HOUR_CAP");
});

test("Circle's wallet list becomes the chains this wallet can sign on; anything unrecognised is left out", () => {
  assert.deepEqual(walletChains(["ARC-TESTNET", "ETH-SEPOLIA", "SOL-DEVNET", "WHATEVER"]), ["Arc_Testnet", "Ethereum_Sepolia"]);
  assert.deepEqual(walletChains([]), []);
});

const out = { chain: "Ethereum_Sepolia", walletOn: ["Arc_Testnet", "Ethereum_Sepolia"], amount: "0.5", balanceWei: 3n * ONE, hourSpentWei: 0n };
const outCode = (over: object) => {
  const r = reviewBridgeOut({ ...out, ...over });
  return r.ok ? "OK" : r.code;
};

test("bridging out is at most 1 USDC, counts against the hour limit, and only goes where this wallet exists", () => {
  assert.equal(outCode({}), "OK");
  assert.equal(outCode({ amount: "1" }), "OK");
  assert.equal(outCode({ amount: "1.000001" }), "BAD_AMOUNT");
  assert.equal(outCode({ chain: "Base_Sepolia" }), "NO_WALLET_THERE");
  assert.equal(outCode({ chain: "Arc_Testnet" }), "BAD_CHAIN");
  assert.equal(outCode({ balanceWei: null }), "BALANCE_UNKNOWN");
  assert.equal(outCode({ amount: "1", balanceWei: ONE + ONE / 5n - 1n }), "NOT_ENOUGH");
  assert.equal(outCode({ amount: "1", hourSpentWei: 4n * ONE + 1n }), "HOUR_CAP");
});

test("a loan that is not safe, or whose health is unknown, raises a warning; safe loans do not", () => {
  const w = loanWarnings([
    { loanId: "a", band: "SAFE" },
    { loanId: "b", band: "WARN" },
    { loanId: "c", band: null },
    { loanId: "d", band: "LIQUIDATABLE" },
  ]);
  assert.deepEqual(w.map((x) => x.loanId), ["d", "b", "c"]);
  assert.equal(w[0]!.urgent, true);
  assert.equal(w[1]!.urgent, false);
  assert.deepEqual(loanWarnings([]), []);
});

test("the fast-route fee for a vault deposit from another chain is capped at a tenth of the amount", () => {
  // The kit takes this cap as a whole number of USDC's smallest units (millionths).
  assert.equal(maxFeeFor(ONE), "100000");
  assert.equal(maxFeeFor(ONE / 2n), "50000");
  assert.equal(maxFeeFor(10n ** 12n), "0");
});

test("a delegate must be a real, different address", () => {
  const SELF = "0x1111111111111111111111111111111111111111";
  const code = (address: string) => {
    const r = reviewDelegate({ address, self: SELF });
    return r.ok ? "OK" : r.code;
  };
  assert.equal(code("0x2222222222222222222222222222222222222222"), "OK");
  assert.equal(code("0x12"), "BAD_ADDRESS");
  assert.equal(code("0x0000000000000000000000000000000000000000"), "ZERO_ADDRESS");
  assert.equal(code(SELF), "SELF");
});

test("a recovery withdrawal can only ask for confirmed money that is there", () => {
  const code = (amount: string, confirmedWei: bigint | null) => {
    const r = reviewRecoveryStart({ amount, confirmedWei });
    return r.ok ? "OK" : r.code;
  };
  assert.equal(code("0.1", ONE), "OK");
  assert.equal(code("0", ONE), "BAD_AMOUNT");
  assert.equal(code("0.1", null), "SHARED_UNKNOWN");
  assert.equal(code("1.5", ONE), "MORE_THAN_HELD");
});

test("no swap fee is ever sent unless a fee address and a small rate are both set", () => {
  const A = "0x2222222222222222222222222222222222222222";
  assert.equal(swapFee({}), null);
  assert.equal(swapFee({ ARCRAIL_FEE_ADDRESS: A }), null);
  assert.equal(swapFee({ ARCRAIL_SWAP_FEE_BPS: "25" }), null);
  assert.equal(swapFee({ ARCRAIL_FEE_ADDRESS: "0x12", ARCRAIL_SWAP_FEE_BPS: "25" }), null);
  for (const bps of ["0", "101", "2.5", "abc", "-1"]) assert.equal(swapFee({ ARCRAIL_FEE_ADDRESS: A, ARCRAIL_SWAP_FEE_BPS: bps }), null, bps);
  assert.deepEqual(swapFee({ ARCRAIL_FEE_ADDRESS: A, ARCRAIL_SWAP_FEE_BPS: "25" }), { recipientAddress: A, bps: 25 });
});

test("the loan wallet file must hold a proper 32-byte key, or there is no loan wallet", () => {
  const key = "0x" + "ab".repeat(32);
  assert.equal(parseLoanKey(JSON.stringify({ key })), key);
  for (const bad of ["", "{}", "not json", JSON.stringify({ key: "0x12" }), JSON.stringify({ key: 5 })]) assert.equal(parseLoanKey(bad), null, bad);
});

test("the smart-contract loan wallet file must hold a proper address, or there is none", () => {
  const address = "0x" + "ab".repeat(20);
  assert.equal(parseLoanAddress(JSON.stringify({ address })), address);
  for (const bad of ["", "{}", "nope", JSON.stringify({ address: "0x12" }), JSON.stringify({ address: "0x" + "0".repeat(40) })]) assert.equal(parseLoanAddress(bad), null, bad);
});

test("the loan wallet address comes from the setting when one is given, else from the saved file; a bad setting is never used", () => {
  const fromSetting = "0x" + "cd".repeat(20);
  const fromFile = "0x" + "ab".repeat(20);
  const file = JSON.stringify({ address: fromFile });
  assert.equal(loanAddressFrom(fromSetting, file), fromSetting);
  assert.equal(loanAddressFrom(" " + fromSetting + " ", null), fromSetting);
  assert.equal(loanAddressFrom(undefined, file), fromFile);
  assert.equal(loanAddressFrom("", file), fromFile);
  assert.equal(loanAddressFrom("0x12", file), null, "a setting that is not an address stops loans rather than falling back silently");
  assert.equal(loanAddressFrom("0x" + "0".repeat(40), file), null);
  assert.equal(loanAddressFrom(undefined, null), null);
  assert.equal(loanAddressFrom(undefined, "nope"), null);
});

test("the loan wallet is found among the main wallet's own wallets at Circle: a live smart-contract wallet on Arc, the oldest one", () => {
  const a = "0x" + "a1".repeat(20);
  const b = "0x" + "b2".repeat(20);
  const list = [
    { address: "0x" + "ee".repeat(20), blockchain: "ARC-TESTNET", accountType: "EOA", state: "LIVE", createDate: "2026-12-01T00:00:00Z" },
    { address: b, blockchain: "ARC-TESTNET", accountType: "SCA", state: "LIVE", createDate: "2026-12-03T00:00:00Z" },
    { address: a, blockchain: "ARC-TESTNET", accountType: "SCA", state: "LIVE", createDate: "2026-12-02T00:00:00Z" },
    { address: "0x" + "c3".repeat(20), blockchain: "BASE-SEPOLIA", accountType: "SCA", state: "LIVE", createDate: "2026-11-01T00:00:00Z" },
    { address: "0x" + "d4".repeat(20), blockchain: "ARC-TESTNET", accountType: "SCA", state: "FROZEN", createDate: "2026-11-01T00:00:00Z" },
  ];
  assert.equal(pickLoanSca(list), a);
  assert.equal(pickLoanSca(list.slice(0, 1)), null);
  assert.equal(pickLoanSca([]), null);
  assert.equal(pickLoanSca([{ address: "0x12", blockchain: "ARC-TESTNET", accountType: "SCA", state: "LIVE" }]), null);
});
