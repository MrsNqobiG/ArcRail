/** The shared balance (USDC held across chains): totals, and the rules for putting money in and quoting a payment out. Pure. */
import { isAddress } from "viem";
import { HOUR_CAP_WEI, kitAmount, usdc } from "../shared/desk.ts";
import { FEE_RESERVE_WEI } from "./payout.ts";

/** The parts of the kit's balance answer this app reads. */
export interface SharedBalances {
  breakdown: { breakdown: { chain: string; confirmedBalance: string; pendingBalance?: string }[] }[];
}
export interface SharedChain {
  chain: string;
  confirmedWei: bigint;
  /** On its way in; cannot be spent yet. */
  pendingWei: bigint;
}

/** One row per chain, sorted by name. Pending money is never added into confirmed. Throws on anything unreadable. */
export function sumShared(r: SharedBalances): { chains: SharedChain[]; confirmedWei: bigint; pendingWei: bigint } {
  const rows = new Map<string, SharedChain>();
  for (const depositor of r.breakdown) {
    for (const c of depositor.breakdown) {
      const row = rows.get(c.chain) ?? { chain: c.chain, confirmedWei: 0n, pendingWei: 0n };
      row.confirmedWei += usdc(c.confirmedBalance);
      row.pendingWei += usdc(c.pendingBalance ?? "0");
      rows.set(c.chain, row);
    }
  }
  const chains = [...rows.values()].sort((a, b) => a.chain.localeCompare(b.chain));
  return {
    chains,
    confirmedWei: chains.reduce((t, c) => t + c.confirmedWei, 0n),
    pendingWei: chains.reduce((t, c) => t + c.pendingWei, 0n),
  };
}

export type Review<T> = ({ ok: true } & T) | { ok: false; code: string; message: string };
const no = (code: string, message: string) => ({ ok: false as const, code, message });
const BAD_AMOUNT = "Enter an amount between 0.000001 and 1 USDC, with at most 6 decimals.";
const HOUR = "This would pass the 5 USDC per hour limit. Try a smaller amount or wait.";

/** Moving USDC from the Arc wallet into the shared balance. Same limits as a pay-out. */
export function reviewDeposit(p: { amount: string; balanceWei: bigint | null; hourSpentWei: bigint }): Review<{ wei: bigint; kit: string }> {
  let amt: { wei: bigint; kit: string };
  try {
    amt = kitAmount(p.amount);
  } catch {
    return no("BAD_AMOUNT", BAD_AMOUNT);
  }
  if (p.balanceWei === null) return no("BALANCE_UNKNOWN", "Your balance could not be read, so nothing was moved. Try again.");
  if (p.balanceWei < amt.wei + FEE_RESERVE_WEI) {
    return no("NOT_ENOUGH", "Not enough USDC. The amount plus a 0.05 USDC fee reserve must be in the wallet.");
  }
  if (p.hourSpentWei + amt.wei > HOUR_CAP_WEI) return no("HOUR_CAP", HOUR);
  return { ok: true, wei: amt.wei, kit: amt.kit };
}

export interface SpendInput {
  to: string;
  amount: string;
  /** Where the money should arrive. */
  chain: string;
  /** Chains the kit says the shared balance works on. */
  chains: readonly string[];
  /** Confirmed shared balance. null when it could not be read. */
  confirmedWei: bigint | null;
  hourSpentWei: bigint;
  /** On Arc: is the recipient on USDC's blocklist? null or missing when the check could not be made. */
  blocked?: boolean | null;
  /** The kit's fee for this payment, once quoted. It is taken from the shared balance. */
  feeWei?: bigint | null;
}

const ARC = "Arc_Testnet";

/**
 * Checks a payment from the shared balance. On Arc this wallet receives the money itself ("direct");
 * on any other chain Circle delivers it ("forwarder"), because this wallet only exists on Arc.
 */
export function reviewSpendQuote(
  p: SpendInput,
): Review<{ to: `0x${string}`; chain: string; wei: bigint; kit: string; delivery: "direct" | "forwarder" }> {
  if (!p.chains.includes(p.chain) || !/^[A-Za-z0-9_]+$/.test(p.chain)) return no("BAD_CHAIN", "Pick a chain from the list.");
  const to = p.to.trim();
  if (!isAddress(to, { strict: false })) return no("BAD_ADDRESS", "That is not a wallet address.");
  if (/^0x0{40}$/.test(to)) return no("ZERO_ADDRESS", "Payments to the zero address are refused.");
  let amt: { wei: bigint; kit: string };
  try {
    amt = kitAmount(p.amount);
  } catch {
    return no("BAD_AMOUNT", BAD_AMOUNT);
  }
  if (p.confirmedWei === null) return no("SHARED_UNKNOWN", "Your shared balance could not be read. Try again.");
  if (p.confirmedWei < amt.wei + (p.feeWei ?? 0n)) {
    return no("NOT_ENOUGH_SHARED", "Not enough confirmed money in the shared balance for the amount and its fee. Money still arriving does not count yet.");
  }
  if (p.hourSpentWei + amt.wei > HOUR_CAP_WEI) return no("HOUR_CAP", HOUR);
  if (p.chain === ARC) {
    if (p.blocked === null || p.blocked === undefined) return no("BLOCK_UNKNOWN", "The recipient could not be checked against USDC's blocklist. Try again.");
    if (p.blocked) return no("BLOCKED", "USDC blocks this address. The payment would fail.");
  }
  return { ok: true, to: to as `0x${string}`, chain: p.chain, wei: amt.wei, kit: amt.kit, delivery: p.chain === ARC ? "direct" : "forwarder" };
}
