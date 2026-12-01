import { defineChain } from "viem";

/** Arc testnet only. Mainnet chain 5042 is intentionally absent. */
export const ARC_TESTNET_CHAIN_ID = 5042002;
export const ARC_EXPLORER = "https://explorer.testnet.arc.io";
export const ARC_EXPLORER_API = "https://explorer.testnet.arc.io/api/v2";
export const ARC_FAUCET = "https://faucet.circle.com";

/**
 * Public endpoints from Arc's docs (docs.arc.io). No API key. No mainnet URL.
 * Only the documented testnet HTTP endpoints are listed — aliases that are not
 * in the docs are not contacted.
 */
export const ARC_RPCS = [
  "https://rpc.testnet.arc.io",
  "https://rpc.drpc.testnet.arc.io",
  "https://rpc.blockdaemon.testnet.arc.io",
  "https://rpc.quicknode.testnet.arc.io",
] as const;

/** One URL per operator. Two of these agreeing is an independent corroboration. */
export const ARC_WITNESS_RPCS = [
  { provider: "circle", url: "https://rpc.testnet.arc.io" },
  { provider: "drpc", url: "https://rpc.drpc.testnet.arc.io" },
  { provider: "blockdaemon", url: "https://rpc.blockdaemon.testnet.arc.io" },
  { provider: "quicknode", url: "https://rpc.quicknode.testnet.arc.io" },
] as const;

if (
  ARC_RPCS.some((url) => /mainnet/i.test(url)) ||
  ARC_WITNESS_RPCS.some((row) => /mainnet/i.test(row.url))
) {
  throw new Error("Refusing to load: a mainnet RPC is configured. This desk is testnet-only.");
}

export function rpcProvider(url: string): string {
  if (url.includes("drpc")) return "drpc";
  if (url.includes("blockdaemon")) return "blockdaemon";
  if (url.includes("quicknode")) return "quicknode";
  if (url.includes("explorer.testnet.arc.io")) return "explorer";
  return "circle";
}

export const arcTestnet = defineChain({
  id: ARC_TESTNET_CHAIN_ID,
  name: "Arc Testnet",
  nativeCurrency: { name: "USDC", symbol: "USDC", decimals: 18 },
  rpcUrls: { default: { http: [...ARC_RPCS] } },
  blockExplorers: {
    default: { name: "Arc Explorer", url: ARC_EXPLORER },
  },
  testnet: true,
});
