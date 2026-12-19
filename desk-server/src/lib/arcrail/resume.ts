/**
 * What a retry of a known request id may do. Pure.
 *
 * The rule that never pays twice: a request id that is in the journal is never sent as a new
 * transaction. It comes back as it ended, or it is followed on chain, or (written but not yet
 * signed) its bytes are re-derived from the nonce, gas and fee pinned before signing. Signatures
 * are deterministic (RFC 6979), so those are the very same bytes and the very same hash; and with
 * the nonce pinned, at most one transaction can ever land for the request.
 */

export type ResumePlan =
  | { kind: "replay" }
  | { kind: "ended" }
  | { kind: "settle" }
  | { kind: "circle" }
  | { kind: "rederive"; nonce: number; gas: bigint; maxFeePerGas: bigint }
  | { kind: "unsafe"; reason: string };

export interface KnownRequest {
  status: string;
  txHash: string | null;
  signer?: "local" | "circle";
  proven?: boolean;
  nonce?: number;
  gas?: string;
  maxFeeWei?: string;
}

export function resumePlan(r: KnownRequest): ResumePlan {
  if (r.status === "success" && r.proven && r.txHash) return { kind: "replay" };
  if (r.status === "reverted" || r.status === "dropped") return { kind: "ended" };
  if (r.txHash) return { kind: "settle" };
  if (r.signer === "circle") return { kind: "circle" };
  if (Number.isInteger(r.nonce) && r.gas && r.maxFeeWei) {
    return {
      kind: "rederive",
      nonce: r.nonce!,
      gas: BigInt(r.gas),
      maxFeePerGas: BigInt(r.maxFeeWei),
    };
  }
  return {
    kind: "unsafe",
    reason:
      "This request was recorded before signing without a pinned nonce, so it cannot be resumed safely. Nothing was signed.",
  };
}
