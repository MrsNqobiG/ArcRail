/** Rules for the later additions: selling cirBTC, bridging out, delegates, the recovery withdrawal, loan warnings, the swap fee. Pure. */
import { isAddress } from "viem";
import { HOUR_CAP_WEI, kitAmount, MAX_TRANSFER_WEI } from "../shared/desk.ts";
import { sats } from "./borrow.ts";
import { quoteAmount } from "./bridge.ts";
import { decimalToWei } from "./rates.ts";
import { SWAP_FEE_RESERVE_WEI } from "./swap.ts";

type Review<T> = ({ ok: true } & T) | { ok: false; code: string; message: string };
const no = (code: string, message: string) => ({ ok: false as const, code, message });
const HOUR = "This would pass the 5 USDC per hour limit. Try a smaller amount or wait.";
const ARC = "Arc_Testnet";

export interface SellInput {
  /** cirBTC to sell, as text with up to 8 decimals. */
  amount: string;
  cirbtcSats: bigint | null;
  usdcWei: bigint | null;
  hourSpentWei: bigint;
  /** USDC the kit's quote expects back. null before a quote, or when the kit gave none. */
  quotedOutWei: bigint | null;
  /** The cirBTC's dollar value at the kit's price. null when there is no price. */
  priceValueWei: bigint | null;
}

/**
 * Selling cirBTC for USDC. What it counts against the limits is the larger of its price value and the USDC the
 * quote expects; if neither is known it is refused. cirBTC has 8 decimals, so the amount is never rounded.
 */
export function reviewSellCirbtc(p: SellInput): Review<{ sats: bigint; kit: string; capWei: bigint }> {
  const amount = sats(p.amount);
  if (amount === null || amount <= 0n) return no("BAD_AMOUNT", "Enter an amount of cirBTC, with at most 8 decimals.");
  if (p.cirbtcSats === null || p.usdcWei === null) return no("BALANCE_UNKNOWN", "Your balance could not be read, so nothing was swapped. Try again.");
  if (p.cirbtcSats < amount) return no("NOT_ENOUGH", "Not enough cirBTC.");
  if (p.usdcWei < SWAP_FEE_RESERVE_WEI) return no("NOT_ENOUGH_FEE", "Not enough USDC for the fees. At least 0.20 USDC must be in the wallet.");
  if (p.quotedOutWei === null && p.priceValueWei === null) return no("VALUE_UNKNOWN", "What this cirBTC is worth could not be worked out, so it cannot be checked against your limits.");
  const capWei = (p.quotedOutWei ?? 0n) > (p.priceValueWei ?? 0n) ? p.quotedOutWei! : p.priceValueWei!;
  if (capWei > MAX_TRANSFER_WEI) return no("OVER_CAP", "That is worth more than 1 USDC, the limit for one action.");
  if (p.hourSpentWei + capWei > HOUR_CAP_WEI) return no("HOUR_CAP", HOUR);
  return { ok: true, sats: amount, kit: `${amount / 100_000_000n}.${(amount % 100_000_000n).toString().padStart(8, "0")}`, capWei };
}

const CIRCLE_CHAINS: Record<string, string> = {
  "ARC-TESTNET": "Arc_Testnet",
  "ETH-SEPOLIA": "Ethereum_Sepolia",
  "BASE-SEPOLIA": "Base_Sepolia",
  "ARB-SEPOLIA": "Arbitrum_Sepolia",
  "OP-SEPOLIA": "Optimism_Sepolia",
  "AVAX-FUJI": "Avalanche_Fuji",
  "MATIC-AMOY": "Polygon_Amoy_Testnet",
  "UNI-SEPOLIA": "Unichain_Sepolia",
};
/** Circle's names for the chains a wallet exists on, as the kit's chain names. Unrecognised ones are dropped. */
export function walletChains(circleNames: readonly string[]): string[] {
  return circleNames.map((n) => CIRCLE_CHAINS[n]).filter((n): n is string => Boolean(n)).sort();
}

/**
 * Bridging USDC out of Arc to this wallet's own address on another chain. Capped like every outgoing action.
 * Only chains where this wallet exists are allowed, so the money never lands where the app cannot move it.
 */
export function reviewBridgeOut(p: { chain: string; walletOn: readonly string[]; amount: string; balanceWei: bigint | null; hourSpentWei: bigint }): Review<{ to: string; wei: bigint; kit: string }> {
  if (p.chain === ARC || !/^[A-Za-z0-9_]+$/.test(p.chain)) return no("BAD_CHAIN", "Pick a chain from the list.");
  if (!p.walletOn.includes(p.chain)) return no("NO_WALLET_THERE", "Your wallet is not switched on for that chain at Circle, so money sent there could not be moved again.");
  let amt: { wei: bigint; kit: string };
  try {
    amt = kitAmount(p.amount);
  } catch {
    return no("BAD_AMOUNT", "Enter an amount between 0.000001 and 1 USDC, with at most 6 decimals.");
  }
  if (p.balanceWei === null) return no("BALANCE_UNKNOWN", "Your balance could not be read, so nothing was sent. Try again.");
  if (p.balanceWei < amt.wei + SWAP_FEE_RESERVE_WEI) return no("NOT_ENOUGH", "Not enough USDC. The amount plus a 0.20 USDC fee reserve must be in the wallet.");
  if (p.hourSpentWei + amt.wei > HOUR_CAP_WEI) return no("HOUR_CAP", HOUR);
  return { ok: true, to: p.chain, wei: amt.wei, kit: amt.kit };
}

/** The most Circle may take for the fast route of a cross-chain vault deposit: a tenth of the amount, as a whole number of millionths of a USDC (the form the kit takes). */
export function maxFeeFor(wei: bigint): string {
  return (wei / 10n ** 12n / 10n).toString();
}

const ORDER = ["LIQUIDATABLE", "IMMINENT", "URGENT", "WARN"];
/** Loans that need attention, worst first. A loan whose health is unknown is listed too: unknown is never treated as safe. */
export function loanWarnings<T extends { loanId: string; band: string | null }>(loans: readonly T[]): (T & { urgent: boolean })[] {
  const rank = (b: string | null) => (b === null || !ORDER.includes(b) ? ORDER.length : ORDER.indexOf(b));
  return loans
    .filter((l) => l.band !== "SAFE")
    .map((l) => ({ ...l, urgent: l.band === "LIQUIDATABLE" || l.band === "IMMINENT" || l.band === "URGENT" }))
    .sort((a, b) => rank(a.band) - rank(b.band));
}

/** The key in the loan wallet file. null unless the file holds a proper 32-byte hex key. */
export function parseLoanKey(text: string): `0x${string}` | null {
  try {
    const key = (JSON.parse(text) as { key?: unknown } | null)?.key;
    return typeof key === "string" && /^0x[0-9a-fA-F]{64}$/.test(key) ? (key as `0x${string}`) : null;
  } catch {
    return null;
  }
}

/** The address in the smart-contract loan wallet file. null unless it is a proper, non-zero address. */
export function parseLoanAddress(text: string): `0x${string}` | null {
  try {
    const a = (JSON.parse(text) as { address?: unknown } | null)?.address;
    return typeof a === "string" && isAddress(a, { strict: false }) && !/^0x0{40}$/.test(a) ? (a as `0x${string}`) : null;
  } catch {
    return null;
  }
}

/**
 * Where the loan wallet's address comes from. A hosted copy loses its saved files when it sleeps, so the owner can
 * give the address (it is not a secret) as the setting KIT_LOAN_SCA. A setting that is present but not a proper
 * address means no loan wallet: it never falls back silently to another one.
 */
export function loanAddressFrom(setting: string | undefined, fileText: string | null): `0x${string}` | null {
  const s = (setting ?? "").trim();
  if (s) return parseLoanAddress(JSON.stringify({ address: s }));
  return fileText === null ? null : parseLoanAddress(fileText);
}

/**
 * Picks the loan wallet out of the wallets in the main wallet's own wallet set at Circle: a live smart-contract
 * wallet on Arc testnet. If there are several, the oldest, so the answer never changes once one exists.
 */
export function pickLoanSca(wallets: readonly { address?: string; blockchain?: string; accountType?: string; state?: string; createDate?: string }[]): `0x${string}` | null {
  const found = wallets
    .filter((w) => w.blockchain === "ARC-TESTNET" && w.accountType === "SCA" && w.state === "LIVE")
    .sort((x, y) => String(x.createDate ?? "").localeCompare(String(y.createDate ?? "")))[0];
  return found ? parseLoanAddress(JSON.stringify({ address: found.address ?? "" })) : null;
}

/** An address that may be allowed to spend from the shared balance. */
export function reviewDelegate(p: { address: string; self: string }): Review<{ address: `0x${string}` }> {
  const a = p.address.trim();
  if (!isAddress(a, { strict: false })) return no("BAD_ADDRESS", "That is not a wallet address.");
  if (/^0x0{40}$/.test(a)) return no("ZERO_ADDRESS", "The zero address cannot be a delegate.");
  if (a.toLowerCase() === p.self.toLowerCase()) return no("SELF", "That is your own wallet. It can already spend.");
  return { ok: true, address: a as `0x${string}` };
}

/** Starting the 7-day recovery withdrawal. It can only ask for confirmed money that is in the shared balance. */
export function reviewRecoveryStart(p: { amount: string; confirmedWei: bigint | null }): Review<{ wei: bigint; kit: string }> {
  let kit: string;
  try {
    kit = quoteAmount(p.amount);
  } catch {
    return no("BAD_AMOUNT", "Enter an amount up to 100 USDC, with at most 6 decimals.");
  }
  const wei = decimalToWei(kit)!;
  if (p.confirmedWei === null) return no("SHARED_UNKNOWN", "Your shared balance could not be read. Try again.");
  if (wei > p.confirmedWei) return no("MORE_THAN_HELD", "That is more than the confirmed money in your shared balance.");
  return { ok: true, wei, kit };
}

/**
 * The ArcRail fee on swaps. Off unless the owner has set both a fee address and a rate of 1 to 100 basis points
 * (0.01% to 1%) in the app's settings. With anything missing or wrong, no fee field is sent at all.
 */
export function swapFee(env: Record<string, string | undefined>): { recipientAddress: string; bps: number } | null {
  const address = env.ARCRAIL_FEE_ADDRESS?.trim() ?? "";
  const raw = env.ARCRAIL_SWAP_FEE_BPS?.trim() ?? "";
  if (!isAddress(address, { strict: false }) || /^0x0{40}$/.test(address) || !/^\d{1,3}$/.test(raw)) return null;
  const bps = Number(raw);
  return bps >= 1 && bps <= 100 ? { recipientAddress: address, bps } : null;
}
