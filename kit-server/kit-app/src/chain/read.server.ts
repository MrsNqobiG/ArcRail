/**
 * Read-only lookups on Arc testnet. A public client only: this module cannot sign.
 * Incoming USDC is read from Arc's system address alone (18 decimals), so a payment is never missed or counted twice.
 */
import { createPublicClient, fallback, http, parseAbi, parseAbiItem } from "viem";
import { memoText } from "../core/outcome.ts";
import type { Incoming } from "../core/state.ts";
import { ARC_EXPLORER, ARC_RPCS, arcTestnet, MEMO_CONTRACT, NATIVE_USDC_EMITTER, USDC_ERC20 } from "../shared/desk.ts";
import { feeIfSentBy, sentFees, type SentFee } from "../core/fees.ts";
import { ownNode } from "../core/arc.ts";
import { firstAnswer } from "../core/anynode.ts";
import { AGENT_IDENTITY, AGENT_JOBS, IDENTITY_ABI, JOBS_ABI } from "../core/calls.ts";
import { parseEventLogs } from "viem";
import { OWN_ABI, type Template } from "../core/templates.ts";

/** The Arc nodes to read from: the owner's own node first, when one is set in the settings, then the public ones. */
export function nodes(): string[] {
  const own = ownNode(process.env.KIT_ARC_NODE);
  return own ? [own, ...ARC_RPCS.filter((u) => u !== own)] : [...ARC_RPCS];
}
const make = () => createPublicClient({ chain: arcTestnet, transport: fallback(nodes().map((url) => http(url, { timeout: 8000 }))) });
let made: ReturnType<typeof make> | undefined;
/** Built on first use, so a node set in the settings file is seen even though that file is read after this one loads. */
const client = new Proxy({} as ReturnType<typeof make>, { get: (_t, k) => Reflect.get((made ??= make()), k) });
/** One client per node, for reads some nodes refuse (wide log searches): each node is asked in turn (core/anynode.ts). */
const makeOne = (url: string) => createPublicClient({ chain: arcTestnet, transport: http(url, { timeout: 8000 }) });
let perNode: ReturnType<typeof makeOne>[] | undefined;
const eachNode = () => (perNode ??= nodes().map(makeOne));
type LogsArgs = Parameters<ReturnType<typeof make>["getLogs"]>[0];
const logsAnyNode = (args: LogsArgs): Promise<any[]> => firstAnswer(eachNode().map((c) => () => c.getLogs(args as never) as Promise<any[]>));

const TRANSFER = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");
const MEMO = parseAbiItem(
  "event Memo(address indexed sender, address indexed target, bytes32 callDataHash, bytes32 indexed memoId, bytes memo, uint256 memoIndex)",
);
const BLOCKLIST = parseAbi(["function isBlacklisted(address account) view returns (bool)"]);

/** The public RPC refuses wide ranges. */
const CHUNK = 2000n;

export async function balanceOf(address: `0x${string}`): Promise<bigint | null> {
  try {
    return await client.getBalance({ address });
  } catch {
    return null;
  }
}

const ERC20 = parseAbi(["function balanceOf(address account) view returns (uint256)"]);

/** A 6-decimal token balance (EURC), scaled to 18 decimals so it reads like every other amount. null when unreadable. */
export async function tokenBalance(token: `0x${string}`, address: `0x${string}`): Promise<bigint | null> {
  try {
    const micro = await client.readContract({ address: token, abi: ERC20, functionName: "balanceOf", args: [address] });
    return micro * 10n ** 12n;
  } catch {
    return null;
  }
}

/** A token balance in its own smallest units, whatever its decimals (cirBTC has 8). null when unreadable. */
export async function tokenUnits(token: `0x${string}`, address: `0x${string}`): Promise<bigint | null> {
  try {
    return await client.readContract({ address: token, abi: ERC20, functionName: "balanceOf", args: [address] });
  } catch {
    return null;
  }
}

const ALLOWANCE = parseAbi(["function allowance(address owner, address spender) view returns (uint256)"]);
/** How much a token lets a spender take from an owner, in the token's own units. null when unreadable. */
const FEED_ABI = [{ type: "function", name: "latestRoundData", stateMutability: "view", inputs: [], outputs: [{ type: "uint80" }, { type: "int256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint80" }] }] as const;

/** A price feed's latest round (answer and when it was updated). Read only; null when it cannot be read. */
export async function feedRound(feed: `0x${string}`): Promise<{ answer: bigint; updatedAt: bigint } | null> {
  try {
    const r = await client.readContract({ address: feed, abi: FEED_ABI, functionName: "latestRoundData" });
    return { answer: r[1], updatedAt: r[3] };
  } catch {
    return null;
  }
}

export async function allowanceOf(token: `0x${string}`, owner: `0x${string}`, spender: `0x${string}`): Promise<bigint | null> {
  try {
    return await client.readContract({ address: token, abi: ALLOWANCE, functionName: "allowance", args: [owner, spender] });
  } catch {
    return null;
  }
}

/** true or false from USDC itself; null when the check could not be made. */
export async function isBlocked(address: `0x${string}`): Promise<boolean | null> {
  try {
    return await client.readContract({ address: USDC_ERC20, abi: BLOCKLIST, functionName: "isBlacklisted", args: [address] });
  } catch {
    return null;
  }
}

/** What a transaction actually paid the network, in wei. null when it could not be read. */
export async function txFee(hash: `0x${string}`, wallet: string): Promise<bigint | null> {
  try {
    const r = await client.getTransactionReceipt({ hash });
    return feeIfSentBy(r, wallet);
  } catch {
    return null;
  }
}

/**
 * Every network fee the wallet paid after a block, from Arc's public explorer (read only, no key). This catches the
 * approval steps the kit does not report. null when the explorer did not answer, so the caller can fall back.
 */
export async function walletFees(wallet: string, afterBlock: number): Promise<{ fees: SentFee[]; complete: boolean } | null> {
  const base = ARC_EXPLORER.replace(/\/$/, "") + "/api/v2/addresses/" + wallet + "/transactions?filter=from";
  const out: SentFee[] = [];
  let next = "";
  let complete = false;
  try {
    for (let page = 0; page < 4; page++) {
      const res = await fetch(base + next, { signal: AbortSignal.timeout(8000), redirect: "follow" });
      if (!res.ok) return null;
      const json = (await res.json()) as { items?: { block_number?: number }[]; next_page_params?: Record<string, string | number> | null };
      out.push(...sentFees(json, wallet, afterBlock));
      const oldest = json.items?.at(-1)?.block_number;
      if (!json.next_page_params || typeof oldest !== "number" || oldest <= afterBlock) {
        complete = true;
        break;
      }
      next = "&" + new URLSearchParams(Object.entries(json.next_page_params).map(([k, v]) => [k, String(v)])).toString();
    }
    return { fees: out, complete };
  } catch {
    return null;
  }
}

/** Tries a call on Arc without sending it. null when it would go through, or a short reason when it would not. */
export async function wouldFail(from: `0x${string}`, to: `0x${string}`, data: `0x${string}`): Promise<string | null> {
  try {
    await client.call({ account: from, to, data });
    return null;
  } catch (e) {
    return (e instanceof Error ? e.message : "The network refused the trial run.").split("\n")[0]!.slice(0, 160);
  }
}

/** The number Arc gave a newly registered agent, read from the registration's own receipt. null when not found. */
export async function agentIdFrom(hash: `0x${string}`): Promise<bigint | null> {
  try {
    const r = await client.getTransactionReceipt({ hash });
    const logs = parseEventLogs({ abi: IDENTITY_ABI, eventName: "Transfer", logs: r.logs.filter((l) => l.address.toLowerCase() === AGENT_IDENTITY.toLowerCase()) });
    return logs.at(-1)?.args.tokenId ?? null;
  } catch {
    return null;
  }
}

/** The number Arc gave a newly created job, read from its own receipt. null when not found. */
export async function jobIdFrom(hash: `0x${string}`): Promise<bigint | null> {
  try {
    const r = await client.getTransactionReceipt({ hash });
    const logs = parseEventLogs({ abi: JOBS_ABI, eventName: "JobCreated", logs: r.logs.filter((l) => l.address.toLowerCase() === AGENT_JOBS.toLowerCase()) });
    return logs.at(-1)?.args.jobId ?? null;
  } catch {
    return null;
  }
}

/** A job as Arc's jobs contract holds it. null when it could not be read. */
export async function jobInfo(jobId: bigint) {
  try {
    return await client.readContract({ address: AGENT_JOBS, abi: JOBS_ABI, functionName: "getJob", args: [jobId] });
  } catch {
    return null;
  }
}

/** What one of the app's own contracts holds and says right now, as plain text values. null when unreadable. */
export async function ownFacts(kind: Template, address: `0x${string}`, me: `0x${string}`): Promise<Record<string, string> | null> {
  const get = (functionName: string, args: unknown[] = []) => client.readContract({ address, abi: OWN_ABI, functionName, args } as never) as Promise<unknown>;
  const s = (v: unknown) => String(v);
  try {
    if (kind === "Escrow") {
      const [held, seller, deadline] = await Promise.all([get("held"), get("seller"), get("deadline")]);
      return { heldUnits: s(held), seller: s(seller), deadline: s(deadline) };
    }
    if (kind === "SplitPayout") {
      const [held, count] = await Promise.all([get("held"), get("count")]);
      const n = Number(count);
      const people = await Promise.all(Array.from({ length: n }, async (_x, i) => s(await get("payees", [BigInt(i)])) + ":" + s(await get("shares", [BigInt(i)]))));
      return { heldUnits: s(held), people: people.join(",") };
    }
    if (kind === "Subscription") {
      const [subscriber, amount, period, nextDue, cancelled] = await Promise.all([get("subscriber"), get("amount"), get("period"), get("nextDue"), get("cancelled")]);
      const allowed = await client.readContract({ address: USDC_ERC20, abi: parseAbi(["function allowance(address owner, address spender) view returns (uint256)"]), functionName: "allowance", args: [subscriber as `0x${string}`, address] });
      return { subscriber: s(subscriber), amountUnits: s(amount), period: s(period), nextDue: s(nextDue), cancelled: s(cancelled), allowedUnits: s(allowed) };
    }
    const [question, closesAt, totalYes, totalNo, resolved, outcome, owed] = await Promise.all([get("question"), get("closesAt"), get("totalYes"), get("totalNo"), get("resolved"), get("outcome"), get("owed", [me])]);
    return { question: s(question), closesAt: s(closesAt), yesUnits: s(totalYes), noUnits: s(totalNo), resolved: s(resolved), outcome: s(outcome), owedUnits: s(owed) };
  } catch {
    return null;
  }
}

/** The time on Arc's latest block, in seconds. */
export const chainTime = async (): Promise<bigint> => (await client.getBlock()).timestamp;

/** Whether there is a contract at an address on Arc. null when it could not be read. */
export async function hasCode(address: `0x${string}`): Promise<boolean | null> {
  try {
    const code = await client.getCode({ address });
    return !!code && code.length > 2;
  } catch {
    return null;
  }
}

const AGENTS = IDENTITY_ABI;
/** Who owns a registered AI agent and where its description lives, read from Arc's identity register. null: no such agent. */
export async function agentInfo(id: bigint): Promise<{ owner: string; about: string } | null> {
  try {
    const [owner, about] = await Promise.all([
      client.readContract({ address: AGENT_IDENTITY, abi: AGENTS, functionName: "ownerOf", args: [id] }),
      client.readContract({ address: AGENT_IDENTITY, abi: AGENTS, functionName: "tokenURI", args: [id] }).catch(() => ""),
    ]);
    return { owner, about: String(about).slice(0, 300) };
  } catch {
    return null;
  }
}

/** Which Arc node answers, how fresh its latest block is, and the current price per unit of work. For the Network screen. */
export async function networkHealth(): Promise<{ url: string; ok: boolean; block: number | null; ageSec: number | null; gasGwei: number | null; ms: number }[]> {
  return Promise.all(
    nodes().map(async (url) => {
      const one = createPublicClient({ chain: arcTestnet, transport: http(url, { timeout: 6000 }) });
      const started = Date.now();
      try {
        const [block, gas] = await Promise.all([one.getBlock(), one.getGasPrice()]);
        return { url, ok: true, block: Number(block.number), ageSec: Math.max(0, Math.round(Date.now() / 1000 - Number(block.timestamp))), gasGwei: Number(gas) / 1e9, ms: Date.now() - started };
      } catch {
        return { url, ok: false, block: null, ageSec: null, gasGwei: null, ms: Date.now() - started };
      }
    }),
  );
}

export async function latestBlock(): Promise<number> {
  return Number(await client.getBlockNumber());
}

/**
 * What left `wallets` on Arc in roughly the last hour: native USDC (from Arc's system address, 18 decimals) and
 * EURC token units (6 decimals). The start is the last block at or before one hour ago, so a little more than an
 * hour may be counted, never less. Throws when any part cannot be read; the caller then refuses to send.
 */
export async function hourOutflows(
  wallets: readonly `0x${string}`[],
  eurc: `0x${string}`,
  nowS = Math.floor(Date.now() / 1000),
): Promise<{ usdcWei: bigint; eurcUnits: bigint }> {
  if (wallets.length === 0) return { usdcWei: 0n, eurcUnits: 0n };
  const latest = await client.getBlockNumber();
  const since = BigInt(nowS - 3600);
  // Find the newest block at or before one hour ago (binary search on block time).
  // Search a recent window first; widen to the whole chain only if that window does not reach back an hour.
  let lo = latest > 200_000n ? latest - 200_000n : 0n;
  if (lo > 0n && (await client.getBlock({ blockNumber: lo })).timestamp > since) lo = 0n;
  let hi = latest;
  while (lo < hi) {
    const mid = (lo + hi + 1n) / 2n;
    const b = await client.getBlock({ blockNumber: mid });
    if (b.timestamp <= since) lo = mid;
    else hi = mid - 1n;
  }
  const from = [...wallets];
  let usdcWei = 0n;
  let eurcUnits = 0n;
  for (let start = lo; start <= latest; start += CHUNK) {
    const end = start + CHUNK - 1n > latest ? latest : start + CHUNK - 1n;
    const [usdc, euro] = await Promise.all([
      logsAnyNode({ address: NATIVE_USDC_EMITTER, event: TRANSFER, args: { from }, fromBlock: start, toBlock: end }),
      logsAnyNode({ address: eurc, event: TRANSFER, args: { from }, fromBlock: start, toBlock: end }),
    ]);
    for (const l of usdc) usdcWei += l.args.value ?? 0n;
    for (const l of euro) eurcUnits += l.args.value ?? 0n;
  }
  return { usdcWei, eurcUnits };
}

/** Transfers into `wallet` from block `fromBlock`, with the Memo reference of the same transaction. */
export async function incoming(
  wallet: `0x${string}`,
  fromBlock: number,
  maxChunks = 10,
): Promise<{ found: Incoming[]; next: number }> {
  const latest = await client.getBlockNumber();
  const found: Incoming[] = [];
  let start = BigInt(fromBlock);
  for (let i = 0; i < maxChunks && start <= latest; i++) {
    const end = start + CHUNK - 1n > latest ? latest : start + CHUNK - 1n;
    const [transfers, memos] = await Promise.all([
      logsAnyNode({ address: NATIVE_USDC_EMITTER, event: TRANSFER, args: { to: wallet }, fromBlock: start, toBlock: end }),
      logsAnyNode({ address: MEMO_CONTRACT, event: MEMO, args: { target: USDC_ERC20 }, fromBlock: start, toBlock: end }),
    ]);
    const refs = new Map(memos.map((m) => [m.transactionHash, memoText(m.args.memoId!)]));
    for (const t of transfers) {
      if (!t.args.from || t.args.value === undefined) continue;
      found.push({
        txHash: t.transactionHash,
        logIndex: t.logIndex,
        from: t.args.from,
        valueWei: t.args.value.toString(),
        memoId: refs.get(t.transactionHash) ?? null,
        block: Number(t.blockNumber),
      });
    }
    start = end + 1n;
  }
  return { found, next: Number(start) };
}
