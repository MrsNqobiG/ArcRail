import { createPublicClient, http, type PublicClient } from "viem";
import { ARC_RPCS, ARC_TESTNET_CHAIN_ID, ARC_WITNESS_RPCS, arcTestnet } from "./arc-chain.ts";

const DESK_FETCH = {
  headers: {
    accept: "application/json",
    "user-agent": "ArcRailDesk/2.0 (testnet-only; chain 5042002)",
  },
} as const;

const clients = new Map<string, PublicClient>();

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

let cached: { at: number; url: string; client: PublicClient } | null = null;

/** The first operator to answer with chain id 5042002. Never calls mainnet. */
export async function healthyRpc(): Promise<{ url: string; client: PublicClient }> {
  if (cached && Date.now() - cached.at < 20_000) return cached;
  try {
    const hit = await Promise.any(
      ARC_RPCS.map(async (url) => {
        const client = clientFor(url);
        const chainId = await client.getChainId();
        if (chainId !== ARC_TESTNET_CHAIN_ID) throw new Error(`${url} reported ${chainId}`);
        return { url, client };
      }),
    );
    cached = { at: Date.now(), ...hit };
    return hit;
  } catch {
    throw new Error("No Arc testnet operator answered.");
  }
}

export interface ProviderPulse {
  provider: string;
  ok: boolean;
  block?: string;
  ms: number;
  error?: string;
}

let pulseCache: { at: number; rows: ProviderPulse[] } | null = null;

/** One cheap eth_chainId + eth_blockNumber per operator. No keys, no mainnet. */
export async function pulseWitnesses(): Promise<ProviderPulse[]> {
  if (pulseCache && Date.now() - pulseCache.at < 4_000) return pulseCache.rows;
  const rows = await Promise.all(
    ARC_WITNESS_RPCS.map(async (row): Promise<ProviderPulse> => {
      const started = Date.now();
      const client = clientFor(row.url);
      try {
        const [chainId, block] = await Promise.all([client.getChainId(), client.getBlockNumber()]);
        const ok = chainId === ARC_TESTNET_CHAIN_ID;
        return {
          provider: row.provider,
          ok,
          block: block.toString(),
          ms: Date.now() - started,
          error: ok ? undefined : `chain ${chainId}`,
        };
      } catch (e) {
        return {
          provider: row.provider,
          ok: false,
          ms: Date.now() - started,
          error: e instanceof Error ? e.message.slice(0, 120) : "rpc failed",
        };
      }
    }),
  );
  pulseCache = { at: Date.now(), rows };
  return rows;
}
