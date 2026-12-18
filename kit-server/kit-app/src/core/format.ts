/** Money for the screen. Browser-safe: no Node modules. Wei in, never floats. */
const ONE = 10n ** 18n;
const MICRO = 10n ** 12n;

/** "1500000000000000000" -> "1.50". At least 2 decimals, up to 6 when the amount needs them. Unknown stays unknown. */
export function showUsdc(wei: string | null | undefined): string {
  if (wei === null || wei === undefined) return "unknown";
  const v = BigInt(wei);
  const neg = v < 0n;
  const abs = neg ? -v : v;
  const whole = (abs / ONE).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  let frac = ((abs % ONE) / MICRO).toString().padStart(6, "0").replace(/0+$/, "");
  if (frac.length < 2) frac = frac.padEnd(2, "0");
  return `${neg ? "-" : ""}${whole}.${frac}`;
}

/** Dollars for the screen: "$1,234.56", rounded down to cents. Unknown stays unknown. */
export function showUsd(wei: string | null | undefined): string {
  if (wei === null || wei === undefined) return "unknown";
  const cents = BigInt(wei) / 10n ** 16n;
  const whole = (cents / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `$${whole}.${(cents % 100n).toString().padStart(2, "0")}`;
}

/** A fee as the kit wrote it, shortened to 6 decimals (or 3 significant digits when smaller). Never rounded to zero. */
export function showFee(amount: string): string {
  const [whole = "0", frac = ""] = amount.split(".");
  const kept = frac.slice(0, Math.max(6, frac.search(/[1-9]/) + 3)).replace(/0+$/, "");
  return kept ? `${whole}.${kept}` : whole;
}

/** Fee lines for a check card. A fee the kit could not estimate reads "unknown", never 0. */
export const feeRows = (fees: readonly { label: string; token: string; amount: string | null }[]) =>
  fees.map((f) => [f.label, f.amount === null ? "unknown" : `${showFee(f.amount)} ${f.token}`] as const);

/** "Base_Sepolia" -> "Base Sepolia". */
export const chainName = (id: string) => id.replaceAll("_", " ");

export const shortAddress =(a: string) => (a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a);

/** A yearly rate as a percentage: 0.042 -> "4.20%". Unknown stays unknown. */
export const showApy = (apy: number | null | undefined) => (typeof apy === "number" && Number.isFinite(apy) ? `${(apy * 100).toFixed(2)}%` : "unknown");

const BANDS: Record<string, string> = {
  SAFE: "Safe",
  WARN: "Getting close",
  URGENT: "At risk",
  IMMINENT: "About to be sold off",
  LIQUIDATABLE: "Can be sold off now",
};
/** The kit's health band in plain words. Anything unrecognised is unknown, never safe. */
export const healthWords = (band: string | null | undefined) => BANDS[band ?? ""] ?? "unknown";

/** Plain names for the less common money actions. */
export const KIND: Record<string, string> = {
  "fx-trade": "StableFX trade (USDC and EURC)",
  refund: "Refund to a customer",
  "contract-make": "Contract put on Arc",
  "contract-step": "Contract step",
  "contract-bet": "Stake in your market",
  "agent-register": "Agent registered",
  "job-create": "Agent job created",
  "job-budget": "Agent named its price",
  "job-fund": "Pay locked for an agent job",
  "job-submit": "Agent handed in its work",
  "job-complete": "Agent job accepted and paid",
  "bill-pay": "Bill paid",
  "bill-batch": "Bills paid together",
  "deposit-from": "Into shared balance from another chain",
  "deposit-for": "Into someone else's shared balance",
  "earn-from": "Into a vault from another chain",
  rewards: "Collect vault rewards",
  delegate: "Change a delegate",
  recovery: "Recovery withdrawal",
  "bridge-out": "Bridge out of Arc",
  "loan-fund": "Fund the loan wallet",
  "loan-buy": "Buy cirBTC",
  "loan-sweep": "Send back to your main wallet",
  "loan-more": "Borrow more",
  "loan-add": "Add collateral",
  "loan-take": "Take collateral back",
};

/** cirBTC has 8 decimals; amounts arrive as whole units ("sats") in a string. Unknown stays unknown. */
export function showCirbtc(sats: string | null | undefined): string {
  if (sats === null || sats === undefined) return "unknown";
  const v = BigInt(sats);
  return `${v / 100_000_000n}.${(v % 100_000_000n).toString().padStart(8, "0")}`;
}
