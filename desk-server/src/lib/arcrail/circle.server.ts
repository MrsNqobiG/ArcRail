/**
 * The real Circle calls, through Circle's official SDK (@circle-fin/developer-controlled-wallets,
 * pinned). Loaded only when Circle wallets are configured. Every error is reduced to a fixed
 * sentence before it leaves this file: SDK messages can carry request headers.
 */
import type { CircleDeveloperControlledWalletsClient } from "@circle-fin/developer-controlled-wallets";
import type { Hex } from "viem";
import {
  CIRCLE_BLOCKCHAIN,
  CircleRequestError,
  type CircleApi,
  type CircleConfig,
} from "./circle.ts";

let client: { key: string; sdk: CircleDeveloperControlledWalletsClient } | null = null;

async function sdk(config: CircleConfig): Promise<CircleDeveloperControlledWalletsClient> {
  const key = `${config.apiKey.length}:${config.wallets.desk.id}`;
  if (client?.key !== key) {
    const { initiateDeveloperControlledWalletsClient } =
      await import("@circle-fin/developer-controlled-wallets");
    client = {
      key,
      sdk: initiateDeveloperControlledWalletsClient({
        apiKey: config.apiKey,
        entitySecret: config.entitySecret,
      }),
    };
  }
  return client.sdk;
}

async function call<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    throw CircleRequestError.from(e);
  }
}

export function circleApi(config: CircleConfig): CircleApi {
  return {
    async getWallet(id) {
      const r = await call(async () => (await sdk(config)).getWallet({ id }));
      const w = r.data?.wallet;
      if (!w) throw new Error("Circle returned no wallet.");
      return { address: w.address, blockchain: w.blockchain };
    },
    async getToken(id) {
      const r = await call(async () => (await sdk(config)).getToken({ id }));
      const t = r.data?.token;
      if (!t) throw new Error("Circle returned no token.");
      return { symbol: t.symbol ?? "", blockchain: t.blockchain, isNative: !!t.isNative };
    },
    async lowFee() {
      const r = await call(async () =>
        (await sdk(config)).getFeeParameters({ blockchain: CIRCLE_BLOCKCHAIN }),
      );
      const low = r.data?.low;
      return low
        ? { baseFee: low.baseFee, priorityFee: low.priorityFee, maxFee: low.maxFee }
        : undefined;
    },
    async findByRefId(walletId, refId) {
      const r = await call(async () =>
        (await sdk(config)).listTransactions({ walletIds: [walletId], txType: "OUTBOUND" }),
      );
      return r.data?.transactions?.find((t) => t.refId === refId)?.id ?? null;
    },
    async createContractExecution(req) {
      const r = await call(async () => (await sdk(config)).createContractExecutionTransaction(req));
      if (!r.data?.id) throw new Error("Circle returned no transaction id.");
      return { id: r.data.id, state: r.data.state };
    },
    async createTransfer(req) {
      const r = await call(async () => (await sdk(config)).createTransaction(req));
      if (!r.data?.id) throw new Error("Circle returned no transaction id.");
      return { id: r.data.id, state: r.data.state };
    },
    async getTransaction(id) {
      const r = await call(async () => (await sdk(config)).getTransaction({ id }));
      const t = r.data?.transaction;
      if (!t) throw new Error("Circle returned no transaction.");
      return {
        id,
        state: t.state,
        txHash: (t.txHash || undefined) as Hex | undefined,
        errorReason: t.errorReason || undefined,
      };
    },
  };
}
