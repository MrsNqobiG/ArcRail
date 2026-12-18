/**
 * Circle StableFX trades, as pure rules. Circle's API proposes; this file decides what the wallet may sign.
 *
 * A trade (taker side): ask for a tradable quote -> sign its Permit2 witness (commits to the trade, moves nothing) ->
 * Circle creates the trade -> let Permit2 take exactly the amount sold -> sign the funding permit -> Circle pulls the
 * amount into the trade contract -> both sides settle together or the money comes back. Arc testnet only.
 *
 * Every typed-data message from Circle is checked field by field against what the owner asked for BEFORE it is
 * signed: chain, Permit2, the trade contract, the tokens, the exact amounts, our own wallet as receiver. Anything
 * unexpected means nothing is signed.
 */
import { encodeFunctionData, erc20Abi, isAddress } from "viem";
import { HOUR_CAP_WEI } from "../shared/desk.ts";
import { decimalToWei, usdValueUp } from "./rates.ts";
import { SWAP_FEE_RESERVE_WEI } from "./swap.ts";
import type { Call } from "./calls.ts";

export const ARC_TESTNET_ID = 5042002;
/** Uniswap's Permit2, the same address on every EVM chain (checked on Arc testnet's explorer). */
export const PERMIT2 = "0x000000000022D473030F116dDEE9F6B43aC78BA3" as const;
/** StableFX's trade (escrow) contract on Arc testnet, as Circle's sandbox names it in every quote (seen 18 Dec 2026). */
export const STABLEFX_ESCROW = "0xd68256f4d69c6bbecb873d8588ae0dc6b8e22e10" as const;
/** The 6-decimal ERC-20 faces of Arc testnet's USDC and EURC, the tokens StableFX trades. */
export const STABLEFX_TOKENS = {
  USDC: "0x3600000000000000000000000000000000000000",
  EURC: "0x89B50855Aa3bE2F677cD6303Cec089B5F319D72a",
} as const;
export type FxToken = keyof typeof STABLEFX_TOKENS;

const USDC = 10n ** 18n;
/** Circle StableFX's own minimum (sandbox, 18 Dec 2026: "The minimum amount for USDC is 2.00 USDC"). */
export const STABLEFX_MIN_WEI = 2n * USDC;
/**
 * The most one StableFX trade may be worth: 2.5 USDC. StableFX cannot trade under 2, so its trades have their own
 * limit, set by the owner; every other action keeps the 1 USDC limit. It still counts toward the 5 USDC an hour.
 */
export const STABLEFX_MAX_WEI = (5n * USDC) / 2n;
const TO_UNITS = 10n ** 12n;
const ZERO = "0x0000000000000000000000000000000000000000";
/** How far ahead Circle's permits may run. Circle's are about 35 minutes; anything past 2 hours is refused. */
const MAX_DEADLINE_S = 2 * 3600;
/** Circle's funding permit lives 24 hours. It can pay only the exact amount, into one trade, once (Permit2 nonce). */
const MAX_FUNDING_DEADLINE_S = 25 * 3600;

type Refusal = { ok: false; code: string; message: string };
const no = (code: string, message: string): Refusal => ({ ok: false, code, message });

export interface StableFxAsk {
  sell: FxToken;
  buy: FxToken;
  amount: string;
  usdcWei: bigint | null;
  eurcWei: bigint | null;
  eurcUsd: string | null;
  hourSpentWei: bigint;
}
export type StableFxReview = { ok: true; sell: FxToken; buy: FxToken; amount: string; wei: bigint; sold6: bigint; capWei: bigint } | Refusal;

/** Whether a StableFX trade may go ahead: amount, limits and balances. The server runs this; the screen cannot skip it. */
export function reviewStableFx(p: StableFxAsk): StableFxReview {
  if (!(p.sell in STABLEFX_TOKENS) || !(p.buy in STABLEFX_TOKENS) || p.sell === p.buy) return no("BAD_PAIR", "StableFX here trades US dollars (USDC) and euros (EURC).");
  if (!/^\d{1,6}(\.\d{1,6})?$/.test(p.amount)) return no("BAD_AMOUNT", "Enter an amount with at most 6 decimals.");
  const wei = decimalToWei(p.amount);
  if (wei === null || wei <= 0n) return no("BAD_AMOUNT", "Enter an amount with at most 6 decimals.");
  if (wei < STABLEFX_MIN_WEI) return no("UNDER_MIN", `Circle StableFX trades start at 2 ${p.sell}.`);
  let capWei = wei;
  if (p.sell === "EURC") {
    const usd = usdValueUp(wei, p.eurcUsd);
    if (usd === null) return no("RATE_UNKNOWN", "The EURC price could not be read, so the trade cannot be checked against your limits. Try again.");
    if (usd > capWei) capWei = usd;
  }
  if (capWei > STABLEFX_MAX_WEI) return no("OVER_CAP", "That is worth more than 2.5 USDC, the limit for one StableFX trade.");
  if (p.usdcWei === null || (p.sell === "EURC" && p.eurcWei === null)) return no("BALANCE_UNKNOWN", "Your balance could not be read, so nothing was traded. Try again.");
  if (p.sell === "USDC" ? p.usdcWei < wei + SWAP_FEE_RESERVE_WEI : p.eurcWei! < wei) return no("NOT_ENOUGH", `Not enough ${p.sell}. The amount, plus 0.20 USDC for network fees, must be in the wallet.`);
  if (p.usdcWei < SWAP_FEE_RESERVE_WEI) return no("NOT_ENOUGH_FEE", "Not enough USDC for the network fees. At least 0.20 USDC must be in the wallet.");
  if (p.hourSpentWei + capWei > HOUR_CAP_WEI) return no("HOUR_CAP", "This would pass the 5 USDC per hour limit. Wait a while and try again.");
  return { ok: true, sell: p.sell, buy: p.buy, amount: p.amount, wei, sold6: wei / TO_UNITS, capWei };
}

/** Circle's quote id as the bytes32 the trade contract stores: the UUID's 16 bytes, left-padded. */
export function quoteIdHex(uuid: string): string {
  const hex = uuid.replace(/-/g, "").toLowerCase();
  return /^[0-9a-f]{32}$/.test(hex) ? "0x" + hex.padStart(64, "0") : "";
}

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : null);
const same = (a: unknown, b: string) => typeof a === "string" && isAddress(a, { strict: false }) && a.toLowerCase() === b.toLowerCase();
const uint = (v: unknown): bigint | null => (typeof v === "string" && /^\d{1,78}$/.test(v) ? BigInt(v) : typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? BigInt(v) : null);

/** The common Permit2 frame of both signatures: Arc testnet, Permit2, our trade contract, a near deadline. */
function frame(td: unknown, nowS: number, maxS = MAX_DEADLINE_S): { m: Rec; problem: null } | { m: null; problem: string } {
  const t = rec(td);
  const d = rec(t?.domain);
  const m = rec(t?.message);
  if (!t || !d || !m) return { m: null, problem: "Circle's message is not a Permit2 signature." };
  if (d.name !== "Permit2" || uint(d.chainId) !== BigInt(ARC_TESTNET_ID) || !same(d.verifyingContract, PERMIT2)) return { m: null, problem: "Circle's message is not for Permit2 on Arc testnet." };
  if (t.primaryType !== "PermitWitnessTransferFrom") return { m: null, problem: "Circle's message is not the expected kind of permit." };
  if (!same(m.spender, STABLEFX_ESCROW)) return { m: null, problem: "Circle's message would let an unknown contract take the money." };
  const deadline = uint(m.deadline);
  if (deadline === null || deadline <= BigInt(nowS) || deadline > BigInt(nowS + maxS)) return { m: null, problem: "Circle's message has an unsafe time limit." };
  return { m, problem: null };
}

/** A decimal amount from Circle ("1.801639") in 6-decimal units; null unless it is a plain number with at most 6 decimals. */
export function units6(v: string): bigint | null {
  const m = /^(\d{1,12})(?:\.(\d{1,6}))?$/.exec(v);
  return m ? BigInt(m[1]!) * 1_000_000n + BigInt((m[2] ?? "").padEnd(6, "0")) : null;
}

/**
 * Checks the trade signature: it commits to exactly this quote, selling exactly the amount asked and buying exactly
 * the amount shown, for exactly the fee shown, paid to our own wallet, with no third party able to act for us, and
 * pulls nothing at signing. null = safe.
 */
export function checkTradeSign(td: unknown, x: { recipient: string; sell: FxToken; buy: FxToken; sold6: bigint; bought6: bigint; fee6: bigint; quoteId: string; nowS: number }): string | null {
  const f = frame(td, x.nowS);
  if (!f.m) return f.problem;
  const permitted = rec(f.m.permitted);
  const w = rec(f.m.witness);
  const c = rec(w?.consideration);
  if (!permitted || !w || !c) return "Circle's trade message is missing parts.";
  if (!same(permitted.token, STABLEFX_TOKENS[x.sell]) || uint(permitted.amount) !== 0n) return "Circle's trade message would move money at signing.";
  if (!same(w.recipient, x.recipient)) return "Circle's trade would pay someone other than this wallet.";
  if (!same(w.authorizer, ZERO)) return "Circle's trade names someone else who could act for this wallet.";
  if (c.quoteId !== quoteIdHex(x.quoteId) || !quoteIdHex(x.quoteId)) return "Circle's trade is for a different quote.";
  if (!same(c.quote, STABLEFX_TOKENS[x.sell]) || !same(c.base, STABLEFX_TOKENS[x.buy])) return "Circle's trade is for different currencies.";
  if (uint(c.quoteAmount) !== x.sold6) return "Circle's trade sells a different amount.";
  const bought = uint(c.baseAmount);
  if (bought === null || bought <= 0n) return "Circle's trade buys nothing.";
  if (bought !== x.bought6) return "Circle's trade buys a different amount than the price shown.";
  if (uint(w.fee) !== x.fee6) return "Circle's trade charges a different fee than the one shown.";
  return null;
}

/** Checks the funding signature: exactly the amount sold, of the currency sold, for this trade only. null = safe. */
export function checkFundingSign(td: unknown, x: { sell: FxToken; sold6: bigint; contractTradeId: string; nowS: number }): string | null {
  const f = frame(td, x.nowS, MAX_FUNDING_DEADLINE_S);
  if (!f.m) return f.problem;
  const permitted = rec(f.m.permitted);
  const w = rec(f.m.witness);
  if (!permitted || !w) return "Circle's funding message is missing parts.";
  if (!same(permitted.token, STABLEFX_TOKENS[x.sell])) return "Circle's funding message is for another currency.";
  if (uint(permitted.amount) !== x.sold6) return "Circle's funding message is for a different amount.";
  if (String(w.id ?? "") !== x.contractTradeId) return "Circle's funding message is for a different trade.";
  return null;
}

/** Lets Permit2 take up to one trade's worth of a token (6 decimals). allowedCall accepts nothing larger. */
export const permit2ApproveCall = (token: FxToken, units: bigint): Call => ({
  to: STABLEFX_TOKENS[token],
  data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [PERMIT2, units] }),
});
/** The most Permit2 may be allowed to take: one StableFX trade (2.5 in 6 decimals). */
export const PERMIT2_MAX_UNITS = STABLEFX_MAX_WEI / TO_UNITS;

/**
 * Whether Circle's record of a trade may be paid into: this wallet's trade (the currency and exact amount sold),
 * numbered on the trade contract, and still waiting for our side. A trade already paid into is never paid twice.
 */
export function tradeToFund(t: unknown, x: { sell: FxToken; sold6: bigint }): { ok: true; contractTradeId: string } | { ok: false; message: string } {
  const r = rec(t);
  const from = rec(r?.from);
  if (!r || !from) return { ok: false, message: "Circle's trade record could not be read." };
  if (from.currency !== x.sell || typeof from.amount !== "string" || units6(from.amount) !== x.sold6) return { ok: false, message: "Circle's trade is not the one agreed." };
  if (!["pending", "confirmed", "pending_settlement"].includes(String(r.status))) return { ok: false, message: `The trade is "${String(r.status)}", so nothing more is paid in.` };
  const id = typeof r.contractTradeId === "number" && Number.isSafeInteger(r.contractTradeId) ? String(r.contractTradeId) : r.contractTradeId;
  if (typeof id !== "string" || !/^\d{1,30}$/.test(id)) return { ok: false, message: "The trade has no number on the trade contract yet." };
  return { ok: true, contractTradeId: id };
}

/** What Circle's trade status means for the app. Only "complete" is finished; unknown words keep waiting. */
export function tradeState(status: string): "done" | "waiting" | "failed" {
  if (status === "complete") return "done";
  if (["refunded", "breaching", "breached", "failed"].includes(status)) return "failed";
  return "waiting";
}

/** What the wallet actually receives: Circle's quoted amount less the StableFX fee, which comes out of it. */
export function netReceived(bought: string, fee: string): string | null {
  const b = units6(bought);
  const f = units6(fee);
  if (b === null || f === null || f >= b) return null;
  const n = b - f;
  return (n / 1_000_000n).toString() + "." + (n % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "").padEnd(1, "0");
}
