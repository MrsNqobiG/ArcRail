/** Swaps and shared-balance deposits the app has started. Saved before anything is sent, finished once. Pure. */
import type { MoneyAction, State } from "./state.ts";

/** A "running" record older than this was left by a crash. It stops blocking new actions but is never re-sent. */
const STALE_MS = 10 * 60_000;

export interface NewAction {
  id: string;
  kind: "swap" | "deposit" | "spend" | "bridge-in" | "earn-in" | "earn-out" | "loan-open" | "loan-repay" | "loan-close" | "bridge-out" | "deposit-from" | "deposit-for" | "earn-from" | "rewards" | "delegate" | "recovery" | "loan-more" | "loan-add" | "loan-take" | "loan-fund" | "loan-buy" | "loan-sweep" | "bill-pay" | "bill-batch" | "refund" | "agent-register" | "job-create" | "job-budget" | "job-fund" | "job-submit" | "job-complete" | "contract-make" | "contract-step" | "contract-bet";
  /** For a loan action: the market (opening) or the loan. */
  loan?: string;
  /** For a vault move: the vault. */
  vault?: string;
  /** For a payment: who gets it. For a payment or a bridge: the other chain. */
  to?: string;
  chain?: string;
  wei: bigint;
  /** What this action counts against the limits. */
  capWei: bigint;
  tokenIn?: string;
  tokenOut?: string;
  slippageBps?: number;
  /** The failed swap this one retries. */
  retryOf?: string;
  now: number;
}

export function beginAction(s: State, p: NewAction): State {
  if (s.actions.some((a) => a.id === p.id)) throw new Error("This action was already started.");
  if (s.actions.some((a) => a.status === "running" && p.now - a.createdAt < STALE_MS)) {
    throw new Error("Another money action is still running. Wait for it to finish.");
  }
  if (p.retryOf !== undefined) {
    const first = s.actions.find((a) => a.id === p.retryOf);
    const allowed =
      first &&
      first.kind === "swap" &&
      p.kind === "swap" &&
      first.status === "failed" &&
      first.retryAtBps !== undefined &&
      first.retryAtBps === p.slippageBps &&
      first.wei === p.wei.toString() &&
      first.tokenIn === p.tokenIn &&
      first.tokenOut === p.tokenOut &&
      !s.actions.some((a) => a.retryOf === p.retryOf);
    if (!allowed) throw new Error("This swap cannot be retried.");
  }
  const action: MoneyAction = {
    id: p.id,
    kind: p.kind,
    wei: p.wei.toString(),
    capWei: p.capWei.toString(),
    ...(p.tokenIn ? { tokenIn: p.tokenIn } : {}),
    ...(p.tokenOut ? { tokenOut: p.tokenOut } : {}),
    ...(p.slippageBps !== undefined ? { slippageBps: p.slippageBps } : {}),
    ...(p.retryOf ? { retryOf: p.retryOf } : {}),
    ...(p.to ? { to: p.to } : {}),
    ...(p.chain ? { chain: p.chain } : {}),
    ...(p.vault ? { vault: p.vault } : {}),
    ...(p.loan ? { loan: p.loan } : {}),
    createdAt: p.now,
    status: "running",
  };
  return { ...s, actions: [action, ...s.actions] };
}

/** Kinds whose half-done state the kit can pick up again. A swap or a pay-out is never resumed. */
const RESUMABLE = ["bridge-in", "bridge-out", "earn-in", "earn-out", "loan-open", "loan-repay", "loan-close", "loan-more", "loan-add", "loan-take"];

/**
 * Puts a "checking" action back to running so the kit can finish it. By hand only, once per action,
 * and never for a swap or a pay-out. Nothing new is reserved against the hour limit.
 */
export function resumeAction(s: State, id: string, now: number): State {
  const a = s.actions.find((x) => x.id === id);
  // A StableFX trade (a swap with Circle's trade id) can be finished: paying in is checked again before anything is signed.
  if (!a || a.status !== "checking" || a.resumed || !(RESUMABLE.includes(a.kind) || (a.kind === "swap" && a.tradeId))) throw new Error("This action cannot be resumed.");
  if (s.actions.some((x) => x.status === "running" && now - x.createdAt < STALE_MS)) throw new Error("Another money action is still running. Wait for it to finish.");
  return { ...s, actions: s.actions.map((x) => (x.id === id ? { ...x, status: "running" as const, resumed: true, createdAt: now } : x)) };
}

export type ActionOutcome =
  | { status: "done"; txHash: string; explorerUrl?: string; amountOut?: string; tradeId?: string }
  | { status: "failed"; reason: string; txHash?: string; explorerUrl?: string; retryAtBps?: number; tradeId?: string }
  | { status: "checking"; reason: string; txHash?: string; explorerUrl?: string; tradeId?: string };

export function finishAction(s: State, id: string, outcome: ActionOutcome): State {
  const current = s.actions.find((a) => a.id === id);
  if (!current) throw new Error("No action with that id.");
  if (current.status !== "running") throw new Error("This action already finished.");
  // A finished action keeps no stale "why it is not finished" note.
  return { ...s, actions: s.actions.map((a) => (a.id === id ? { ...a, ...(outcome.status === "done" ? { reason: undefined } : {}), ...outcome } : a)) };
}
