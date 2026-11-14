/** Pure comparison of chain witnesses. No network, no key. */

export interface WitnessView {
  ok: boolean;
  status?: string;
  blockNumber?: string;
  from?: string;
  to?: string | null;
  value?: string;
}

export interface WitnessSummary {
  included: boolean;
  corroborated: boolean;
  agreed: number;
  status?: string;
  blockNumber?: string;
  from?: string;
  to?: string | null;
  value?: string;
}

/** A mined receipt body. Chain id is compared only when both sides report one. */
export interface ReceiptBody {
  status?: string;
  blockNumber?: string;
  from?: string;
  to?: string | null;
  value?: string;
  chainId?: number | null;
}

/** Two reads of the same transfer. Hex and decimal wei match. Address case does not matter. */
export function sameReceipt(a: ReceiptBody, b: ReceiptBody): boolean {
  if (!a.status || a.status !== b.status) return false;
  if (!a.blockNumber || a.blockNumber !== b.blockNumber) return false;
  if ((a.from ?? "").toLowerCase() !== (b.from ?? "").toLowerCase()) return false;
  if ((a.to ?? "").toLowerCase() !== (b.to ?? "").toLowerCase()) return false;
  if (!a.value || canonWei(a.value) !== canonWei(b.value)) return false;
  if (a.chainId != null && b.chainId != null && a.chainId !== b.chainId) return false;
  return true;
}
export function canonWei(value?: string): string {
  if (!value) return "";
  const s = value.trim();
  if (/^0x[0-9a-f]+$/i.test(s)) {
    try {
      return BigInt(s).toString();
    } catch {
      return s.toLowerCase();
    }
  }
  return s;
}

function keyOf(row: WitnessView): string {
  return [
    row.status ?? "",
    row.blockNumber ?? "",
    (row.from ?? "").toLowerCase(),
    (row.to ?? "").toLowerCase(),
    canonWei(row.value),
  ].join("|");
}

/** A receipt is included when any witness has a block. Corroborated when two agree on the body. */
export function summariseWitnesses(rows: readonly WitnessView[]): WitnessSummary {
  const good = rows.filter(
    (row) => row.ok && row.blockNumber && (row.status === "success" || row.status === "reverted"),
  );
  if (good.length === 0) {
    return { included: false, corroborated: false, agreed: 0 };
  }
  const counts = new Map<string, { n: number; row: WitnessView }>();
  for (const row of good) {
    const key = keyOf(row);
    const prev = counts.get(key);
    counts.set(key, { n: (prev?.n ?? 0) + 1, row });
  }
  let bestN = 0;
  let best: WitnessView = good[0]!;
  for (const entry of counts.values()) {
    if (entry.n > bestN) {
      bestN = entry.n;
      best = entry.row;
    }
  }
  return {
    included: true,
    corroborated: bestN >= 2,
    agreed: bestN,
    status: best.status,
    blockNumber: best.blockNumber,
    from: best.from,
    to: best.to,
    value: canonWei(best.value),
  };
}
