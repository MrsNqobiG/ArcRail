/**
 * Proof from the chain for a past day: the last Arc block of that day (UTC), and a wallet's balance at that block,
 * read from whichever RPC operator still keeps that state. Pure: the chain reads are passed in, so it is tested
 * without a network. Never estimates a balance: if no operator has the state, it says so.
 */

/** 23:59:59 UTC on `day`, in Unix seconds. */
export const endOfDaySec = (day: string) => Date.parse(`${day}T23:59:59Z`) / 1000;

/** The last block whose timestamp is at or before `targetSec`; the head if the target is later; null before genesis. */
export async function blockAtOrBefore(targetSec: number, head: { number: bigint; timestamp: bigint }, tsOf: (n: bigint) => Promise<bigint>): Promise<bigint | null> {
  const target = BigInt(Math.floor(targetSec));
  if (head.timestamp <= target) return head.number;
  if ((await tsOf(0n)) > target) return null;
  // invariant: ts(lo) <= target < ts(hi). Arc's blocks come at a near-steady pace, so a guess from the timestamps
  // (interpolation) lands close; every other step halves the range, so an uneven stretch still converges.
  let lo = 0n, hi = head.number, tLo = await tsOf(0n), tHi = head.timestamp, step = 0;
  while (hi - lo > 1n) {
    let mid = (lo + hi) / 2n;
    if (step++ % 2 === 0 && tHi > tLo) {
      const g = lo + ((target - tLo) * (hi - lo)) / (tHi - tLo);
      mid = g <= lo ? lo + 1n : g >= hi ? hi - 1n : g;
    }
    const t = await tsOf(mid);
    if (t <= target) { lo = mid; tLo = t; } else { hi = mid; tHi = t; }
  }
  return lo;
}

export interface BalanceReader { name: string; read: (address: string, block: bigint) => Promise<bigint> }
const PRUNED = /prun|missing trie node|header not found|state.*not available|historical state/i;

/** The balance at `block` from the first operator that has it. */
export async function balanceAt(readers: BalanceReader[], address: string, block: bigint): Promise<{ balance?: bigint; source?: string; error?: string }> {
  let pruned = false;
  for (const r of readers) {
    try { return { balance: await r.read(address, block), source: r.name }; }
    catch (e) { if (PRUNED.test(e instanceof Error ? e.message : String(e))) pruned = true; }
  }
  return { error: pruned ? "The Arc RPC operators no longer keep the state for that day, so its balance cannot be read from the chain." : "The balance could not be read from Arc just now. Try again." };
}
