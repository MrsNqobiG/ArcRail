/**
 * The one interface the desk uses for rand. Today only the simulator implements it (no real rand moves); a real partner
 * (Ozow, Peach, Stitch, a bank) can replace it by implementing the same methods. Amounts are rand cents as strings.
 */

export type FiatMethod = "instant_eft" | "card" | "bank_transfer";

export const METHOD_LABEL: Record<FiatMethod, string> = {
  instant_eft: "Instant EFT",
  card: "Card",
  bank_transfer: "Bank transfer (manual, with reference)",
};

export interface FiatCollection {
  id: string;
  method: FiatMethod;
  amountCents: string;
  reference: string;
  status: "pending" | "paid";
  createdAt: string;
  paidAt?: string;
  simulated: boolean;
}

export interface FiatPayout {
  id: string;
  amountCents: string;
  accountName: string;
  reference: string;
  status: "scheduled" | "paid";
  createdAt: string;
  valueDate: string; // business day the rand lands (SAST)
  paidAt?: string;
  simulated: boolean;
}

export interface FiatState {
  collections: FiatCollection[];
  payouts: FiatPayout[];
}

export interface DepositResult {
  matched: FiatCollection | null;
  reason?: string;
}

export interface FiatProvider {
  readonly name: string;
  readonly simulated: boolean;
  /** Start a customer payment. Instant EFT and card settle at once; a bank transfer waits for a deposit. */
  collect(req: { method: FiatMethod; amountCents: bigint; reference: string }, at: Date): FiatCollection;
  /** A deposit seen on the bank statement, matched to an open bank transfer by its reference. */
  deposit(d: { reference: string; amountCents: bigint }, at: Date): DepositResult;
  /** Schedule a rand payout to the merchant's bank: on valueDate if given (a business day), else the next business day (T+1). */
  schedulePayout(req: { amountCents: bigint; accountName: string; reference: string; valueDate?: string }, at: Date): FiatPayout;
  /** Payouts whose value date has arrived, marked paid; each is returned once. */
  releaseDue(now: Date): FiatPayout[];
  /** Plain JSON state for persisting in the books. */
  state(): FiatState;
}
