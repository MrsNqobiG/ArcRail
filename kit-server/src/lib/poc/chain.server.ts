/**
 * Reads the collection wallet's USDC movements from Arc testnet into the books.
 * Primary path (Arc's documented way, docs.arc.io/integrate/exchanges/deposits): eth_getLogs on the native USDC
 * system emitter, which logs a Transfer for every native USDC movement — plain sends and payments routed through the
 * ERC-20 interface, Memo or Multicall3From alike — with the payer as the event's `from`. 18 decimals.
 * Fallback: the explorer's address history (top-level transactions only, so it misses routed payments).
 * Arc has deterministic finality: a block, once produced, is final. No confirmation wait.
 */
import { createPublicClient, formatGwei, http, parseAbiItem } from "viem";
import { ARC_EXPLORER_API, ARC_RPCS, arcTestnet } from "../arcrail/arc-chain.ts";
import { firstAnswer } from "../arcrail/anynode.ts";
import { healthyRpc } from "../arcrail/rpc.ts";
import { plainError } from "../arcrail/plainerror.ts";
import { observe, post, type Books, type Observed } from "./books.ts";

/** EIP-7708 system emitter (docs.arc.io/arc/references/usdc-system-events). Not the ERC-20 contract 0x3600…: that one misses plain sends. */
export const NATIVE_USDC_EMITTER = "0xffffFFFfFFffffffffffffffFfFFFfffFFFfFFfE";
export const TRANSFER_EVENT = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");
/** Predeployed Memo contract, same address on testnet and mainnet (docs.arc.io/arc/references/contract-addresses). */
export const MEMO_CONTRACT = "0x5294E9927c3306DcBaDb03fe70b92e01cCede505";
/** Emitted after the inner call (docs.arc.io/arc/concepts/transaction-memos); topic0 checked against live testnet logs. */
export const MEMO_EVENT = parseAbiItem("event Memo(address indexed sender, address indexed target, bytes32 callDataHash, bytes32 indexed memoId, bytes memo, uint256 memoIndex)");

/** bytes32 memoId → its UTF-8 text when it is right-padded printable text (the convention seen on testnet), else the hex. */
export function decodeMemoId(hex: string): string {
  const body = hex.slice(2).replace(/(00)+$/, "");
  if (!body || body.length % 2) return hex.toLowerCase();
  const text = Buffer.from(body, "hex").toString("utf8");
  return /^[\x20-\x7e]+$/.test(text) ? text : hex.toLowerCase();
}

/** One item of GET /api/v2/addresses/:a/transactions (Blockscout), as checked against the live explorer. */
export interface ExplorerTx {
  hash: string;
  block_number: number | null; // null while pending
  timestamp: string | null; // "2026-11-27T13:38:49.000000Z"
  status: "ok" | "error" | null; // null while pending
  result?: string; // "success" | "Reverted" | "pending" | ...
  value: string; // wei, decimal string
  from: { hash: string } | null;
  to: { hash: string } | null; // null on contract creation
  fee?: { type: string; value: string } | null; // gasUsed * effectiveGasPrice, wei
}
interface ExplorerPage { items: ExplorerTx[]; next_page_params: Record<string, string | number | null> | null }

/** A decoded Transfer or Memo log (viem's shape, the fields we read). */
export interface TransferLog {
  args: { from?: string; to?: string; value?: bigint; memoId?: string; sender?: string };
  transactionHash: string | null; logIndex: number | null; blockNumber: bigint | null; blockTimestamp?: bigint | null;
}
/** The slice of viem's PublicClient the sync uses, so tests can stub it. */
export interface ChainClient {
  getBlockNumber(): Promise<bigint>;
  getBalance(a: { address: `0x${string}`; blockNumber?: bigint }): Promise<bigint>;
  getLogs(a: { address: `0x${string}`; event: typeof TRANSFER_EVENT | typeof MEMO_EVENT; args?: { from?: `0x${string}`; to?: `0x${string}` }; fromBlock: bigint; toBlock: bigint }): Promise<TransferLog[]>;
  getBlock(a: { blockNumber: bigint }): Promise<{ timestamp: bigint }>;
  getTransactionReceipt(a: { hash: `0x${string}` }): Promise<{ status: "success" | "reverted"; gasUsed: bigint; effectiveGasPrice: bigint }>;
}

export interface SyncDeps {
  fetch: typeof fetch;
  client: () => Promise<ChainClient>;
  logChunk: number; // blocks per eth_getLogs (the public operators refuse 10k+)
  minChunk: number; // a failing range is halved down to this before the run stops
  maxChunks: number; // chunks per run, so a far-behind cursor catches up over several runs
  tipLag: number; // stay this many blocks behind head: operators' heads differ by a few blocks
  scanMs: number; // time budget per run (the sync runs under the books lock)
  explorerTimeoutMs: number; // per page
  maxPages: number; // 50 items each
}
/** One client per Arc node, for log searches: a node that refuses wide ranges (dRPC's free plan) is skipped, not crawled. */
let perNode: ChainClient[] | undefined;
const eachNode = () => (perNode ??= ARC_RPCS.map((url) => createPublicClient({ chain: arcTestnet, transport: http(url, { timeout: 8000 }) }) as unknown as ChainClient));
/** The healthy client for everything, but its log searches ask each node in turn (arcrail/anynode.ts). */
function withLogsFromAnyNode(base: ChainClient): ChainClient {
  return new Proxy(base, {
    get: (t, k) => (k === "getLogs" ? (args: Parameters<ChainClient["getLogs"]>[0]) => firstAnswer(eachNode().map((c) => () => c.getLogs(args))) : Reflect.get(t, k)),
  });
}
const LIVE: SyncDeps = {
  fetch: (...a) => fetch(...a),
  client: async () => withLogsFromAnyNode((await healthyRpc()).client as unknown as ChainClient),
  logChunk: 2_000, minChunk: 50, maxChunks: 20, tipLag: 5, scanMs: 10_000, explorerTimeoutMs: 8_000, maxPages: 20,
};

export type Transfer = Omit<Observed, "outcome" | "rule" | "intentId">;
export interface SyncResult { path: "opening" | "logs" | "explorer"; added: number; cursor: number; complete: boolean; opening?: string; logsError?: string }

export const OPENING_REF = "chain-opening";
const OPENING_MEMO = "Opening balance (on-chain at first sync)";

const lc = (a: string | null | undefined) => (a ?? "").toLowerCase();
const iso = (s: string | null) => { const t = s ? Date.parse(s) : NaN; return Number.isNaN(t) ? new Date().toISOString() : new Date(t).toISOString(); };
const baseHash = (id: string) => id.split("#")[0];
/** HTTP 429 or JSON-RPC -32005 (viem's LimitExceededRpcError), anywhere in the cause chain. */
function rateLimited(e: unknown): boolean {
  for (let x = e as { status?: number; code?: number; cause?: unknown } | undefined, i = 0; x && i < 5; x = x.cause as typeof x, i++) {
    if (x.status === 429 || x.code === -32005) return true;
  }
  return false;
}

/* ---------- primary: system-emitter logs ---------- */

/**
 * Transfer logs to or from `wallet` in cursor+1..head, in chain order. Ids: the first of the wallet's logs in a tx keeps
 * the bare tx hash (so it meets transfers the app recorded itself); any further one is `hash#logIndex`.
 * Throws if the first chunk fails; after that, stops at the last fully read chunk.
 */
export async function logTransfers(client: ChainClient, wallet: string, cursor: number, d: SyncDeps): Promise<{ found: Transfer[]; to: number; complete: boolean }> {
  const tip = Number(await client.getBlockNumber()) - d.tipLag;
  const last = Math.min(tip, cursor + d.logChunk * d.maxChunks);
  const deadline = Date.now() + d.scanMs;
  const w = wallet as `0x${string}`;
  const found: Transfer[] = [];
  const times = new Map<number, string>();
  const read = async (lo: number, hi: number) => {
    const q = (args: { from?: `0x${string}`; to?: `0x${string}` }) => client.getLogs({ address: NATIVE_USDC_EMITTER, event: TRANSFER_EVENT, args, fromBlock: BigInt(lo), toBlock: BigInt(hi) });
    const [outs, ins] = await Promise.all([q({ from: w }), q({ to: w })]);
    const logs = [...outs, ...ins].filter((l) => l.transactionHash && l.blockNumber != null && l.logIndex != null);
    logs.sort((a, b) => Number(a.blockNumber! - b.blockNumber!) || a.logIndex! - b.logIndex!);
    for (const l of logs) {
      const n = Number(l.blockNumber);
      if (!times.has(n)) times.set(n, new Date(Number(l.blockTimestamp ?? (await client.getBlock({ blockNumber: l.blockNumber! })).timestamp) * 1000).toISOString());
    }
    await attachMemos(logs.filter((l) => lc(l.args.to) === wallet));
    return logs;
  };
  // Memo.memo(...) logs BeforeMemo, the inner Transfer, then Memo: a transfer's memo is the nearest Memo after it in its tx.
  const memos = new Map<TransferLog, string>();
  const attachMemos = async (ins: TransferLog[]) => {
    const blocks = [...new Set(ins.map((l) => l.blockNumber!))];
    const got = (await Promise.all(blocks.map((n) => client.getLogs({ address: MEMO_CONTRACT, event: MEMO_EVENT, fromBlock: n, toBlock: n })))).flat();
    for (const l of ins) {
      const m = got
        .filter((x) => lc(x.transactionHash) === lc(l.transactionHash) && x.logIndex != null && x.logIndex > l.logIndex! && x.args.memoId)
        .sort((a, c) => a.logIndex! - c.logIndex!)[0];
      if (m) memos.set(l, decodeMemoId(m.args.memoId!));
    }
  };
  let to = cursor, size = d.logChunk;
  while (to < last && Date.now() < deadline) {
    const hi = Math.min(last, to + size);
    let logs: TransferLog[];
    try {
      logs = await read(to + 1, hi);
    } catch (e) {
      // Range limits and operators a few blocks behind: retry the same start with half the range.
      // A rate limit is not about the range, so stop instead of spending more calls.
      size = rateLimited(e) ? 0 : Math.floor(Math.min(size, hi - to) / 2);
      if (size >= d.minChunk) continue;
      if (to === cursor) throw e;
      return { found, to, complete: false };
    }
    const seen = new Set<string>();
    for (const l of logs) {
      const hash = lc(l.transactionHash), from = lc(l.args.from), dest = lc(l.args.to), value = l.args.value ?? 0n;
      if (value === 0n || (from !== wallet && dest !== wallet)) continue;
      const id = seen.has(hash) ? `${hash}#${l.logIndex}` : hash;
      seen.add(hash);
      const memoId = from === wallet ? undefined : memos.get(l);
      found.push({ txHash: id, block: Number(l.blockNumber), from, to: dest, amount: value.toString(), at: times.get(Number(l.blockNumber))!, direction: from === wallet ? "out" : "in", ...(memoId ? { memoId } : {}) });
    }
    to = hi;
  }
  return { found, to, complete: to >= tip };
}

/* ---------- fallback: explorer ---------- */

/** Explorer item → transfer for this wallet, or null if pending, failed, unrelated or a zero-value receipt. */
export function toTransfer(t: ExplorerTx, wallet: string): Transfer | null {
  if (t.block_number == null || t.status !== "ok") return null;
  const from = lc(t.from?.hash), to = lc(t.to?.hash);
  const out = from === wallet;
  if (!out && (!to || to !== wallet)) return null;
  const value = BigInt(t.value || "0");
  if (!out && value === 0n) return null;
  return { txHash: lc(t.hash), block: t.block_number, from, to, amount: value.toString(), at: iso(t.timestamp), direction: out ? "out" : "in", gas: out ? t.fee?.value ?? undefined : undefined };
}

/** Every confirmed transfer above `cursor`, oldest first. Throws rather than return a partial history. */
export async function explorerTransfers(wallet: string, cursor: number, deps: Partial<SyncDeps> = {}): Promise<Transfer[]> {
  const d = { ...LIVE, ...deps };
  const base = `${ARC_EXPLORER_API}/addresses/${wallet}/transactions`;
  const found: Transfer[] = [];
  let params: ExplorerPage["next_page_params"] = null;
  for (let page = 0; page < d.maxPages; page++) {
    const qs = params ? `?${new URLSearchParams(Object.entries(params).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)]))}` : "";
    // A referenced timer, not AbortSignal.timeout(): that one is unref'd, so on Node 22 the process can
    // exit before it fires and a hanging request is never cut off (CI saw exactly that).
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(new Error(`Explorer timed out after ${d.explorerTimeoutMs} ms`)), d.explorerTimeoutMs);
    let r: Response;
    try { r = await d.fetch(base + qs, { headers: { accept: "application/json" }, signal: ac.signal }); } finally { clearTimeout(timer); }
    if (!r.ok) throw new Error(`Explorer answered ${r.status}`);
    const body = (await r.json()) as Partial<ExplorerPage>;
    if (!Array.isArray(body.items)) throw new Error("Unexpected explorer shape: no items");
    let reached = false;
    for (const t of body.items) {
      if (t.block_number != null && t.block_number <= cursor) { reached = true; break; } // newest first
      const x = toTransfer(t, wallet);
      if (x) found.push(x);
    }
    params = body.next_page_params ?? null;
    if (reached || !params) return found.reverse(); // newest first → chain order
  }
  throw new Error(`Explorer history above block ${cursor} is longer than ${d.maxPages} pages`);
}

/* ---------- sync ---------- */

/** First sync: balance and cursor at one fixed block. Everything up to it is history; later transfers are observed. */
async function openBooks(b: Books, d: SyncDeps): Promise<SyncResult> {
  const wallet = b.org.collectionWallet;
  const client = await d.client();
  const at = await client.getBlockNumber();
  const bal = await client.getBalance({ address: wallet as `0x${string}`, blockNumber: at });
  // No awaits below: the check and the post happen in one tick, so the opening posts exactly once.
  if (b.cursor !== null) return { path: "opening", added: 0, cursor: b.cursor, complete: true };
  const already = b.entries.some((e) => e.ref === OPENING_REF || e.memo === OPENING_MEMO);
  if (!already) post(b, OPENING_MEMO, [{ account: "1000", amount: bal }, { account: "3000", amount: -bal }], OPENING_REF);
  b.cursor = Number(at);
  return { path: "opening", added: 0, cursor: b.cursor, complete: true, opening: already ? undefined : bal.toString() };
}

async function run(b: Books, d: SyncDeps): Promise<SyncResult> {
  if (b.cursor === null) return openBooks(b, d);
  const wallet = b.org.collectionWallet;
  const from = b.cursor;
  let path: SyncResult["path"] = "logs", logsError: string | undefined, complete = true, scannedTo: number | null = null;
  let found: Transfer[];
  try {
    const r = await logTransfers(await d.client(), wallet, from, d);
    ({ found, complete } = r);
    scannedTo = r.to;
  } catch (e) {
    logsError = plainError(e, "the chain could not be read");
    path = "explorer";
    found = await explorerTransfers(wallet, from, d);
  }
  const known = (id: string) => b.observed.some((o) => o.txHash === id);
  const charged = new Set(b.observed.filter((o) => o.gas !== undefined).map((o) => baseHash(o.txHash)));
  let added = 0, top = from, stopAt: number | null = null;
  for (const t of found) {
    if (!known(t.txHash) && t.direction === "out" && t.gas === undefined) {
      // Gas is not a Transfer log (it comes from the receipt), and is charged once per transaction.
      const tx = baseHash(t.txHash);
      if (charged.has(tx)) t.gas = "0";
      else {
        try {
          const rc = await (await d.client()).getTransactionReceipt({ hash: tx as `0x${string}` });
          t.gas = (rc.gasUsed * rc.effectiveGasPrice).toString();
        } catch {
          stopAt = t.block - 1; // this block is read again next run; earlier ones in it dedupe by id
          complete = false;
          break;
        }
      }
    }
    top = Math.max(top, t.block);
    if (t.gas !== undefined) charged.add(baseHash(t.txHash));
    if (!known(t.txHash) && observe(b, t)) added++;
  }
  // Logs: as far as fully read. Explorer: only as far as it has indexed transfers. Never past a failed receipt.
  b.cursor = Math.max(b.cursor ?? 0, stopAt ?? scannedTo ?? top);
  return { path, added, cursor: b.cursor, complete, logsError };
}

const inflight = new WeakMap<Books, Promise<SyncResult>>();

/** Pull new transfers into `b.observed` (idempotent by id). Concurrent calls on the same books share one run. */
export function syncWallet(b: Books, deps: Partial<SyncDeps> = {}): Promise<SyncResult> {
  const cur = inflight.get(b);
  if (cur) return cur;
  const p = run(b, { ...LIVE, ...deps }).finally(() => inflight.delete(b));
  inflight.set(b, p);
  return p;
}

export async function onChainBalance(address: string): Promise<bigint> {
  const { client } = await healthyRpc();
  return client.getBalance({ address: address as `0x${string}` });
}

export async function networkStatus() {
  const { client, url } = await healthyRpc();
  const [block, gasPrice] = await Promise.all([client.getBlockNumber(), client.getGasPrice()]);
  return { block: block.toString(), gasGwei: formatGwei(gasPrice), rpc: new URL(url).host };
}
