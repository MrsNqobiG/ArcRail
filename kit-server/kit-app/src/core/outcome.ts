/** Decides what a send attempt means. Pure, so the riskiest decision in the app is tested without a network. */
import { hexToString } from "viem";

export type SendOutcome =
  | { status: "sent"; txHash: string; explorerUrl?: string }
  | { status: "failed"; reason: string; txHash?: string; explorerUrl?: string }
  | { status: "checking"; reason: string; txHash?: string; explorerUrl?: string };

/** What came back from the kit, reduced to the facts that matter. */
export type Attempt =
  | {
      kind: "step";
      state: "pending" | "success" | "error" | "noop";
      txHash?: string;
      explorerUrl?: string;
      /** Already safe to show. */
      reason?: string;
      /** The kit says the input or balance was wrong, so nothing reached the network. */
      refusedBeforeSending: boolean;
    }
  | { kind: "thrown"; reason: string; refusedBeforeSending: boolean };

/**
 * Sent only with a success and a transaction hash. Failed only when it is certain nothing is in flight:
 * refused before sending, or reverted on chain (a hash with an error). Everything else is "checking",
 * so a person looks before anything is sent again.
 */
export function classifySend(a: Attempt): SendOutcome {
  if (a.kind === "thrown") {
    return a.refusedBeforeSending
      ? { status: "failed", reason: a.reason }
      : { status: "checking", reason: "No clear answer from the network: " + a.reason };
  }
  const link = {
    ...(a.txHash ? { txHash: a.txHash } : {}),
    ...(a.explorerUrl ? { explorerUrl: a.explorerUrl } : {}),
  };
  if (a.state === "success" && a.txHash) return { status: "sent", ...link, txHash: a.txHash };
  if (a.state === "error") {
    const reason = a.reason ?? "The payment failed.";
    if (a.txHash || a.refusedBeforeSending) return { status: "failed", reason, ...link };
    return { status: "checking", reason: "No clear answer from the network: " + reason };
  }
  return {
    status: "checking",
    reason: "The payment was handed to the network but is not confirmed yet.",
    ...link,
  };
}

/** A Memo id (32 bytes) back to the reference text a request carries. */
export function memoText(id: `0x${string}`): string {
  try {
    return hexToString(id, { size: 32 });
  } catch {
    return id;
  }
}
