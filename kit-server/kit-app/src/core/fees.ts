/**
 * Reads network fees out of the Arc explorer's list of a wallet's transactions. One action can be several
 * transactions (an approval, then the move), and the kit reports only one of them, so fees are taken from the full
 * list of what the wallet sent. Anything not clearly a transaction with a whole-number fee is left out.
 */
export interface SentFee {
  txHash: string;
  feeWei: bigint;
}

export function sentFees(page: unknown, wallet: string, afterBlock: number): SentFee[] {
  const items = (page as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) return [];
  const me = wallet.toLowerCase();
  const out: SentFee[] = [];
  for (const raw of items) {
    const i = raw as { hash?: unknown; block_number?: unknown; from?: { hash?: unknown } | null; fee?: { value?: unknown } | null };
    const fee = i.fee?.value;
    if (typeof i.hash !== "string" || typeof i.block_number !== "number" || typeof fee !== "string" || !/^\d+$/.test(fee)) continue;
    if (typeof i.from?.hash !== "string" || i.from.hash.toLowerCase() !== me || i.block_number <= afterBlock) continue;
    out.push({ txHash: i.hash, feeWei: BigInt(fee) });
  }
  return out;
}

/** A transaction's fee from its receipt, but only if this wallet sent it. Another wallet's fee is not ours. */
export function feeIfSentBy(r: { from: string; gasUsed: bigint; effectiveGasPrice: bigint }, wallet: string): bigint | null {
  return r.from.toLowerCase() === wallet.toLowerCase() ? r.gasUsed * r.effectiveGasPrice : null;
}
