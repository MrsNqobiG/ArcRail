import assert from "node:assert/strict";
import test from "node:test";
import { encodeFunctionData, erc20Abi } from "viem";
import { allowedCall } from "./calls.ts";
import {
  ARC_TESTNET_ID,
  checkFundingSign,
  checkTradeSign,
  permit2ApproveCall,
  PERMIT2,
  quoteIdHex,
  reviewStableFx,
  STABLEFX_ESCROW,
  STABLEFX_MAX_WEI,
  STABLEFX_TOKENS,
  tradeState,
  netReceived,
  tradeToFund,
  units6,
} from "./stablefx.ts";

const USDC = 10n ** 18n;
const ME = "0xf41ded4bc7612277deae2784f7ea516786efc0b4";
const NOW_S = 1_797_586_950;
const QUOTE_ID = "87d5ccd3-e043-4ed4-870b-06fcd38718fe";

/** The shape Circle's sandbox sent on 18 Dec 2026 for 2 USDC to EURC (trimmed to what is checked). */
const tradeData = (over: Record<string, unknown> = {}, witness: Record<string, unknown> = {}, consideration: Record<string, unknown> = {}) => ({
  domain: { name: "Permit2", chainId: ARC_TESTNET_ID, verifyingContract: PERMIT2 },
  types: {},
  primaryType: "PermitWitnessTransferFrom",
  message: {
    permitted: { token: STABLEFX_TOKENS.USDC, amount: "0" },
    spender: STABLEFX_ESCROW,
    nonce: "514432145264",
    deadline: String(NOW_S + 1800),
    witness: {
      consideration: { quoteId: quoteIdHex(QUOTE_ID), base: STABLEFX_TOKENS.EURC, quote: STABLEFX_TOKENS.USDC, quoteAmount: "2000000", baseAmount: "1801639", maturity: String(NOW_S), ...consideration },
      recipient: ME,
      fee: "20000",
      authorizer: "0x0000000000000000000000000000000000000000",
      ...witness,
    },
    ...over,
  },
});
const expectTrade = { recipient: ME, sell: "USDC" as const, buy: "EURC" as const, sold6: 2_000_000n, bought6: 1_801_639n, fee6: 20_000n, quoteId: QUOTE_ID, nowS: NOW_S };

test("StableFX trades start at 2 and stop at 2.5 USDC's worth, still inside the hour limit", () => {
  const base = { sell: "USDC" as const, buy: "EURC" as const, usdcWei: 10n * USDC, eurcWei: 10n * USDC, eurcUsd: "1.10", hourSpentWei: 0n };
  const ok = reviewStableFx({ ...base, amount: "2" });
  assert.ok(ok.ok);
  assert.equal(ok.ok && ok.sold6, 2_000_000n);
  assert.equal(ok.ok && ok.capWei, 2n * USDC);
  assert.equal(STABLEFX_MAX_WEI, (5n * USDC) / 2n);
  const low = reviewStableFx({ ...base, amount: "1.99" });
  assert.equal(!low.ok && low.code, "UNDER_MIN");
  const high = reviewStableFx({ ...base, amount: "2.6" });
  assert.equal(!high.ok && high.code, "OVER_CAP");
  const eur = reviewStableFx({ ...base, sell: "EURC", buy: "USDC", amount: "2.3" });
  assert.equal(!eur.ok && eur.code, "OVER_CAP", "2.3 EURC is worth 2.53 USDC at 1.10: over 2.5");
  const eurOk = reviewStableFx({ ...base, sell: "EURC", buy: "USDC", amount: "2", eurcUsd: "1.10" });
  assert.ok(eurOk.ok);
  assert.equal(eurOk.ok && eurOk.capWei, (22n * USDC) / 10n, "EURC counts at its dollar value");
  const hour = reviewStableFx({ ...base, amount: "2", hourSpentWei: (7n * USDC) / 2n });
  assert.equal(!hour.ok && hour.code, "HOUR_CAP");
  const noRate = reviewStableFx({ ...base, sell: "EURC", buy: "USDC", amount: "2", eurcUsd: null });
  assert.equal(!noRate.ok && noRate.code, "RATE_UNKNOWN");
  const poor = reviewStableFx({ ...base, amount: "2", usdcWei: 2n * USDC });
  assert.equal(!poor.ok && poor.code, "NOT_ENOUGH", "the network fee reserve stays in the wallet");
  const noEur = reviewStableFx({ ...base, sell: "EURC", buy: "USDC", amount: "2", eurcWei: USDC });
  assert.equal(!noEur.ok && noEur.code, "NOT_ENOUGH");
  const unknown = reviewStableFx({ ...base, amount: "2", usdcWei: null });
  assert.equal(!unknown.ok && unknown.code, "BALANCE_UNKNOWN");
  const bad = reviewStableFx({ ...base, amount: "2.0000001" });
  assert.equal(!bad.ok && bad.code, "BAD_AMOUNT");
});

test("the trade is signed only if it is exactly the trade the owner asked for", () => {
  assert.equal(checkTradeSign(tradeData(), expectTrade), null);
  const wrong: [string, unknown][] = [
    ["another chain", { ...tradeData(), domain: { name: "Permit2", chainId: 1, verifyingContract: PERMIT2 } }],
    ["another verifier", { ...tradeData(), domain: { name: "Permit2", chainId: ARC_TESTNET_ID, verifyingContract: "0x1111111111111111111111111111111111111111" } }],
    ["another spender", tradeData({ spender: "0x1111111111111111111111111111111111111111" })],
    ["money pulled at signing", tradeData({ permitted: { token: STABLEFX_TOKENS.USDC, amount: "2000000" } })],
    ["another token sold", tradeData({ permitted: { token: STABLEFX_TOKENS.EURC, amount: "0" } })],
    ["someone else receives", tradeData({}, { recipient: "0x2222222222222222222222222222222222222222" })],
    ["a stranger authorises", tradeData({}, { authorizer: "0x2222222222222222222222222222222222222222" })],
    ["more is sold", tradeData({}, {}, { quoteAmount: "2000001" })],
    ["the wrong currency bought", tradeData({}, {}, { base: STABLEFX_TOKENS.USDC })],
    ["another quote", tradeData({}, {}, { quoteId: quoteIdHex("d8596656-e3a0-444b-9520-5de531f1cb16") })],
    ["already expired", tradeData({ deadline: String(NOW_S - 1) })],
    ["valid for days", tradeData({ deadline: String(NOW_S + 3 * 86400) })],
    ["nothing bought", tradeData({}, {}, { baseAmount: "0" })],
    ["less bought than shown", tradeData({}, {}, { baseAmount: "1801638" })],
    ["more bought than shown (another deal)", tradeData({}, {}, { baseAmount: "1801640" })],
    ["a bigger fee than shown", tradeData({}, { fee: "20001" })],
    ["no fee given", tradeData({}, { fee: undefined })],
  ];
  for (const [why, td] of wrong) assert.notEqual(checkTradeSign(td, expectTrade), null, why);
  assert.notEqual(checkTradeSign({ ...tradeData(), primaryType: "Permit" }, expectTrade), null);
  assert.notEqual(checkTradeSign(null, expectTrade), null);
  assert.equal(quoteIdHex(QUOTE_ID), "0x0000000000000000000000000000000087d5ccd3e0434ed4870b06fcd38718fe");
  assert.equal(units6("1.801639"), 1_801_639n);
  assert.equal(units6("0.02"), 20_000n);
  assert.equal(units6("2"), 2_000_000n);
  for (const bad of ["", "1.2345678", "-1", "1e3", "abc", "0.02 EURC"]) assert.equal(units6(bad), null, bad);
});

const fundData = (over: Record<string, unknown> = {}) => ({
  domain: { name: "Permit2", chainId: ARC_TESTNET_ID, verifyingContract: PERMIT2 },
  types: {},
  primaryType: "PermitWitnessTransferFrom",
  message: { permitted: { token: STABLEFX_TOKENS.USDC, amount: "2000000" }, spender: STABLEFX_ESCROW, nonce: "77", deadline: String(NOW_S + 1800), witness: { id: "42" }, ...over },
});
const expectFund = { sell: "USDC" as const, sold6: 2_000_000n, contractTradeId: "42", nowS: NOW_S };

test("paying in is signed only for exactly the amount sold, to the trade contract, for this trade", () => {
  assert.equal(checkFundingSign(fundData(), expectFund), null);
  assert.notEqual(checkFundingSign(fundData({ permitted: { token: STABLEFX_TOKENS.USDC, amount: "2000001" } }), expectFund), null, "more than sold");
  assert.notEqual(checkFundingSign(fundData({ permitted: { token: STABLEFX_TOKENS.EURC, amount: "2000000" } }), expectFund), null, "another token");
  assert.notEqual(checkFundingSign(fundData({ spender: "0x1111111111111111111111111111111111111111" }), expectFund), null, "another spender");
  assert.notEqual(checkFundingSign(fundData({ witness: { id: "43" } }), expectFund), null, "another trade");
  assert.notEqual(checkFundingSign(fundData({ deadline: String(NOW_S - 5) }), expectFund), null, "expired");
  assert.equal(checkFundingSign(fundData({ deadline: String(NOW_S + 86401) }), expectFund), null, "Circle's 24-hour funding permit is fine");
  assert.notEqual(checkFundingSign(fundData({ deadline: String(NOW_S + 3 * 86400) }), expectFund), null, "but not days");
  assert.notEqual(checkFundingSign({ ...fundData(), domain: { name: "Permit2", chainId: 11155111, verifyingContract: PERMIT2 } }, expectFund), null, "another chain");
});

test("the trade contract may take only what one trade needs, through Permit2, and nothing else is approved", () => {
  const call = permit2ApproveCall("USDC", 2_000_000n);
  assert.equal(call.to.toLowerCase(), STABLEFX_TOKENS.USDC.toLowerCase());
  assert.deepEqual(allowedCall(call), { kind: "approve", money: false });
  assert.deepEqual(allowedCall(permit2ApproveCall("EURC", 2_000_000n)), { kind: "approve", money: false });
  assert.equal(allowedCall(permit2ApproveCall("USDC", 2_500_001n)), null, "more than one trade's worth");
  assert.equal(allowedCall(permit2ApproveCall("USDC", 0n)), null);
  const toStranger = { to: STABLEFX_TOKENS.EURC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: ["0x1111111111111111111111111111111111111111", 5n] }) };
  assert.equal(allowedCall(toStranger), null);
  const transfer = { to: STABLEFX_TOKENS.EURC, data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [PERMIT2, 5n] }) };
  assert.equal(allowedCall(transfer), null);
});

test("a trade is finished only when Circle says complete; a refund or breach is a failure", () => {
  assert.equal(tradeState("complete"), "done");
  for (const s of ["pending", "confirmed", "pending_settlement", "taker_funded", "maker_funded"]) assert.equal(tradeState(s), "waiting", s);
  for (const s of ["refunded", "breaching", "breached", "failed"]) assert.equal(tradeState(s), "failed", s);
  assert.equal(tradeState("something new"), "waiting");
});

test("a trade is paid into only if Circle's record is this wallet's trade: same currency sold, same amount, still open", () => {
  const t = { id: "521f", from: { amount: "2", currency: "USDC" }, to: { amount: "1.775095", currency: "EURC" }, status: "pending_settlement", contractTradeId: "772378" };
  assert.deepEqual(tradeToFund(t, { sell: "USDC", sold6: 2_000_000n }), { ok: true, contractTradeId: "772378" });
  assert.equal(tradeToFund({ ...t, contractTradeId: undefined }, { sell: "USDC", sold6: 2_000_000n }).ok, false, "no contract number yet");
  assert.equal(tradeToFund({ ...t, from: { amount: "2.5", currency: "USDC" } }, { sell: "USDC", sold6: 2_000_000n }).ok, false);
  assert.equal(tradeToFund({ ...t, from: { amount: "2", currency: "EURC" } }, { sell: "USDC", sold6: 2_000_000n }).ok, false);
  assert.equal(tradeToFund({ ...t, status: "refunded" }, { sell: "USDC", sold6: 2_000_000n }).ok, false);
  assert.equal(tradeToFund({ ...t, status: "taker_funded" }, { sell: "USDC", sold6: 2_000_000n }).ok, false, "already paid in: never twice");
  assert.equal(tradeToFund({ ...t, contractTradeId: 772378 }, { sell: "USDC", sold6: 2_000_000n }).ok, true);
  assert.equal(tradeToFund(null, { sell: "USDC", sold6: 2_000_000n }).ok, false);
});

test("what the wallet receives is Circle's amount less its fee (seen on Arc: 1.775095 - 0.02 = 1.755095 EURC)", () => {
  assert.equal(netReceived("1.775095", "0.02"), "1.755095");
  assert.equal(netReceived("2.2098", "0"), "2.2098");
  assert.equal(netReceived("0.01", "0.02"), null, "a fee bigger than the amount is refused");
  assert.equal(netReceived("abc", "0.02"), null);
});
