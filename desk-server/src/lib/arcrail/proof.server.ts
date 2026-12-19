import {
  formatTransaction,
  keccak256,
  serializeTransaction,
  type Hex,
  type RpcTransaction,
} from "viem";
import { ARC_TESTNET_CHAIN_ID, ARC_WITNESS_RPCS } from "./arc-chain.ts";
import { clientFor } from "./rpc.ts";
import { plainError } from "./plainerror.ts";
import type { Attestation, Evidence, RawHeader, RawReceipt } from "./proof.ts";

type Loose = { request: (args: { method: string; params: unknown[] }) => Promise<unknown> };

function ask<T>(url: string, method: string, params: unknown[]): Promise<T> {
  return (clientFor(url) as unknown as Loose).request({ method, params }) as Promise<T>;
}

interface RpcReceipt extends RawReceipt {
  blockHash: Hex;
  blockNumber: Hex;
}

type RpcBlock = RawHeader & { transactions: RpcTransaction[] };

/** Re-encode a JSON transaction to its signed bytes. The caller checks the bytes against the hash. */
function rawOf(tx: RpcTransaction): Hex {
  const t = formatTransaction(tx);
  return serializeTransaction(
    { ...t, data: t.input } as never,
    { r: t.r, s: t.s, v: t.v, yParity: t.yParity } as never,
  );
}

function header(b: RpcBlock): RawHeader {
  return {
    hash: b.hash,
    parentHash: b.parentHash,
    sha3Uncles: b.sha3Uncles,
    miner: b.miner,
    stateRoot: b.stateRoot,
    transactionsRoot: b.transactionsRoot,
    receiptsRoot: b.receiptsRoot,
    logsBloom: b.logsBloom,
    difficulty: b.difficulty,
    number: b.number,
    gasLimit: b.gasLimit,
    gasUsed: b.gasUsed,
    timestamp: b.timestamp,
    extraData: b.extraData,
    mixHash: b.mixHash,
    nonce: b.nonce,
    baseFeePerGas: b.baseFeePerGas ?? null,
    withdrawalsRoot: b.withdrawalsRoot ?? null,
    blobGasUsed: b.blobGasUsed ?? null,
    excessBlobGas: b.excessBlobGas ?? null,
    parentBeaconBlockRoot: b.parentBeaconBlockRoot ?? null,
    requestsHash: b.requestsHash ?? null,
  };
}

/**
 * Ask every operator where the transaction landed, then pull the whole block from one of
 * the operators in the majority. Returns null while no operator has a receipt.
 * Nothing here is trusted: `verifyEvidence` recomputes every claim.
 */
export async function gatherEvidence(txHash: Hex): Promise<Evidence | null> {
  const attestations: Attestation[] = await Promise.all(
    ARC_WITNESS_RPCS.map(async ({ provider, url }): Promise<Attestation> => {
      try {
        const r = await ask<RpcReceipt | null>(url, "eth_getTransactionReceipt", [txHash]);
        if (!r?.blockHash) return { provider, ok: false, error: "no receipt yet" };
        return {
          provider,
          ok: true,
          blockHash: r.blockHash,
          blockNumber: BigInt(r.blockNumber).toString(),
          status: BigInt(r.status) === 1n ? "success" : "reverted",
        };
      } catch (e) {
        return {
          provider,
          ok: false,
          error: plainError(e, "not answering").slice(0, 120),
        };
      }
    }),
  );
  const tally = new Map<string, Attestation[]>();
  for (const a of attestations) {
    if (!a.ok || !a.blockHash) continue;
    const key = a.blockHash.toLowerCase();
    tally.set(key, [...(tally.get(key) ?? []), a]);
  }
  const majority = [...tally.values()].sort((a, b) => b.length - a.length)[0];
  if (!majority) return null;
  const blockHash = majority[0]!.blockHash!;

  for (const source of majority) {
    const url = ARC_WITNESS_RPCS.find((row) => row.provider === source.provider)!.url;
    try {
      const [block, receipts, finalized] = await Promise.all([
        ask<RpcBlock | null>(url, "eth_getBlockByHash", [blockHash, true]),
        ask<RpcReceipt[] | null>(url, "eth_getBlockReceipts", [blockHash]),
        ask<{ number: Hex } | null>(url, "eth_getBlockByNumber", ["finalized", false]).catch(
          () => null,
        ),
      ]);
      if (!block || !receipts) continue;
      const blockTransactions = block.transactions.map(rawOf);
      const index = blockTransactions.findIndex((raw) => keccak256(raw) === txHash.toLowerCase());
      if (index < 0) continue;
      return {
        version: 1,
        chainId: ARC_TESTNET_CHAIN_ID,
        txHash,
        blockTransactions,
        blockReceipts: receipts.map((r) => ({
          type: r.type,
          status: r.status,
          cumulativeGasUsed: r.cumulativeGasUsed,
          logsBloom: r.logsBloom,
          logs: r.logs.map((l) => ({ address: l.address, topics: l.topics, data: l.data })),
        })),
        header: header(block),
        index,
        attestations,
        finalizedBlock: finalized ? BigInt(finalized.number).toString() : null,
        gatheredAt: new Date().toISOString(),
      };
    } catch {
      /* try the next operator in the majority */
    }
  }
  return null;
}
