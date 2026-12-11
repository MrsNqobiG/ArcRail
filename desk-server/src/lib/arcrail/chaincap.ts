/**
 * The hourly cap, counted from the chain. Pure: no network.
 *
 * The journal only knows what this copy of the desk signed. The chain knows everything that left
 * the desk's wallets, whoever sent it (another process, a script, a second journal). The cap is
 * enforced on the larger of the two, so no second journal ever gets its own 5 USDC an hour.
 *
 * Counted: every native USDC movement out of either desk wallet, as logged by Arc's system
 * emitter (plain sends, and USDC moved through Memo or the ERC-20 interface alike). Not counted:
 * gas, which Arc does not log (docs.arc.io/arc/references/usdc-system-events); the journal never
 * counted it either.
 */

export const HOUR_S = 3600;

export interface Outflow {
  from: string;
  to: string;
  value: bigint;
  /** Block timestamp, seconds. */
  ts: number;
}

/** A spend exactly one hour old has rolled off; one second younger still counts. */
export function sumOutflows(
  logs: readonly Outflow[],
  wallets: readonly string[],
  nowS: number,
): bigint {
  const ours = new Set(wallets.map((w) => w.toLowerCase()));
  let total = 0n;
  for (const l of logs) {
    if (!ours.has(l.from.toLowerCase())) continue;
    if (l.ts <= nowS - HOUR_S) continue;
    total += l.value;
  }
  return total;
}
