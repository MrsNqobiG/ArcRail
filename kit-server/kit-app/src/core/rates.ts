/** Dollar values from the kit's prices. Whole-number maths only; an unknown price stays unknown. Browser-safe. */
const ONE = 10n ** 18n;

/** "1.0872336732" -> the price scaled by 10^18. null when it is not a plain positive number. */
function price(raw: string | null | undefined): bigint | null {
  const m = /^(\d+)(?:\.(\d+))?$/.exec((raw ?? "").trim());
  if (!m) return null;
  const scaled = BigInt(m[1]!) * ONE + BigInt((m[2] ?? "").slice(0, 18).padEnd(18, "0"));
  return scaled > 0n ? scaled : null;
}

/** The kit's decimal text (up to 18 decimals, e.g. a fee of "0.0515446832") as wei. null when it is not a plain number. */
export function decimalToWei(raw: string | null | undefined): bigint | null {
  const m = /^(\d+)(?:\.(\d+))?$/.exec((raw ?? "").trim());
  if (!m) return null;
  // Digits past 18 decimals round up: a fee is never understated.
  const extra = (m[2] ?? "").slice(18).replace(/0/g, "") ? 1n : 0n;
  return BigInt(m[1]!) * ONE + BigInt((m[2] ?? "").slice(0, 18).padEnd(18, "0")) + extra;
}

/** Wei as exact decimal text ("0.22335924"), for showing a fee the kit gave in wei. */
export function weiToDecimal(wei: bigint): string {
  const frac = (wei % ONE).toString().padStart(18, "0").replace(/0+$/, "");
  return frac ? `${wei / ONE}.${frac}` : (wei / ONE).toString();
}

/** The dollar value of `wei` (18 decimals) at `priceUSD`, rounded down. For showing. */
export function usdValue(wei: bigint, priceUSD: string | null | undefined): bigint | null {
  const p = price(priceUSD);
  return p === null ? null : (wei * p) / ONE;
}

/** The same, rounded up. For limits, so rounding can never let an action past a cap. */
export function usdValueUp(wei: bigint, priceUSD: string | null | undefined): bigint | null {
  const p = price(priceUSD);
  return p === null ? null : (wei * p + ONE - 1n) / ONE;
}
