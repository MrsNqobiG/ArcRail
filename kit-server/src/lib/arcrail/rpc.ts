/**
 * Talking to Arc testnet's four public operators.
 *
 * Reads go through one failover client: each request goes to the first operator that is not
 * cooling down. If that operator is busy or unreachable (429, 5xx, timeout, dropped connection),
 * it cools down (its Retry-After if given, else 30 s doubling to 5 min) and the same request goes
 * to the next. Only when every operator has failed does a read fail, in plain words. Every
 * operator's chain id is pinned before use, so mainnet is never read.
 *
 * Independence is kept where it matters: the proof's witnesses and the broadcast still ask each
 * operator directly (clientFor), never through the failover.
 */
import { createPublicClient, custom, http, type PublicClient } from "viem";
import { ARC_TESTNET_CHAIN_ID, ARC_WITNESS_RPCS, arcTestnet } from "./arc-chain.ts";
import {
  ArcUnavailableError,
  isRangeLimit,
  logDetail,
  plainError,
  transientFailure,
} from "./plainerror.ts";

const DESK_FETCH = {
  headers: {
    accept: "application/json",
    "user-agent": "ArcRailDesk/2.0 (testnet-only; chain 5042002)",
  },
} as const;

const clients = new Map<string, PublicClient>();

/** One operator, directly. For the proof's independent witnesses and the broadcast. */
export function clientFor(url: string): PublicClient {
  let client = clients.get(url);
  if (!client) {
    client = createPublicClient({
      chain: arcTestnet,
      transport: http(url, { timeout: 8_000, retryCount: 0, fetchOptions: DESK_FETCH }),
    });
    clients.set(url, client);
  }
  return client;
}

/* ── operator health ─────────────────────────────────────────── */

const FIRST_BACKOFF = 30_000;
const MAX_BACKOFF = 300_000;

export class OperatorHealth {
  private readonly state = new Map<string, { until: number; backoff: number }>();
  private readonly now: () => number;
  constructor(now: () => number = Date.now) {
    this.now = now;
  }
  /** Busy or unreachable: cool down for Retry-After if given, else 30 s doubling to 5 min. */
  fail(url: string, retryAfterMs?: number): void {
    const cur = this.state.get(url);
    const backoff = cur ? Math.min(cur.backoff * 2, MAX_BACKOFF) : FIRST_BACKOFF;
    const wait = retryAfterMs !== undefined ? Math.min(retryAfterMs, MAX_BACKOFF) : backoff;
    this.state.set(url, { until: this.now() + wait, backoff });
  }
  ok(url: string): void {
    this.state.delete(url);
  }
  coolingUntil(url: string): number {
    return this.state.get(url)?.until ?? 0;
  }
  /** Operators not cooling down, in the given order; then the cooling ones, soonest back first. */
  order<T extends { url: string }>(ops: readonly T[]): T[] {
    const now = this.now();
    const ready = ops.filter((o) => this.coolingUntil(o.url) <= now);
    const cooling = ops
      .filter((o) => this.coolingUntil(o.url) > now)
      .sort((a, b) => this.coolingUntil(a.url) - this.coolingUntil(b.url));
    return [...ready, ...cooling];
  }
}

export interface Operator {
  provider: string;
  url: string;
  request: (a: { method: string; params?: unknown }) => Promise<unknown>;
}

const pinnedUntil = new Map<string, number>();
const wrongChain = new Set<string>();

/**
 * One JSON-RPC request with failover. A real answer (a result, or an error such as a revert) is
 * returned from the first operator that gives one. Busy operators cool down and are skipped.
 */
export async function failoverRequest(
  ops: readonly Operator[],
  health: OperatorHealth,
  args: { method: string; params?: unknown },
): Promise<unknown> {
  let busy: unknown;
  let rangeLimited: unknown;
  for (const op of health.order(ops)) {
    if (wrongChain.has(op.url)) continue;
    try {
      if ((pinnedUntil.get(op.url) ?? 0) <= Date.now()) {
        const id = Number(await op.request({ method: "eth_chainId", params: [] }));
        if (id !== ARC_TESTNET_CHAIN_ID) {
          wrongChain.add(op.url);
          logDetail(
            `operator ${op.provider} reported chain ${id}; never used`,
            new Error("wrong chain"),
          );
          continue;
        }
        pinnedUntil.set(op.url, Date.now() + 60_000);
      }
      const result = await op.request(args);
      health.ok(op.url);
      return result;
    } catch (e) {
      const t = transientFailure(e);
      if (t) {
        health.fail(op.url, t.retryAfterMs);
        logDetail(`operator ${op.provider} ${args.method}`, e);
        busy = e;
        continue;
      }
      if (isRangeLimit(e)) {
        rangeLimited = e; // this operator will not serve that range: another may
        continue;
      }
      throw e;
    }
  }
  if (!busy && rangeLimited) throw rangeLimited; // the caller can ask for a smaller range
  throw new ArcUnavailableError(busy);
}

/* ── the operators the desk reads from ───────────────────────── */

let override: Operator[] | null = null;
const health = new OperatorHealth();
let failover: PublicClient | null = null;
const opClients = new Map<Operator, PublicClient>();

function operators(): Operator[] {
  return (
    override ??
    ARC_WITNESS_RPCS.map(({ provider, url }) => ({
      provider,
      url,
      request: (a: { method: string; params?: unknown }) =>
        clientFor(url).request(a as Parameters<PublicClient["request"]>[0]),
    }))
  );
}

/** For tests only: stand in for the four operators. */
export function setOperatorsForTests(list: Operator[] | null): void {
  override = list;
  failover = null;
  opClients.clear();
  pinnedUntil.clear();
  wrongChain.clear();
}

function failoverClient(): PublicClient {
  failover ??= createPublicClient({
    chain: arcTestnet,
    transport: custom(
      {
        request: (a: { method: string; params?: unknown }) =>
          failoverRequest(operators(), health, a),
      },
      { retryCount: 0 },
    ),
  });
  return failover;
}

/**
 * The desk's reads. `client` fails over between operators by itself; `url` is the operator it
 * will try first (shown on the desk). Never calls mainnet.
 */
export async function healthyRpc(): Promise<{ url: string; client: PublicClient }> {
  const first = health.order(operators())[0];
  return { url: first?.url ?? "", client: failoverClient() };
}

/**
 * Each operator on its own, healthiest first, for reads that must stay on one operator for a
 * while (the hour of logs behind the hourly cap). Report failures with noteOperatorFailure.
 */
export function operatorsForReads(): { provider: string; url: string; client: PublicClient }[] {
  return health.order(operators()).map((op) => {
    let client = opClients.get(op);
    if (!client) {
      client = override
        ? createPublicClient({
            chain: arcTestnet,
            transport: custom({ request: op.request }, { retryCount: 0 }),
          })
        : clientFor(op.url);
      opClients.set(op, client);
    }
    return { provider: op.provider, url: op.url, client };
  });
}

/** A read on one operator failed: cool it down if it was busy or unreachable. */
export function noteOperatorFailure(url: string, e: unknown): void {
  const t = transientFailure(e);
  if (t) health.fail(url, t.retryAfterMs);
}

/* ── pulse ───────────────────────────────────────────────────── */

export interface ProviderPulse {
  provider: string;
  ok: boolean;
  block?: string;
  ms: number;
  error?: string;
  /** Busy or unreachable recently: reads skip it until this time (ms). */
  coolingUntil?: number;
}

let pulseCache: { at: number; rows: ProviderPulse[] } | null = null;

/** One cheap eth_chainId + eth_blockNumber per operator. No keys, no mainnet. */
export async function pulseWitnesses(): Promise<ProviderPulse[]> {
  if (pulseCache && Date.now() - pulseCache.at < 4_000) return pulseCache.rows;
  const rows = await Promise.all(
    ARC_WITNESS_RPCS.map(async (row): Promise<ProviderPulse> => {
      const started = Date.now();
      const client = clientFor(row.url);
      const cooling = health.coolingUntil(row.url);
      try {
        const [chainId, block] = await Promise.all([client.getChainId(), client.getBlockNumber()]);
        const ok = chainId === ARC_TESTNET_CHAIN_ID;
        return {
          provider: row.provider,
          ok,
          block: block.toString(),
          ms: Date.now() - started,
          error: ok ? undefined : `reports chain ${chainId}`,
          ...(cooling > Date.now() ? { coolingUntil: cooling } : {}),
        };
      } catch (e) {
        noteOperatorFailure(row.url, e);
        return {
          provider: row.provider,
          ok: false,
          ms: Date.now() - started,
          error: plainError(e, "not answering"),
        };
      }
    }),
  );
  pulseCache = { at: Date.now(), rows };
  return rows;
}
