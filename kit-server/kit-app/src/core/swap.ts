/**
 * The rules a swap must pass, and what a swap attempt means. Pure: no network, no key.
 * Amounts for both tokens are held at 18 decimals ("wei"); EURC's 6-decimal balance is scaled up when it is read.
 */
import { HOUR_CAP_WEI, kitAmount, MAX_TRANSFER_WEI } from "../shared/desk.ts";
import { usdValueUp } from "./rates.ts";

export const SWAP_TOKENS = ["USDC", "EURC", "CIRBTC"] as const;
/** The swaps this app offers. cirBTC can only be bought (to back a loan); selling it is not offered. */
export const SWAP_PAIRS = ["USDC>EURC", "EURC>USDC", "USDC>CIRBTC"] as const;
export type SwapToken = (typeof SWAP_TOKENS)[number];

/**
 * Held back in USDC for a swap's fees. The kit quoted 0.05 to 0.07 USDC for one swap on Arc testnet, and this
 * wallet type approves first (a second transaction), so the pay-out reserve of 0.05 is too small here.
 */
export const SWAP_FEE_RESERVE_WEI = 200_000_000_000_000_000n;
export const DEFAULT_SLIPPAGE_BPS = 300;
/** The one retry on thin liquidity uses this, and nothing may go above it. */
export const RETRY_SLIPPAGE_BPS = 1000;

export interface SwapInput {
  tokenIn: string;
  tokenOut: string;
  amount: string;
  /** null when a balance could not be read. */
  usdcWei: bigint | null;
  eurcWei: bigint | null;
  hourSpentWei: bigint;
  /** The kit's dollar price for EURC. null when unknown. */
  eurcUsd: string | null;
  slippageBps?: number;
  /** The kit's fee estimate, when there is one. */
  feeWei?: bigint | null;
}

export type SwapReview =
  | { ok: true; tokenIn: SwapToken; tokenOut: SwapToken; wei: bigint; kit: string; capWei: bigint; slippageBps: number }
  | { ok: false; code: string; message: string };

const no = (code: string, message: string): SwapReview => ({ ok: false, code, message });
const isToken = (t: string): t is SwapToken => (SWAP_TOKENS as readonly string[]).includes(t);

export function reviewSwap(p: SwapInput): SwapReview {
  if (!isToken(p.tokenIn) || !isToken(p.tokenOut) || !(SWAP_PAIRS as readonly string[]).includes(`${p.tokenIn}>${p.tokenOut}`)) {
    return no("BAD_PAIR", "You can swap USDC to EURC, EURC to USDC, or USDC to cirBTC.");
  }
  const slippageBps = p.slippageBps ?? DEFAULT_SLIPPAGE_BPS;
  if (!Number.isInteger(slippageBps) || slippageBps < 1 || slippageBps > RETRY_SLIPPAGE_BPS) {
    return no("BAD_SLIPPAGE", "The price allowance must be between 0.01% and 10%.");
  }
  let amt: { wei: bigint; kit: string };
  try {
    amt = kitAmount(p.amount);
  } catch {
    return no("BAD_AMOUNT", "Enter an amount between 0.000001 and 1, with at most 6 decimals.");
  }
  // What counts against the limits: USDC at face value; EURC at its dollar value, never less than one for one.
  let capWei = amt.wei;
  if (p.tokenIn === "EURC") {
    const usd = usdValueUp(amt.wei, p.eurcUsd);
    if (usd === null) return no("RATE_UNKNOWN", "The EURC price could not be read, so the swap cannot be checked against your limits. Try again.");
    if (usd > capWei) capWei = usd;
  }
  if (capWei > MAX_TRANSFER_WEI) return no("OVER_CAP", "That is worth more than 1 USDC, the limit for one action.");
  if (p.usdcWei === null || (p.tokenIn === "EURC" && p.eurcWei === null)) {
    return no("BALANCE_UNKNOWN", "Your balance could not be read, so nothing was swapped. Try again.");
  }
  const fee = p.feeWei ?? 0n;
  const reserve = fee * 2n > SWAP_FEE_RESERVE_WEI ? fee * 2n : SWAP_FEE_RESERVE_WEI;
  if (p.tokenIn === "USDC") {
    if (p.usdcWei < amt.wei + reserve) return no("NOT_ENOUGH", "Not enough USDC. The amount plus a fee reserve of at least 0.20 USDC must be in the wallet.");
  } else {
    if (p.eurcWei! < amt.wei) return no("NOT_ENOUGH", "Not enough EURC.");
    if (p.usdcWei < reserve) return no("NOT_ENOUGH_FEE", "Not enough USDC for the fees. At least 0.20 USDC must be in the wallet.");
  }
  if (p.hourSpentWei + capWei > HOUR_CAP_WEI) return no("HOUR_CAP", "This would pass the 5 USDC per hour limit. Try a smaller amount or wait.");
  return { ok: true, tokenIn: p.tokenIn, tokenOut: p.tokenOut, wei: amt.wei, kit: amt.kit, capWei, slippageBps };
}

export type SwapOutcome =
  | { status: "done"; txHash: string; explorerUrl?: string; amountOut?: string }
  | { status: "failed"; reason: string; txHash?: string; explorerUrl?: string; retryAtBps?: number }
  | { status: "checking"; reason: string; txHash?: string; explorerUrl?: string };

/** What came back from the kit, reduced to the facts that matter. */
export type SwapAttempt = { slippageBps: number; isRetry: boolean } & (
  | { kind: "result"; status: string; txHash?: string; explorerUrl?: string; amountOut?: string }
  | { kind: "thrown"; reason: string; errorType?: string; errorName?: string }
);

/**
 * Done only with a finished status and a hash. Failed only when it is certain nothing is in flight: the kit refused
 * before sending, no route had enough liquidity, or the swap reverted on chain. Everything else is "checking".
 * A retry is offered once, at 10%, only after a failure that a wider price allowance could fix.
 */
export function classifySwap(a: SwapAttempt): SwapOutcome {
  const retry = !a.isRetry && a.slippageBps < RETRY_SLIPPAGE_BPS ? { retryAtBps: RETRY_SLIPPAGE_BPS } : {};
  if (a.kind === "thrown") {
    if (a.errorType === "LIQUIDITY") {
      return { status: "failed", reason: "Not enough liquidity on testnet for this swap at this price allowance.", ...retry };
    }
    if (a.errorType === "INPUT" && a.errorName === "INPUT_SLIPPAGE_CONSTRAINT_NOT_MET") {
      return { status: "failed", reason: "The price moved past your allowance before the swap went through.", ...retry };
    }
    if (a.errorType === "INPUT" || a.errorType === "BALANCE") return { status: "failed", reason: a.reason };
    return { status: "checking", reason: "No clear answer from the network: " + a.reason };
  }
  const link = { ...(a.txHash ? { txHash: a.txHash } : {}), ...(a.explorerUrl ? { explorerUrl: a.explorerUrl } : {}) };
  if (a.status === "DONE" && a.txHash) {
    return { status: "done", ...link, txHash: a.txHash, ...(a.amountOut ? { amountOut: a.amountOut } : {}) };
  }
  if (a.status === "FAILED" && a.txHash) {
    return { status: "failed", reason: "The swap was reversed on Arc. Your money stayed in the wallet, less the network fee.", ...link, ...retry };
  }
  return { status: "checking", reason: "The swap was handed to the network but is not confirmed yet.", ...link };
}
