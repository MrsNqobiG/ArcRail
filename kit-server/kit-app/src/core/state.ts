/** What the app remembers: payment requests, money received, pay-outs. Pure functions over plain data. */
import { kitAmount } from "../shared/desk.ts";

export interface PayRequest {
  id: string;
  /** The reference a payer attaches (Arc Memo id). */
  ref: string;
  /** Amount in wei, as a decimal string. */
  wei: string;
  note: string;
  createdAt: number;
  status: "open" | "paid" | "wrong-amount";
  txHash?: string;
  paidWei?: string;
  /** The pay link's secret (?s=). Without it the public pay page shows nothing. Absent on older requests. */
  secret?: string;
}

/** One USDC transfer into our wallet, as read from Arc's system address. */
export interface Incoming {
  txHash: string;
  logIndex: number;
  from: string;
  valueWei: string;
  /** The Memo reference carried by the same transaction, if any. */
  memoId: string | null;
  block: number;
}
export interface Received extends Incoming {
  requestId: string | null;
}

export interface Payout {
  id: string;
  to: string;
  wei: string;
  createdAt: number;
  status: "sending" | "sent" | "failed" | "checking";
  txHash?: string;
  explorerUrl?: string;
  reason?: string;
}

/** A swap or a shared-balance deposit. Amounts are 18-decimal wei strings for both tokens. */
export interface MoneyAction {
  id: string;
  kind: "swap" | "deposit" | "spend" | "bridge-in" | "earn-in" | "earn-out" | "loan-open" | "loan-repay" | "loan-close" | "bridge-out" | "deposit-from" | "deposit-for" | "earn-from" | "rewards" | "delegate" | "recovery" | "loan-more" | "loan-add" | "loan-take" | "loan-fund" | "loan-buy" | "loan-sweep" | "bill-pay" | "bill-batch" | "refund" | "agent-register" | "job-create" | "job-budget" | "job-fund" | "job-submit" | "job-complete" | "contract-make" | "contract-step" | "contract-bet";
  /** For a loan action: the market (opening) or the loan. */
  loan?: string;
  /** For a vault move: the vault. */
  vault?: string;
  /** For a payment: who gets it. For a payment or a bridge: the other chain. */
  to?: string;
  chain?: string;
  wei: string;
  /** What it counted against the limits. */
  capWei: string;
  tokenIn?: string;
  tokenOut?: string;
  slippageBps?: number;
  retryOf?: string;
  createdAt: number;
  status: "running" | "done" | "failed" | "checking";
  txHash?: string;
  explorerUrl?: string;
  reason?: string;
  /** What a swap paid out, in the kit's own decimal text. */
  amountOut?: string;
  /** Set on a failed swap that may be retried once at this price allowance. */
  retryAtBps?: number;
  /** Set once an action has been resumed by hand; it cannot be resumed again. */
  resumed?: boolean;
  /** For a Circle StableFX trade: Circle's trade id, so a trade left unpaid or settling can be finished. */
  tradeId?: string;
}

export interface State {
  requests: PayRequest[];
  received: Received[];
  payouts: Payout[];
  actions: MoneyAction[];
  /** Next block to scan for incoming payments. null until the first request exists. */
  cursor: number | null;
}

export const emptyState = (): State => ({ requests: [], received: [], payouts: [], actions: [], cursor: null });

export function newRequest(
  s: State,
  p: { id: string; amount: string; note: string; now: number; secret?: string },
): State {
  if (!/^[a-z0-9]{2,20}$/.test(p.id)) throw new Error("Request id must be 2 to 20 letters or digits.");
  if (p.secret !== undefined && !/^[A-Za-z0-9_-]{22,64}$/.test(p.secret)) throw new Error("A pay link secret must be 22 to 64 link-safe characters.");
  if (s.requests.some((r) => r.id === p.id)) throw new Error("That request already exists.");
  const { wei } = kitAmount(p.amount);
  const request: PayRequest = {
    id: p.id,
    ref: `KIT-${p.id}`,
    wei: wei.toString(),
    note: p.note.trim().slice(0, 120),
    createdAt: p.now,
    status: "open",
    ...(p.secret ? { secret: p.secret } : {}),
  };
  return { ...s, requests: [request, ...s.requests] };
}

/**
 * Whether the public pay page may show this request: only with the link's exact secret. A request made before
 * secrets existed has none, so it is never shown publicly (the merchant still sees it in the keyed app).
 * The comparison takes the same time however many characters match.
 */
export function requestVisible(r: PayRequest, given: string | undefined): boolean {
  if (!r.secret || typeof given !== "string" || given.length !== r.secret.length) return false;
  let diff = 0;
  for (let i = 0; i < given.length; i++) diff |= given.charCodeAt(i) ^ r.secret.charCodeAt(i);
  return diff === 0;
}

/** Records new transfers once each. A request is paid only by its own reference and exact amount. */
export function matchIncoming(s: State, incoming: Incoming[]): State {
  const requests = s.requests.map((r) => ({ ...r }));
  const received = [...s.received];
  const seen = new Set(received.map((r) => `${r.txHash}:${r.logIndex}`));
  for (const t of incoming) {
    const key = `${t.txHash}:${t.logIndex}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const request = t.memoId ? requests.find((r) => r.ref === t.memoId && r.status !== "paid") : undefined;
    if (request) {
      request.status = t.valueWei === request.wei ? "paid" : "wrong-amount";
      request.txHash = t.txHash;
      request.paidWei = t.valueWei;
    }
    received.push({ ...t, requestId: request ? request.id : null });
  }
  return { ...s, requests, received };
}

/** Saved before anything is sent. A second begin with the same id is refused, so nothing sends twice. */
export function beginPayout(s: State, p: { id: string; to: string; wei: bigint; now: number }): State {
  if (s.payouts.some((x) => x.id === p.id)) throw new Error("This pay-out was already started.");
  const payout: Payout = { id: p.id, to: p.to, wei: p.wei.toString(), createdAt: p.now, status: "sending" };
  return { ...s, payouts: [payout, ...s.payouts] };
}

export type PayoutOutcome =
  | { status: "sent"; txHash: string; explorerUrl?: string }
  | { status: "failed"; reason: string; txHash?: string; explorerUrl?: string }
  | { status: "checking"; reason: string; txHash?: string; explorerUrl?: string };

export function finishPayout(s: State, id: string, outcome: PayoutOutcome): State {
  const current = s.payouts.find((x) => x.id === id);
  if (!current) throw new Error("No pay-out with that id.");
  if (current.status !== "sending") throw new Error("This pay-out already finished.");
  return { ...s, payouts: s.payouts.map((x) => (x.id === id ? { ...x, ...outcome } : x)) };
}

/**
 * Wallets the screening step treats as known from the app's own history: ones this app has paid, and ones whose
 * payment settled one of its payment requests in full. A wallet that merely sent money in is NOT known: anyone can
 * send a tiny amount, and that must never earn them a pass.
 */
export function knownPayees(s: State): string[] {
  const paidRequests = new Set(s.requests.filter((r) => r.status === "paid" && r.txHash).map((r) => r.id + ":" + r.txHash));
  return [
    ...s.received.filter((x) => x.requestId !== null && paidRequests.has(x.requestId + ":" + x.txHash)).map((x) => x.from),
    ...s.payouts.filter((p) => p.status === "sent").map((p) => p.to),
    ...s.actions.filter((a) => a.status === "done" && a.to).map((a) => a.to!),
  ];
}
