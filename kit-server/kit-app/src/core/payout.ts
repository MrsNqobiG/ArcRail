/** The rules a pay-out must pass before the engine is asked to send. Pure: no network, no key. */
import { isAddress } from "viem";
import { HOUR_CAP_WEI, kitAmount } from "../shared/desk.ts";

/**
 * Held back for the network fee. The desk's 0.002 was too small here: the first real kit send cost
 * about 0.009 USDC (estimate 0.0106). 0.05 is roughly five times that, so a pay-out cannot pass this
 * check and then fail for lack of fee money. Stricter than the desk, never looser.
 */
export const FEE_RESERVE_WEI = 50_000_000_000_000_000n;

export interface PayoutInput {
  to: string;
  /** What the person typed, e.g. "0.5". */
  amount: string;
  /** Our own wallet. Paying yourself is refused. */
  self: string;
  /** null when the balance could not be read. */
  balanceWei: bigint | null;
  hourSpentWei: bigint;
  /** null when the blocklist could not be checked. */
  blocked: boolean | null;
}

export type PayoutReview =
  | { ok: true; to: `0x${string}`; wei: bigint; kit: string }
  | { ok: false; code: string; message: string };

const no = (code: string, message: string): PayoutReview => ({ ok: false, code, message });
const ZERO = "0x0000000000000000000000000000000000000000";

export function reviewPayout(p: PayoutInput): PayoutReview {
  const to = p.to.trim();
  if (!isAddress(to, { strict: false })) return no("BAD_ADDRESS", "That is not a wallet address.");
  if (to.toLowerCase() === ZERO) return no("ZERO_ADDRESS", "Arc refuses payments to the zero address.");
  if (to.toLowerCase() === p.self.toLowerCase()) return no("SELF", "That is your own wallet.");
  let amt: { wei: bigint; kit: string };
  try {
    amt = kitAmount(p.amount);
  } catch {
    return no("BAD_AMOUNT", "Enter an amount between 0.000001 and 1 USDC, with at most 6 decimals.");
  }
  if (p.balanceWei === null) {
    return no("BALANCE_UNKNOWN", "Your balance could not be read, so nothing was sent. Try again.");
  }
  if (p.balanceWei < amt.wei + FEE_RESERVE_WEI) {
    return no("NOT_ENOUGH", "Not enough USDC. The amount plus a 0.05 USDC fee reserve must be in the wallet.");
  }
  if (p.hourSpentWei + amt.wei > HOUR_CAP_WEI) {
    return no("HOUR_CAP", "This would pass the 5 USDC per hour limit. Try a smaller amount or wait.");
  }
  if (p.blocked === null) {
    return no("BLOCK_UNKNOWN", "The recipient could not be checked against USDC's blocklist. Try again.");
  }
  if (p.blocked) return no("BLOCKED", "USDC blocks this address. The payment would fail.");
  return { ok: true, to: to as `0x${string}`, wei: amt.wei, kit: amt.kit };
}
