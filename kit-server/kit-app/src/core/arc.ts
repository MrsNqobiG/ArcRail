/**
 * "More on Arc": the ready-made Arc contracts this app shows or uses, and the parts that wait for the owner's
 * go-ahead. Pure data and small checks. Addresses are from Arc's own contract address list (testnet).
 */
import { ORACLE_FEEDS } from "./oracle.ts";
import { MEMO_CONTRACT } from "../shared/desk.ts";
import { BATCH_CONTRACT } from "./batch.ts";

export interface ArcContract {
  name: string;
  address: `0x${string}`;
  use: string;
  /** pays: the app sends money through it. reads: the app only reads it. shown: listed, not used yet. */
  how: "pays" | "reads" | "shown";
}

import { AGENT_IDENTITY, AGENT_JOBS } from "./calls.ts";
export { AGENT_IDENTITY };

export const ARC_CONTRACTS: readonly ArcContract[] = [
  { name: "Batch payments", address: BATCH_CONTRACT, use: "Pays several bills in one transaction: all of them or none.", how: "pays" },
  { name: "Payment references (Memo)", address: MEMO_CONTRACT as `0x${string}`, use: "Customers attach your invoice reference to a payment. The app reads it to match money in.", how: "reads" },
  { name: "AI agent identity register", address: AGENT_IDENTITY, use: "Where AI agents are registered on Arc. The app registers your agent here and can look any agent up.", how: "reads" },
  { name: "AI agent reputation", address: "0x8004B663056A597Dffe9eCcC1965A193B7388713", use: "Feedback left about agents. Listed for reference; the app does not write to it.", how: "shown" },
  { name: "AI agent validation", address: "0x8004Cb1BF31DAf7788923b405b754f57acEB4272", use: "Independent checks of an agent's work. Listed for reference; the app does not write to it.", how: "shown" },
  { name: "Price feed: USDC in dollars (RedStone)", address: ORACLE_FEEDS[0].address, use: "An independent price for USDC. The app reads it to check the prices it shows.", how: "reads" },
  { name: "Price feed: EURC in dollars (RedStone)", address: ORACLE_FEEDS[1].address, use: "An independent price for euros on Arc. The app reads it to check every FX price against it.", how: "reads" },
  { name: "AI agent jobs (escrow)", address: AGENT_JOBS, use: "Holds a job's pay until you accept the work. The app locks the pay here and releases it when you accept.", how: "pays" },
];

/** A whole, non-negative agent number, or null. */
export function agentNumber(text: string): bigint | null {
  const t = text.trim();
  return /^\d{1,30}$/.test(t) ? BigInt(t) : null;
}

/** The owner's own Arc node address from the settings, used only when it is a proper https address. */
export function ownNode(value: string | undefined): string | null {
  const t = (value ?? "").trim();
  try {
    const u = new URL(t);
    return u.protocol === "https:" && u.hostname.includes(".") ? t : null;
  } catch {
    return null;
  }
}

/** Parts of "More on Arc" that cannot be switched on yet, and what each waits for. */
export const WAITING: readonly { title: string; what: string; needs: string }[] = [
  { title: "Sell to AI agents", what: "Charge AI agents small USDC amounts each time they use your own service or data.", needs: "A public web address for this app, which comes only after sign-in exists. It runs on this computer only for now." },
  { title: "Private payments", what: "Payments where the amount and the parties are hidden from the public.", needs: "Arc has not shipped this yet. Nothing here pretends otherwise." },
];
