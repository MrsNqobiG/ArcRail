/** Pure rules for Treasury kit actions: amounts, caps and the allowed requests. No network, no keys. */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { HOUR_CAP_WEI, MAX_TRANSFER_WEI, MIN_TRANSFER_WEI } from "../arcrail/policy.ts";
import { MICRO, usdc } from "./money.ts";

export const KIT_DOCS = {
  appKit: "https://docs.arc.io/app-kit",
  swap: "https://docs.arc.io/app-kit/swap.md",
  bridge: "https://docs.arc.io/app-kit/bridge.md",
  unified: "https://docs.arc.io/app-kit/unified-balance.md",
  gatewayChains: "https://developers.circle.com/gateway/references/supported-blockchains",
  stablefx: "https://developers.circle.com/stablefx",
};

export const BRIDGE_DESTINATIONS = ["Base_Sepolia", "Ethereum_Sepolia", "Arbitrum_Sepolia"] as const;
export type BridgeDestination = (typeof BRIDGE_DESTINATIONS)[number];
export const SWAP_TOKENS = ["USDC", "EURC"] as const;
export type SwapToken = (typeof SWAP_TOKENS)[number];

/** A user amount as bigint wei (for caps) and the 6-dp decimal string the kits take. Same caps as the engine. */
export function kitAmount(raw: string): { wei: bigint; kit: string } {
  if (!/^\d+(\.\d{1,6})?$/.test(raw.trim())) throw new Error(`Not an amount with at most 6 decimals: ${raw}`);
  const wei = usdc(raw);
  if (wei < MIN_TRANSFER_WEI) throw new Error("Amount must be at least 0.000001");
  if (wei > MAX_TRANSFER_WEI) throw new Error("Amount is above the per-transfer cap");
  const micro = wei / MICRO;
  return { wei, kit: `${micro / 1_000_000n}.${(micro % 1_000_000n).toString().padStart(6, "0")}` };
}

/** Where the spent-this-hour ledger lives. It must outlive the process, or a restart resets the cap. */
export interface Ledger { read(): string; write(s: string): void }

/** The ledger as a JSON file (atomic replace). A missing file is an empty ledger. */
export function fileLedger(path: string): Ledger {
  return {
    read: () => (existsSync(path) ? readFileSync(path, "utf8") : "[]"),
    write: (s) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(`${path}.tmp`, s); renameSync(`${path}.tmp`, path); },
  };
}

/** Rolling one-hour cap across all kit actions (the engine's hourly cap, applied to the kit wallet), persisted. */
export class HourWindow {
  private readonly ledger: Ledger;
  private readonly cap: bigint;
  constructor(ledger: Ledger, cap: bigint = HOUR_CAP_WEI) { this.ledger = ledger; this.cap = cap; }
  private entries(now: number): { at: number; wei: string }[] {
    let all: unknown;
    try { all = JSON.parse(this.ledger.read()); } catch { throw new Error("Kit spend ledger is unreadable; refusing rather than resetting the hourly cap"); }
    if (!Array.isArray(all)) throw new Error("Kit spend ledger is unreadable; refusing rather than resetting the hourly cap");
    return (all as { at: number; wei: string }[]).filter((s) => now - s.at < 3600_000);
  }
  spent(now = Date.now()): bigint { return this.entries(now).reduce((t, s) => t + BigInt(s.wei), 0n); }
  /** Reserve `wei` against the cap before the action runs. A failed action still counts (conservative). */
  take(wei: bigint, now = Date.now()) {
    const live = this.entries(now);
    if (live.reduce((t, s) => t + BigInt(s.wei), 0n) + wei > this.cap) throw new Error("Kit actions would pass the hourly cap");
    this.ledger.write(JSON.stringify([...live, { at: now, wei: wei.toString() }]));
  }
}

/** Who signs kit actions. Circle developer-controlled wallet first; ARC_KIT_KEY only when Circle isn't set up for kits. */
export type KitSigner =
  | { mode: "circle"; apiKey: string; entitySecret: string; address: string }
  | { mode: "key"; key: string }
  | { mode: "none"; reason: string }
  | { mode: "broken"; problems: string[] };
export const KIT_ENV = { apiKey: "CIRCLE_API_KEY", entitySecret: "CIRCLE_ENTITY_SECRET", address: "CIRCLE_KIT_ADDRESS", key: "ARC_KIT_KEY" } as const;

export function kitSigner(env: Record<string, string | undefined>): KitSigner {
  const v = (n: string) => env[n]?.trim() ?? "";
  const problems: string[] = [];
  if (v(KIT_ENV.address)) {
    // CIRCLE_KIT_ADDRESS opts kit signing into Circle: everything else Circle needs must then be right.
    for (const n of [KIT_ENV.apiKey, KIT_ENV.entitySecret]) if (!v(n)) problems.push(`${n} is missing`);
    if (v(KIT_ENV.entitySecret) && !/^[0-9a-fA-F]{64}$/.test(v(KIT_ENV.entitySecret))) problems.push(`${KIT_ENV.entitySecret} is not a 64-character hex entity secret`);
    if (!/^0x[0-9a-fA-F]{40}$/.test(v(KIT_ENV.address))) problems.push(`${KIT_ENV.address} is not a 0x address`);
    return problems.length ? { mode: "broken", problems } : { mode: "circle", apiKey: v(KIT_ENV.apiKey), entitySecret: v(KIT_ENV.entitySecret), address: v(KIT_ENV.address) };
  }
  if (v(KIT_ENV.key)) return /^0x[0-9a-fA-F]{64}$/.test(v(KIT_ENV.key)) ? { mode: "key", key: v(KIT_ENV.key) } : { mode: "broken", problems: [`${KIT_ENV.key} is not a 32-byte hex private key`] };
  return { mode: "none", reason: `Set ${KIT_ENV.address} (a Circle developer-controlled wallet on ARC-TESTNET, with ${KIT_ENV.apiKey} and ${KIT_ENV.entitySecret}), or ${KIT_ENV.key} as a fallback.` };
}

/** Amounts tried, smallest first, to find the smallest swap the testnet pools will route. Never above the cap. */
export const SWAP_LADDER = ["0.001", "0.01", "0.1", "1"] as const;
export function swapFloor(results: [string, boolean][]): { min: string | null; aboveCap: boolean } {
  const ok = results.find(([, routed]) => routed);
  return ok ? { min: ok[0], aboveCap: false } : { min: null, aboveCap: true };
}

export type KitRequest =
  | { op: "swap"; tokenIn: SwapToken; tokenOut: SwapToken; amount: string; execute: boolean }
  | { op: "bridge"; to: BridgeDestination; amount: string; execute: boolean }
  | { op: "deposit"; amount: string; execute: boolean };

export function parseKitRequest(b: Record<string, unknown>): KitRequest {
  const amount = String(b.amount ?? "");
  const execute = b.execute === true;
  if (b.op === "swap") {
    const tokenIn = String(b.tokenIn), tokenOut = String(b.tokenOut);
    if (!SWAP_TOKENS.includes(tokenIn as SwapToken) || !SWAP_TOKENS.includes(tokenOut as SwapToken) || tokenIn === tokenOut) throw new Error("Swap pair must be USDC to EURC or EURC to USDC");
    return { op: "swap", tokenIn: tokenIn as SwapToken, tokenOut: tokenOut as SwapToken, amount, execute };
  }
  if (b.op === "bridge") {
    const to = String(b.to);
    if (!BRIDGE_DESTINATIONS.includes(to as BridgeDestination)) throw new Error(`Bridge destination must be one of ${BRIDGE_DESTINATIONS.join(", ")}`);
    return { op: "bridge", to: to as BridgeDestination, amount, execute };
  }
  if (b.op === "deposit") return { op: "deposit", amount, execute };
  throw new Error(`Unknown kit action ${String(b.op)}`);
}
