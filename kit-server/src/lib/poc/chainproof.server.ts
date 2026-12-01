/**
 * Wallet balances on Arc at the end of a past day (UTC), read at that day's last block. A finished day never
 * changes, so its answer is cached for the life of the server. Read-only; never signs.
 */
import { healthyRpc, operatorsForReads } from "@/lib/arcrail/rpc";
import { balanceAt, blockAtOrBefore, endOfDaySec } from "./chainproof.ts";

export interface DayBalances { day: string; block: string | null; blockTime: string | null; balances: Record<string, { balance?: bigint; source?: string; error?: string }> }

const cache = new Map<string, DayBalances>();

export async function balancesAtEndOfDay(day: string, addresses: string[]): Promise<DayBalances> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error("Choose a day (YYYY-MM-DD)");
  const key = `${day}|${addresses.join(",")}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const { client } = await healthyRpc();
  const head = await client.getBlock();
  const tsOf = async (n: bigint) => (await client.getBlock({ blockNumber: n })).timestamp;
  const block = await blockAtOrBefore(endOfDaySec(day), { number: head.number, timestamp: head.timestamp }, tsOf);
  const balances: DayBalances["balances"] = {};
  if (block !== null) {
    const readers = operatorsForReads().map((op) => ({ name: op.provider, read: (a: string, n: bigint) => op.client.getBalance({ address: a as `0x${string}`, blockNumber: n }) }));
    for (const a of addresses) balances[a] = await balanceAt(readers, a, block);
  }
  const blockTime = block === null ? null : new Date(Number(await tsOf(block)) * 1000).toISOString();
  const out: DayBalances = { day, block: block === null ? null : block.toString(), blockTime, balances };
  // Cache only a finished day whose every balance was read.
  const finished = endOfDaySec(day) < Number(head.timestamp);
  if (finished && Object.values(balances).every((x) => x.balance !== undefined)) cache.set(key, out);
  return out;
}
