/**
 * Pay-page helpers. Pure: no RPC, no key, no clock unless passed in.
 * Messages are read from the engine's refusal (code, stage, detail); nothing here decides whether a send may go.
 */
import { GAS_RESERVE_WEI, HOUR_CAP_WEI, MAX_TRANSFER_WEI, formatUsdc } from "../arcrail/policy.ts";
import { MICRO } from "./money.ts";

const CENT = MICRO * 10000n;
const HOUR = 60 * 60 * 1000;
const floorCents = (v: bigint) => (v / CENT) * CENT;

/**
 * The next transfer for an intent, at most 1 USDC. Every part but the last ends in the reference tag; the last is
 * exactly what is left (reconcile matches a request's exact remaining amount), so the parts sum to the amount due.
 */
export function nextPart(dueWei: bigint, paidWei: bigint, tag: number): bigint | null {
  const rest = restDue(dueWei, paidWei);
  if (rest === null || rest <= MAX_TRANSFER_WEI) return rest;
  return floorCents(MAX_TRANSFER_WEI - BigInt(tag) * MICRO) + BigInt(tag) * MICRO;
}

/** Exactly what is left on a request (no cap applied: the engine decides). Equals the request amount when nothing is paid. */
export function restDue(dueWei: bigint, paidWei: bigint): bigint | null {
  const rem = dueWei - paidWei;
  return rem > 0n ? rem : null;
}

/** A memo payment names its intent, so it needs no tag digits: the plain amount still due, at most 1 USDC per transfer. */
export function memoPart(dueWei: bigint, paidWei: bigint): bigint | null {
  const rem = dueWei - paidWei;
  if (rem <= 0n) return null;
  return rem > MAX_TRANSFER_WEI ? MAX_TRANSFER_WEI : rem;
}

/** One engine request id per intent and amount paid, so a retry replays rather than pays twice. */
export function memoRequestId(intentId: string, paidWei: bigint, attempt: number): string {
  const base = `poc-memo-${intentId.slice(0, 40)}-${paidWei.toString().slice(0, 25)}`;
  return attempt > 0 ? `${base}-r${attempt}` : base;
}

/**
 * What a bill may spend from the merchant's operating wallet: its ledger balance (1020), and never more
 * than the wallet holds on chain less the gas reserve. Never negative.
 */
export function operatingAvailable(ledgerWei: bigint, onChainWei: bigint): bigint {
  const chainFree = onChainWei - GAS_RESERVE_WEI;
  const v = ledgerWei < chainFree ? ledgerWei : chainFree;
  return v > 0n ? v : 0n;
}

/** Every part from nothing paid to done. */
export function planParts(dueWei: bigint, tag: number): bigint[] {
  const parts: bigint[] = [];
  let paid = 0n;
  for (let p = nextPart(dueWei, paid, tag); p !== null; p = nextPart(dueWei, paid, tag)) {
    parts.push(p);
    paid += p;
  }
  return parts;
}

export interface Send {
  at: string;
  amountWei: string;
  status?: string;
}

/**
 * When the rolling hour has room for `amountWei`, from the engine's recent settlements.
 * Returns null when the listed sends do not account for all of spent-this-hour (the list is truncated): no time is invented.
 */
export function roomFreesAt(sends: readonly Send[], spentWei: bigint, amountWei: bigint, now: number): number | null {
  if (spentWei + amountWei <= HOUR_CAP_WEI) return now;
  const window = sends
    .filter((s) => s.status !== "reverted" && s.status !== "dropped" && Date.parse(s.at) > now - HOUR)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const listed = window.reduce((t, s) => t + BigInt(s.amountWei), 0n);
  if (listed !== spentWei) return null;
  const need = spentWei + amountWei - HOUR_CAP_WEI;
  let freed = 0n;
  for (const s of window) {
    freed += BigInt(s.amountWei);
    if (freed >= need) return Date.parse(s.at) + HOUR;
  }
  return null;
}

export interface Refusal {
  code: string;
  stage?: string;
  detail: string;
}
export interface CapContext {
  amountWei?: bigint;
  spentThisHourWei?: bigint;
  freesAt?: number | null;
  now?: number;
}
export interface CapMessage {
  kind: "per_transfer" | "hourly" | "gas" | "view_only" | "notice" | "network" | "other";
  title: string;
  text: string;
}

const u = (v: bigint) => `${formatUsdc(v)} USDC`;

/** Transport failures (rate limits, timeouts, dropped connections) as the RPC client words them. */
const NETWORK = /Status: (429|5\d\d)|rate limit|exceeds defined limit|took too long|timed out|fetch failed|ECONNRESET|ETIMEDOUT|ENOTFOUND|socket hang up/i;
const NETWORK_MESSAGE: CapMessage = { kind: "network", title: "Arc network busy", text: "The Arc testnet network did not answer (it is busy or rate-limiting requests). Nothing was sent. Try again in a minute." };

export function capMessage(r: Refusal, ctx: CapContext = {}): CapMessage {
  if (r.code === "RPC" || NETWORK.test(r.detail)) return NETWORK_MESSAGE;
  const amount = ctx.amountWei;
  switch (r.code) {
    case "AMOUNT_CAP":
      return {
        kind: "per_transfer",
        title: "Over the per-transfer cap",
        text: `${amount !== undefined ? `This payment is ${u(amount)}. ` : ""}The desk signs at most ${u(MAX_TRANSFER_WEI)} per transfer. Pay in parts: each part is its own transfer of ${u(MAX_TRANSFER_WEI)} or less, with the same reference. Nothing was signed.`,
      };
    case "HOUR_CAP": {
      const spent = ctx.spentThisHourWei;
      const left = spent === undefined ? undefined : spent >= HOUR_CAP_WEI ? 0n : HOUR_CAP_WEI - spent;
      const now = ctx.now ?? Date.now();
      const when =
        ctx.freesAt === undefined || ctx.freesAt === null
          ? "Room frees up within the hour as earlier sends roll off."
          : `Room for this payment frees up in about ${Math.max(1, Math.ceil((ctx.freesAt - now) / 60_000))} min (${new Date(ctx.freesAt).toISOString().slice(11, 16)} UTC).`;
      return {
        kind: "hourly",
        title: "Hourly cap reached",
        text: `The desk sends at most ${u(HOUR_CAP_WEI)} per rolling hour${spent !== undefined ? ` and has sent ${formatUsdc(spent)} in the last hour, so ${u(left!)} left` : ""}.${amount !== undefined ? ` This payment needs ${u(amount)}.` : ""} ${when} Nothing was signed.`,
      };
    }
    case "INSUFFICIENT_FUNDS":
      return r.stage === "simulate"
        ? { kind: "gas", title: "Not enough left for the network fee", text: `${r.detail} Top up the desk at https://faucet.circle.com (Arc Testnet). Nothing was signed.` }
        : { kind: "gas", title: "Desk wallet too low: it must keep its gas reserve", text: `${r.detail.replace(/ Fund the desk.*$/, "")} The desk always keeps ${u(GAS_RESERVE_WEI)} back so it can pay for the next transfer. Top up at https://faucet.circle.com (Arc Testnet). Nothing was signed.` };
    case "ACK_REQUIRED":
      return { kind: "notice", title: "Confirm the testnet notice first", text: "Tick the box to confirm these are valueless testnet tokens, then pay again. Nothing was signed." };
    case "VIEW_ONLY":
      return { kind: "view_only", title: "View-only copy", text: "This copy holds no keys, so signing is off. Nothing was signed. Run the desk locally to pay from it." };
    default:
      return { kind: "other", title: `Payment refused (${r.code})`, text: r.detail };
  }
}
