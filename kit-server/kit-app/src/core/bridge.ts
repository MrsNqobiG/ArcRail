/** Bridging between Arc and other chains: quotes only in this slice. Pure, and browser-safe. */

export interface ChainInfo {
  chain: string;
  name: string;
  type: string;
  isTestnet: boolean;
}

const ARC = "Arc_Testnet";

/** Chains for a picker: testnet, EVM (same address format as the Arc wallet), and never Arc itself. */
export function pickChains(defs: readonly ChainInfo[]): { id: string; name: string }[] {
  return defs
    .filter((c) => c.isTestnet && c.type === "evm" && c.chain !== ARC)
    .map((c) => ({ id: c.chain, name: c.name }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** An amount for a quote: above 0, at most 100, at most 6 decimals. Returned as the kit's 6-decimal string. */
export function quoteAmount(raw: string): string {
  const m = /^(\d{1,3})(?:\.(\d{1,6}))?$/.exec(raw.trim());
  if (!m) throw new Error("Not an amount.");
  const micro = BigInt(m[1]!) * 1_000_000n + BigInt((m[2] ?? "").padEnd(6, "0"));
  if (micro <= 0n || micro > 100_000_000n) throw new Error("Out of range.");
  return `${micro / 1_000_000n}.${(micro % 1_000_000n).toString().padStart(6, "0")}`;
}

export type BridgeReview =
  | { ok: true; direction: "in" | "out"; from: string; to: string; kit: string; canSend: false; why: string }
  | { ok: false; code: string; message: string };

const WHY_OUT =
  "This is a quote only. Arc's bridge is documented to need more than the 1 USDC this app may move in one action, and that limit is never raised.";
const WHY_IN =
  "This is a quote only for now. Bridging in for real needs test USDC and ETH on the other chain first.";

export function reviewBridgeQuote(p: { direction: string; chain: string; amount: string; chains: readonly string[] }): BridgeReview {
  if (p.direction !== "in" && p.direction !== "out") return { ok: false, code: "BAD_DIRECTION", message: "Choose bridge in or bridge out." };
  if (p.chain === ARC || !p.chains.includes(p.chain)) return { ok: false, code: "BAD_CHAIN", message: "Pick a chain from the list." };
  let kit: string;
  try {
    kit = quoteAmount(p.amount);
  } catch {
    return { ok: false, code: "BAD_AMOUNT", message: "Enter an amount up to 100 USDC, with at most 6 decimals." };
  }
  return p.direction === "in"
    ? { ok: true, direction: "in", from: p.chain, to: ARC, kit, canSend: false, why: WHY_IN }
    : { ok: true, direction: "out", from: ARC, to: p.chain, kit, canSend: false, why: WHY_OUT };
}

export type BridgeInReview = { ok: true; from: string; wei: bigint; kit: string } | { ok: false; code: string; message: string };

/**
 * Bridging USDC into Arc for real. It counts against the same limits as every other money action:
 * 1 USDC each, 5 USDC per rolling hour. There is no way to bridge out.
 */
export function reviewBridgeIn(p: { chain: string; amount: string; chains: readonly string[]; hourSpentWei: bigint }): BridgeInReview {
  if (p.chain === ARC || !p.chains.includes(p.chain)) return { ok: false, code: "BAD_CHAIN", message: "Pick a chain from the list." };
  const m = /^(\d)(?:\.(\d{1,6}))?$/.exec(p.amount.trim());
  const micro = m ? BigInt(m[1]!) * 1_000_000n + BigInt((m[2] ?? "").padEnd(6, "0")) : 0n;
  if (micro <= 0n || micro > 1_000_000n) {
    return { ok: false, code: "BAD_AMOUNT", message: "Enter an amount between 0.000001 and 1 USDC, with at most 6 decimals." };
  }
  const wei = micro * 10n ** 12n;
  if (p.hourSpentWei + wei > 5n * 10n ** 18n) {
    return { ok: false, code: "HOUR_CAP", message: "This would pass the 5 USDC per hour limit. Try a smaller amount or wait." };
  }
  return { ok: true, from: p.chain, wei, kit: `${micro / 1_000_000n}.${(micro % 1_000_000n).toString().padStart(6, "0")}` };
}

export type BridgeOutcome =
  | { status: "done"; txHash: string; explorerUrl?: string }
  | { status: "failed"; reason: string }
  | { status: "checking"; reason: string; txHash?: string; explorerUrl?: string };

export type BridgeAttempt =
  | { kind: "result"; state: string; steps: readonly { name: string; state: string; txHash?: string; explorerUrl?: string }[] }
  | { kind: "thrown"; reason: string; refusedBeforeSending: boolean };

/**
 * Done only when the kit says success and a step has a transaction. Failed only when it is certain nothing left:
 * the kit refused first, or the approval step itself failed. Anything else that stopped is "checking" and is
 * never started again from here, because the money may already be on its way.
 */
export function classifyBridge(a: BridgeAttempt): BridgeOutcome {
  if (a.kind === "thrown") {
    return a.refusedBeforeSending ? { status: "failed", reason: a.reason } : { status: "checking", reason: "No clear answer from the network: " + a.reason };
  }
  const moved = a.steps.filter((s) => s.txHash && s.name !== "approve");
  const last = [...a.steps].reverse().find((s) => s.txHash);
  const link = last ? { txHash: last.txHash!, ...(last.explorerUrl ? { explorerUrl: last.explorerUrl } : {}) } : {};
  if (a.state === "success" && last) return { status: "done", txHash: last.txHash!, ...(last.explorerUrl ? { explorerUrl: last.explorerUrl } : {}) };
  // Certain only when the approval itself is the step that failed: approving moves no money and nothing ran after it.
  const failedAt = a.steps.find((s) => s.state === "error");
  if (a.state === "error" && moved.length === 0 && failedAt?.name === "approve" && a.steps.at(-1) === failedAt) {
    return { status: "failed", reason: "The bridge stopped at the approval step, before any money left the other chain." };
  }
  return { status: "checking", reason: "The bridge started but did not finish. The money may still be on its way.", ...link };
}

export interface FeeLine {
  label: string;
  token: string;
  /** The kit's own decimal text. null when that part of the estimate failed: shown as unknown, never as zero. */
  amount: string | null;
}

/** The parts of the kit's bridge estimate this app reads. */
export interface BridgeEstimate {
  gasFees?: readonly { name: string; token: string; fees: { fee: string } | null }[];
  fees?: readonly { type: string; token: string; amount: string | null }[];
}

const GAS: Record<string, string> = { Approve: "Network fee: approve", Burn: "Network fee: send", Mint: "Network fee: receive" };
const FEE: Record<string, string> = { forwarder: "Circle delivery fee", provider: "Bridge fee", kit: "ArcRail fee" };

export function bridgeFees(e: BridgeEstimate): FeeLine[] {
  return [
    ...(e.gasFees ?? []).map((g) => ({ label: GAS[g.name] ?? `Network fee: ${g.name}`, token: g.token, amount: g.fees?.fee ?? null })),
    ...(e.fees ?? []).map((f) => ({ label: FEE[f.type] ?? `Fee: ${f.type}`, token: f.token, amount: f.amount })),
  ];
}
