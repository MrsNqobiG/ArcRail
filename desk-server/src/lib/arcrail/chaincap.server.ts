/**
 * Reads this hour's outflows from the desk's wallets on Arc testnet, from the native USDC system
 * emitter's Transfer logs (the source chain sync uses: docs.arc.io/integrate/exchanges/deposits).
 *
 * Every block of the hour must be read. Operators differ: on Arc testnet dRPC refuses log ranges
 * over 100 blocks while the others take 2,000 or more, so a refused range is halved (down to 100)
 * and an operator that still cannot read the whole hour is replaced by the next. Only if no
 * operator can read it in time does this throw, and the caller then refuses to send. Operators are
 * hedged (the next starts when the one before is slow or fails) and the first complete hour wins.
 */
import { parseAbiItem, type Hex } from "viem";
import { HOUR_S, sumOutflows, type Outflow } from "./chaincap.ts";
import { noteOperatorFailure, operatorsForReads } from "./rpc.ts";

/** Arc's system emitter: one Transfer log, 18 decimals, for every native USDC movement. */
const NATIVE_USDC_EMITTER = "0xffffFFFfFFffffffffffffffFfFFFfffFFFfFFfE" as const;
const TRANSFER = parseAbiItem(
  "event Transfer(address indexed from, address indexed to, uint256 value)",
);
/** The smallest range tried before giving up on an operator (dRPC's limit on Arc). */
const MIN_CHUNK = 100n;

/** The operator calls this needs. The live one is viem's public client. */
export interface SpendClient {
  getBlockNumber(): Promise<bigint>;
  getBlock(a: { blockNumber: bigint }): Promise<{ number: bigint | null; timestamp: bigint }>;
  getLogs(a: {
    address: Hex;
    event: typeof TRANSFER;
    args: { from: Hex[] };
    fromBlock: bigint;
    toBlock: bigint;
  }): Promise<
    {
      blockNumber: bigint | null;
      blockTimestamp?: bigint | null;
      args: { from?: string; to?: string; value?: bigint };
    }[]
  >;
}

export interface ReadOptions {
  /** One operator (tests). */
  client?: SpendClient;
  /** Operators to try in order; the first that reads the whole hour wins. Default: all four. */
  clients?: SpendClient[];
  nowS?: number;
  /** Blocks per eth_getLogs to start with; halved on refusal down to 100. */
  chunk?: number;
  timeoutMs?: number;
  /** Start the next operator only if the ones before have not finished within this long (or failed). */
  hedgeMs?: number;
}

/** Set once a read is settled, so the other operators stop spending requests. */
interface Stop {
  done: boolean;
}
const STOPPED = "stopped: another operator already read the hour";

/** The whole hour from one operator, or throw. */
async function readFrom(
  client: SpendClient,
  wallets: readonly string[],
  nowS: number,
  chunk: bigint,
  stop: Stop = { done: false },
): Promise<bigint> {
  const alive = () => {
    if (stop.done) throw new Error(STOPPED);
  };
  const cut = nowS - HOUR_S;
  alive();
  const head = await client.getBlockNumber();
  // A block at or before the start of the hour: estimate from the recent block rate, then step
  // further back until its timestamp is no later than the cut.
  const headTs = Number((await client.getBlock({ blockNumber: head })).timestamp);
  const probe = head > 2000n ? head - 2000n : 0n;
  const probeTs = Number((await client.getBlock({ blockNumber: probe })).timestamp);
  const perSecond =
    head > probe && headTs > probeTs ? Number(head - probe) / (headTs - probeTs) : 2;
  let back = BigInt(Math.ceil(Math.max(0, headTs - cut) * perSecond * 1.25)) + 10n;
  let start = head > back ? head - back : 0n;
  for (let i = 0; ; i++) {
    alive();
    const ts = Number((await client.getBlock({ blockNumber: start })).timestamp);
    if (ts <= cut || start === 0n) break;
    if (i >= 6) throw new Error("Could not find the start of the hour on chain.");
    back *= 2n;
    start = head > back ? head - back : 0n;
  }
  const from = wallets.map((w) => w as Hex);
  const flows: Outflow[] = [];
  const times = new Map<bigint, number>();
  let size = chunk;
  for (let lo = start; lo <= head;) {
    const hi = lo + size - 1n < head ? lo + size - 1n : head;
    let logs: Awaited<ReturnType<SpendClient["getLogs"]>>;
    alive();
    try {
      logs = await client.getLogs({
        address: NATIVE_USDC_EMITTER,
        event: TRANSFER,
        args: { from },
        fromBlock: lo,
        toBlock: hi,
      });
    } catch (e) {
      if (size <= MIN_CHUNK) throw e;
      size = size / 2n < MIN_CHUNK ? MIN_CHUNK : size / 2n;
      continue; // the same range again, smaller
    }
    for (const l of logs) {
      if (l.blockNumber === null || !l.args.from || l.args.value === undefined) continue;
      let ts = l.blockTimestamp != null ? Number(l.blockTimestamp) : times.get(l.blockNumber);
      if (ts === undefined) {
        alive();
        ts = Number((await client.getBlock({ blockNumber: l.blockNumber })).timestamp);
        times.set(l.blockNumber, ts);
      }
      flows.push({ from: l.args.from, to: l.args.to ?? "", value: l.args.value, ts });
    }
    lo = hi + 1n;
  }
  return sumOutflows(flows, wallets, nowS);
}

/** This hour's outflows from these wallets, read from the chain. Throws on failure or timeout. */
export async function readChainSpend(
  wallets: readonly string[],
  o: ReadOptions = {},
): Promise<bigint> {
  const clients =
    o.clients ??
    (o.client
      ? [o.client]
      : operatorsForReads().map(({ url, client }) => {
          const c = client as unknown as SpendClient & { url?: string };
          c.url = url;
          return c;
        }));
  const nowS = o.nowS ?? Math.floor(Date.now() / 1000);
  const chunk = BigInt(o.chunk ?? 2_000);
  const hedge = o.hedgeMs ?? 2_500;
  const stop: Stop = { done: false };
  const hedges: ReturnType<typeof setTimeout>[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      // Hedged: the first operator starts at once; the next starts if it has not finished within
      // hedgeMs, or straight away when one fails. The first complete hour wins and the rest stop, so
      // a slow operator cannot eat the budget and a healthy one costs the others nothing.
      new Promise<bigint>((resolve, reject) => {
        if (!clients.length) return reject(new Error("No operator to read from."));
        let started = 0;
        let failed = 0;
        let last: unknown;
        const startNext = () => {
          if (stop.done || started >= clients.length) return;
          const client = clients[started++]!;
          if (started < clients.length) hedges.push(setTimeout(startNext, hedge));
          readFrom(client, wallets, nowS, chunk, stop).then(
            (v) => {
              if (!stop.done) {
                stop.done = true;
                resolve(v);
              }
            },
            (e) => {
              const url = (client as { url?: string }).url;
              if (url) noteOperatorFailure(url, e);
              last = e;
              if (++failed === clients.length) reject(last);
              else startNext();
            },
          );
        };
        startNext();
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("The chain read timed out.")),
          o.timeoutMs ?? 15_000,
        );
      }),
    ]);
  } finally {
    stop.done = true; // winners, failures and timeouts all stop the other operators
    clearTimeout(timer);
    for (const h of hedges) clearTimeout(h);
  }
}

/* ── what the engine calls: a short cache, cleared after every send ── */

type Reader = (wallets: readonly string[]) => Promise<bigint>;
let reader: Reader = (w) => readChainSpend(w);
let cache: { key: string; at: number; value: bigint } | null = null;
const CACHE_MS = 3_000;

/** This hour's on-chain outflows for the desk's wallets, cached for at most 3 seconds. */
export async function chainSpentThisHour(
  wallets: readonly string[],
  maxAgeMs = CACHE_MS,
): Promise<bigint> {
  const key = wallets
    .map((w) => w.toLowerCase())
    .sort()
    .join(",");
  if (cache && cache.key === key && Date.now() - cache.at < Math.min(maxAgeMs, 15_000))
    return cache.value;
  const value = await reader(wallets);
  cache = { key, at: Date.now(), value };
  return value;
}

/** Called after every send, so the next decision reads the chain again. */
export function forgetChainSpend(): void {
  cache = null;
}

/** For tests only: stand in for the chain. */
export function setChainSpendReader(r: Reader): void {
  reader = r;
  cache = null;
}
