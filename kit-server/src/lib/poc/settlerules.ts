/**
 * Smart settlement (user: "rules approved"). Pure: gas arithmetic only, in bigint wei.
 * 1. A payment pays out on its own only when its expected gas is at most a third of ArcRail's fee on it.
 * 2. Otherwise it is batched (books.ts: every 15 minutes, once the batch's fees pay for its gas, or sealed at the cap).
 * 4. The merchant may pay a flat fee that covers the gas to have one batched payout sent now.
 * 5. Payouts keep back gas at the live fee, never less than the fixed reserve.
 */
import { GAS_RESERVE_WEI } from "../arcrail/policy.ts";
import { MICRO, w, type Wei } from "./money.ts";

/** A plain native-USDC transfer. */
export const TRANSFER_GAS = 21_000n;

/** The live fee per gas: Circle's low max fee when the Circle signer is active, else the local max fee. */
export interface GasQuote { perGas: Wei; source: "circle" | "local"; at: string }

export const expectedGas = (q: GasQuote) => TRANSFER_GAS * w(q.perGas);

/** Rule 1: gas ≤ fee / 3. */
export const paysForItself = (fee: bigint, gas: bigint) => 3n * gas <= fee;

/** The smallest gross (whole micro-USDC) whose fee pays for its own payout: shown as "instant above X USDC". */
export function instantLine(feeBp: number, gas: bigint): bigint {
  if (feeBp <= 0) return 0n;
  const raw = (3n * gas * 10_000n + BigInt(feeBp) - 1n) / BigInt(feeBp);
  return ((raw + MICRO - 1n) / MICRO) * MICRO;
}

/** Rule 4: the flat instant-payout fee: the gas at today's fee, rounded up to whole micro-USDC. */
export const instantPrice = (gas: bigint) => ((gas + MICRO - 1n) / MICRO) * MICRO;

/** Rule 5: what a payout keeps back for gas. */
export function gasReserve(q: GasQuote | undefined): bigint {
  const need = q ? expectedGas(q) : 0n;
  return need > GAS_RESERVE_WEI ? need : GAS_RESERVE_WEI;
}
