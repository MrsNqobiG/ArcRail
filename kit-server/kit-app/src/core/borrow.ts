/** Borrowing USDC against cirBTC: the rules, and how the kit's answers are read. Pure. */
import { HOUR_CAP_WEI, kitAmount, MAX_TRANSFER_WEI } from "../shared/desk.ts";
import { FEE_RESERVE_WEI } from "./payout.ts";

/**
 * The most cirBTC one loan may lock: 0.00003 (3,000 of its smallest units). Circle's quotes locked about
 * 0.00001 for a 0.5 USDC loan, so a 1 USDC loan needs about 0.00002 and this leaves room for a price move.
 * At the quoted price that is a little over 2 USDC of Bitcoin. This app's own choice, kept small on purpose.
 */
export const COLLATERAL_CAP_SATS = 3_000n;
/** The most cirBTC all open loans together may lock: two full loans' worth. Opening a loan is not otherwise rate-limited. */
export const TOTAL_COLLATERAL_CAP_SATS = 6_000n;

/** cirBTC decimal text as a whole number of its smallest units (8 decimals). null when it is not exactly that. */
export function sats(raw: string | null | undefined): bigint | null {
  const m = /^(\d+)(?:\.(\d{1,8}))?$/.exec((raw ?? "").trim());
  return m ? BigInt(m[1]!) * 100_000_000n + BigInt((m[2] ?? "").padEnd(8, "0")) : null;
}

type Review<T> = ({ ok: true } & T) | { ok: false; code: string; message: string };
const no = (code: string, message: string) => ({ ok: false as const, code, message });
const BAD_AMOUNT = "Enter an amount between 0.000001 and 1 USDC, with at most 6 decimals.";
const HOUR = "This would pass the 5 USDC per hour limit. Try a smaller amount or wait.";
const feeReserve = (feeWei: bigint) => (feeWei * 2n > FEE_RESERVE_WEI ? feeWei * 2n : FEE_RESERVE_WEI);

/** The kit's loan quote, reduced to what the rules need. */
export interface LoanQuote {
  /** cirBTC the kit will lock, as its decimal text. */
  collateral: string;
  band: string;
  healthFactor: number | null;
  ltv: number | null;
  /** The cirBTC price at which the loan can be sold off, in USDC. */
  liquidationPrice: string | null;
  feeWei: bigint | null;
}

export interface BorrowInput {
  market: string;
  /** Market ids from the kit's current list. */
  markets: readonly string[];
  amount: string;
  usdcWei: bigint | null;
  /** cirBTC in the wallet, in its smallest units. null when unreadable. */
  cirbtcSats: bigint | null;
  /** cirBTC already locked by open loans, in its smallest units. null when the loans could not be read. */
  lockedSats: bigint | null;
  /** Who signs. Only a smart-contract wallet ("sca") can do the combined step a loan needs; Circle refused a Circle-held plain wallet and a key wallet. */
  signer: "circle" | "key" | "sca";
  /** Absent on the first pass, before the kit has been asked. */
  quote?: LoanQuote;
}

/**
 * Opening a loan. The money borrowed comes into the wallet, so it is not counted against the hour limit;
 * the loan is capped at 1 USDC, its collateral at COLLATERAL_CAP_SATS and all open loans together at TOTAL_COLLATERAL_CAP_SATS. The kit chooses how much collateral
 * to lock, so the loan is refused unless the kit itself calls the result safe and every number is present.
 */
export function reviewBorrow(p: BorrowInput): Review<{ market: string; wei: bigint; kit: string; collateralSats: bigint | null }> {
  const market = p.markets.find((m) => m.toLowerCase() === p.market.trim().toLowerCase());
  if (!market) return no("BAD_MARKET", "Pick a market from the list.");
  let amt: { wei: bigint; kit: string };
  try {
    amt = kitAmount(p.amount);
  } catch {
    return no("BAD_AMOUNT", BAD_AMOUNT);
  }
  if (!p.quote) return { ok: true, market, wei: amt.wei, kit: amt.kit, collateralSats: null };
  const q = p.quote;
  const need = sats(q.collateral);
  if (need === null || need <= 0n || q.healthFactor === null || q.ltv === null || q.liquidationPrice === null || q.feeWei === null) {
    return no("QUOTE_INCOMPLETE", "Circle's quote for this loan was missing a number, so it cannot be checked. Try again.");
  }
  if (p.signer !== "sca") {
    return no("WALLET_CANNOT_BORROW", "Neither of this app's wallets can open a loan: Circle refused both when they were tried. Borrowing needs a smart-contract wallet at Circle, which has not been created.");
  }
  if (q.band !== "SAFE") return no("NOT_SAFE", "This loan would not start out safe, so it is refused. Try a smaller amount.");
  if (need > COLLATERAL_CAP_SATS) return no("COLLATERAL_CAP", "This loan would lock more than 0.00003 cirBTC, the limit for one loan.");
  if (p.lockedSats === null) return no("LOANS_UNKNOWN", "Your open loans could not be read, so a new one cannot be checked. Try again.");
  if (p.lockedSats + need > TOTAL_COLLATERAL_CAP_SATS) return no("TOTAL_COLLATERAL_CAP", "Your open loans would lock more than 0.00006 cirBTC in all, the limit. Repay or close one first.");
  if (p.cirbtcSats === null) return no("COLLATERAL_UNKNOWN", "Your cirBTC balance could not be read. Try again.");
  if (p.cirbtcSats < need) return no("NO_COLLATERAL", `You need ${q.collateral} cirBTC in your wallet to back this loan.`);
  if (p.usdcWei === null) return no("BALANCE_UNKNOWN", "Your balance could not be read. Try again.");
  if (p.usdcWei < feeReserve(q.feeWei)) return no("NOT_ENOUGH_FEE", "Not enough USDC in the wallet for the fees.");
  return { ok: true, market, wei: amt.wei, kit: amt.kit, collateralSats: need };
}

export interface LoanOwed {
  loanId: string;
  /** What is owed now. null when the kit did not say. */
  owedWei: bigint | null;
}

/** Paying part of a loan back. It is outgoing money, so it counts against the limits. */
export function reviewRepay(p: { loanId: string; loans: readonly LoanOwed[]; amount: string; balanceWei: bigint | null; hourSpentWei: bigint }): Review<{ loanId: string; wei: bigint; kit: string }> {
  const loan = p.loans.find((l) => l.loanId === p.loanId);
  if (!loan) return no("BAD_LOAN", "That is not one of your loans.");
  let amt: { wei: bigint; kit: string };
  try {
    amt = kitAmount(p.amount);
  } catch {
    return no("BAD_AMOUNT", BAD_AMOUNT);
  }
  if (loan.owedWei === null) return no("OWED_UNKNOWN", "What you owe on this loan could not be read. Try again.");
  if (amt.wei > loan.owedWei) return no("MORE_THAN_OWED", "That is more than you owe. To pay it all, close the loan instead.");
  if (p.balanceWei === null) return no("BALANCE_UNKNOWN", "Your balance could not be read, so nothing was paid. Try again.");
  if (p.balanceWei < amt.wei + FEE_RESERVE_WEI) return no("NOT_ENOUGH", "Not enough USDC. The amount plus a 0.05 USDC fee reserve must be in the wallet.");
  if (p.hourSpentWei + amt.wei > HOUR_CAP_WEI) return no("HOUR_CAP", HOUR);
  return { ok: true, loanId: loan.loanId, wei: amt.wei, kit: amt.kit };
}

/** Closing a loan pays back everything that is left and frees the cirBTC. The repayment counts against the limits. */
export function reviewClose(p: { loanId: string; loans: readonly LoanOwed[]; repaymentWei: bigint | null; balanceWei: bigint | null; hourSpentWei: bigint }): Review<{ loanId: string; wei: bigint }> {
  if (!p.loans.some((l) => l.loanId === p.loanId)) return no("BAD_LOAN", "That is not one of your loans.");
  if (p.repaymentWei === null) return no("OWED_UNKNOWN", "What it costs to close this loan could not be read. Try again.");
  if (p.repaymentWei > MAX_TRANSFER_WEI) return no("OVER_CAP", "Closing this loan needs more than 1 USDC, the limit for one action. Repay part of it first.");
  if (p.balanceWei === null) return no("BALANCE_UNKNOWN", "Your balance could not be read, so nothing was paid. Try again.");
  if (p.balanceWei < p.repaymentWei + FEE_RESERVE_WEI) return no("NOT_ENOUGH", "Not enough USDC. The repayment plus a 0.05 USDC fee reserve must be in the wallet.");
  if (p.hourSpentWei + p.repaymentWei > HOUR_CAP_WEI) return no("HOUR_CAP", HOUR);
  return { ok: true, loanId: p.loanId, wei: p.repaymentWei };
}

/** An open loan, as the rules need it. */
export interface OpenLoan extends LoanOwed {
  /** cirBTC locked by this loan, in its smallest units. null when the kit did not say. */
  collateralSats: bigint | null;
}

const satsText = (v: bigint) => (v / 100_000_000n).toString() + "." + (v % 100_000_000n).toString().padStart(8, "0");

/**
 * Borrowing more on an open loan. The whole loan stays at 1 USDC or less, the kit must call the result safe,
 * and any extra cirBTC it locks stays within the limit across all loans.
 */
export function reviewBorrowMore(p: { loanId: string; loans: readonly OpenLoan[]; amount: string; usdcWei: bigint | null; lockedSats: bigint | null; quote?: LoanQuote }): Review<{ loanId: string; wei: bigint; kit: string }> {
  const loan = p.loans.find((l) => l.loanId === p.loanId);
  if (!loan) return no("BAD_LOAN", "That is not one of your loans.");
  let amt: { wei: bigint; kit: string };
  try {
    amt = kitAmount(p.amount);
  } catch {
    return no("BAD_AMOUNT", BAD_AMOUNT);
  }
  if (loan.owedWei === null) return no("OWED_UNKNOWN", "What you owe on this loan could not be read. Try again.");
  if (loan.owedWei + amt.wei > MAX_TRANSFER_WEI) return no("OVER_CAP", "That would take this loan above 1 USDC, the limit for a loan.");
  if (!p.quote) return { ok: true, loanId: loan.loanId, wei: amt.wei, kit: amt.kit };
  const q = p.quote;
  const extra = sats(q.collateral);
  if (extra === null || q.healthFactor === null || q.ltv === null || q.liquidationPrice === null || q.feeWei === null) {
    return no("QUOTE_INCOMPLETE", "The quote for this was missing a number, so it cannot be checked. Try again.");
  }
  if (q.band !== "SAFE") return no("NOT_SAFE", "The loan would no longer be safe, so this is refused. Try a smaller amount.");
  if (p.lockedSats === null) return no("LOANS_UNKNOWN", "Your open loans could not be read, so this cannot be checked. Try again.");
  if (p.lockedSats + extra > TOTAL_COLLATERAL_CAP_SATS) return no("TOTAL_COLLATERAL_CAP", "Your loans would lock more than 0.00006 cirBTC in all, the limit.");
  if (p.usdcWei === null) return no("BALANCE_UNKNOWN", "Your balance could not be read. Try again.");
  if (p.usdcWei < feeReserve(q.feeWei)) return no("NOT_ENOUGH_FEE", "Not enough USDC in the wallet for the fees.");
  return { ok: true, loanId: loan.loanId, wei: amt.wei, kit: amt.kit };
}

/** Locking more cirBTC behind an open loan. Both cirBTC limits apply. */
export function reviewAddCollateral(p: { loanId: string; loans: readonly OpenLoan[]; amount: string; cirbtcSats: bigint | null; lockedSats: bigint | null; usdcWei: bigint | null }): Review<{ loanId: string; sats: bigint; kit: string }> {
  if (!p.loans.some((l) => l.loanId === p.loanId)) return no("BAD_LOAN", "That is not one of your loans.");
  const amount = sats(p.amount);
  if (amount === null || amount <= 0n) return no("BAD_AMOUNT", "Enter an amount of cirBTC, with at most 8 decimals.");
  if (amount > COLLATERAL_CAP_SATS) return no("COLLATERAL_CAP", "That is more than 0.00003 cirBTC, the limit for one action.");
  if (p.lockedSats === null) return no("LOANS_UNKNOWN", "Your open loans could not be read, so this cannot be checked. Try again.");
  if (p.lockedSats + amount > TOTAL_COLLATERAL_CAP_SATS) return no("TOTAL_COLLATERAL_CAP", "Your loans would lock more than 0.00006 cirBTC in all, the limit.");
  if (p.cirbtcSats === null) return no("COLLATERAL_UNKNOWN", "Your cirBTC balance could not be read. Try again.");
  if (p.cirbtcSats < amount) return no("NO_COLLATERAL", "You do not hold that much cirBTC.");
  if (p.usdcWei === null) return no("BALANCE_UNKNOWN", "Your balance could not be read. Try again.");
  if (p.usdcWei < FEE_RESERVE_WEI) return no("NOT_ENOUGH_FEE", "Not enough USDC in the wallet for the fees.");
  return { ok: true, loanId: p.loanId, sats: amount, kit: satsText(amount) };
}

/**
 * Taking cirBTC back out of an open loan. The kit may repay part of the loan to keep it safe: that repayment is
 * outgoing money, so it counts against the limits. Refused unless the kit calls the result safe.
 */
export function reviewWithdrawCollateral(p: {
  loanId: string;
  loans: readonly OpenLoan[];
  amount: string;
  balanceWei: bigint | null;
  hourSpentWei: bigint;
  quote?: { band: string; repaymentWei: bigint | null; feeWei: bigint | null };
}): Review<{ loanId: string; sats: bigint; kit: string; capWei: bigint }> {
  const loan = p.loans.find((l) => l.loanId === p.loanId);
  if (!loan) return no("BAD_LOAN", "That is not one of your loans.");
  const amount = sats(p.amount);
  if (amount === null || amount <= 0n) return no("BAD_AMOUNT", "Enter an amount of cirBTC, with at most 8 decimals.");
  if (loan.collateralSats === null) return no("COLLATERAL_UNKNOWN", "What this loan has locked could not be read. Try again.");
  if (amount > loan.collateralSats) return no("MORE_THAN_LOCKED", "That is more cirBTC than this loan has locked.");
  if (!p.quote) return { ok: true, loanId: loan.loanId, sats: amount, kit: satsText(amount), capWei: 0n };
  if (p.quote.repaymentWei === null || p.quote.feeWei === null) return no("QUOTE_INCOMPLETE", "The quote for this was missing a number, so it cannot be checked. Try again.");
  if (p.quote.band !== "SAFE") return no("NOT_SAFE", "The loan would no longer be safe, so this is refused. Try a smaller amount.");
  const repay = p.quote.repaymentWei;
  if (repay > MAX_TRANSFER_WEI) return no("OVER_CAP", "This would repay more than 1 USDC at once, the limit for one action.");
  if (p.balanceWei === null) return no("BALANCE_UNKNOWN", "Your balance could not be read. Try again.");
  if (p.balanceWei < repay + feeReserve(p.quote.feeWei)) return no("NOT_ENOUGH", "Not enough USDC for the repayment this needs and its fees.");
  if (p.hourSpentWei + repay > HOUR_CAP_WEI) return no("HOUR_CAP", HOUR);
  return { ok: true, loanId: loan.loanId, sats: amount, kit: satsText(amount), capWei: repay };
}

export type LoanOutcome =
  | { status: "done"; txHash: string }
  | { status: "failed"; reason: string }
  | { status: "checking"; reason: string; txHash?: string };

/** Done only when the kit confirmed it and gave a transaction. "Submitted" means it may still be in flight. */
export function classifyLoan(a: { kind: "result"; status: string; txHash?: string } | { kind: "thrown"; reason: string; refusedBeforeSending: boolean }): LoanOutcome {
  if (a.kind === "thrown") {
    return a.refusedBeforeSending ? { status: "failed", reason: a.reason } : { status: "checking", reason: "No clear answer from the network: " + a.reason };
  }
  if ((a.status === "confirmed" || a.status === "confirmed-details-unavailable") && a.txHash) return { status: "done", txHash: a.txHash };
  return { status: "checking", reason: "The loan action was handed to the network but is not confirmed yet.", ...(a.txHash ? { txHash: a.txHash } : {}) };
}
