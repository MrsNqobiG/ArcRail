/** Putting idle USDC in a vault and taking it out again: the rules, and how the kit's answers are read. Pure. */
import { HOUR_CAP_WEI, kitAmount } from "../shared/desk.ts";
import { quoteAmount } from "./bridge.ts";
import { decimalToWei } from "./rates.ts";

/**
 * Held back in USDC for a vault action's fees. The kit quoted about 0.22 USDC for one deposit on Arc testnet
 * (an approval and the deposit), far above the pay-out reserve.
 */
export const EARN_FEE_RESERVE_WEI = 500_000_000_000_000_000n;

export interface VaultInfo {
  address: string;
  name: string;
  protocol: string;
  /** Yearly rate as a fraction (0.042 is 4.2%). null when the kit gave none. */
  apy: number | null;
}

/** The parts of the kit's vault list this app reads. */
export interface KitVault {
  vaultAddress: string;
  name: string;
  asset: string;
  status: string;
  currentApy?: number | null;
  protocol?: string;
}

/** Vaults a merchant can use: active, USDC, best rate first. */
export function pickVaults(list: readonly KitVault[]): VaultInfo[] {
  return list
    .filter((v) => v.status === "active" && v.asset === "USDC")
    .map((v) => ({ address: v.vaultAddress, name: v.name, protocol: v.protocol ?? "", apy: typeof v.currentApy === "number" ? v.currentApy : null }))
    .sort((a, b) => (b.apy ?? -1) - (a.apy ?? -1));
}

/**
 * Earn and borrow quotes give each network fee as a whole number of wei (not decimal text like bridge quotes).
 * Returns the total, or null when any part is missing or not a whole number, so an unknown fee is never zero.
 */
export function weiFees(gasFees: readonly { fees: { fee: string } | null }[] | undefined): bigint | null {
  if (!gasFees) return null;
  let total = 0n;
  for (const g of gasFees) {
    if (!g.fees || !/^\d+$/.test(g.fees.fee)) return null;
    total += BigInt(g.fees.fee);
  }
  return total;
}

type Review<T> = ({ ok: true } & T) | { ok: false; code: string; message: string };
const no = (code: string, message: string) => ({ ok: false as const, code, message });
const known = (vault: string, vaults: readonly string[]) => vaults.find((v) => v.toLowerCase() === vault.trim().toLowerCase());
const reserveFor = (feeWei: bigint | null | undefined) => {
  const twice = (feeWei ?? 0n) * 2n;
  return twice > EARN_FEE_RESERVE_WEI ? twice : EARN_FEE_RESERVE_WEI;
};

/** A deposit into a vault. It counts against the limits like any other outgoing money. */
export function reviewEarnDeposit(p: {
  vault: string;
  /** Vault addresses from the kit's current list. The screen never supplies a vault the kit did not list. */
  vaults: readonly string[];
  amount: string;
  balanceWei: bigint | null;
  hourSpentWei: bigint;
  feeWei?: bigint | null;
}): Review<{ vault: string; wei: bigint; kit: string }> {
  const vault = known(p.vault, p.vaults);
  if (!vault) return no("BAD_VAULT", "Pick a vault from the list.");
  let amt: { wei: bigint; kit: string };
  try {
    amt = kitAmount(p.amount);
  } catch {
    return no("BAD_AMOUNT", "Enter an amount between 0.000001 and 1 USDC, with at most 6 decimals.");
  }
  if (p.balanceWei === null) return no("BALANCE_UNKNOWN", "Your balance could not be read, so nothing was moved. Try again.");
  if (p.balanceWei < amt.wei + reserveFor(p.feeWei)) {
    return no("NOT_ENOUGH", "Not enough USDC. The amount plus a fee reserve of at least 0.50 USDC must be in the wallet.");
  }
  if (p.hourSpentWei + amt.wei > HOUR_CAP_WEI) return no("HOUR_CAP", "This would pass the 5 USDC per hour limit. Try a smaller amount or wait.");
  return { ok: true, vault, wei: amt.wei, kit: amt.kit };
}

/** Taking money out of a vault. Money coming back does not count against the limits. */
export function reviewEarnWithdraw(p: {
  vault: string;
  vaults: readonly string[];
  amount: string;
  /** What is in the vault. null when it could not be read. */
  positionWei: bigint | null;
  balanceWei: bigint | null;
  feeWei?: bigint | null;
}): Review<{ vault: string; wei: bigint; kit: string }> {
  const vault = known(p.vault, p.vaults);
  if (!vault) return no("BAD_VAULT", "Pick a vault from the list.");
  let kit: string;
  try {
    kit = quoteAmount(p.amount);
  } catch {
    return no("BAD_AMOUNT", "Enter an amount up to 100 USDC, with at most 6 decimals.");
  }
  const wei = decimalToWei(kit)!;
  if (p.positionWei === null) return no("POSITION_UNKNOWN", "What you hold in this vault could not be read. Try again.");
  if (wei > p.positionWei) return no("MORE_THAN_POSITION", "That is more than you hold in this vault.");
  if (p.balanceWei === null) return no("BALANCE_UNKNOWN", "Your balance could not be read, so nothing was moved. Try again.");
  if (p.balanceWei < reserveFor(p.feeWei)) return no("NOT_ENOUGH_FEE", "Not enough USDC for the fees. At least 0.50 USDC must be in the wallet.");
  return { ok: true, vault, wei, kit };
}

/**
 * What is held in a vault, from the kit's answer. The kit throws EARN_INVALID_INPUT for a wallet that has never
 * used the vault: only that reads as zero. Every other failure is unknown.
 */
export function positionWei(a: { kind: "ok"; balance: string } | { kind: "error"; name?: string }): bigint | null {
  if (a.kind === "error") return a.name === "EARN_INVALID_INPUT" ? 0n : null;
  return decimalToWei(a.balance);
}
