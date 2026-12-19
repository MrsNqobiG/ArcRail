/**
 * Demo FX between rand cents and USDC wei (18 decimals), all bigint. The rate is a labelled DEMO rate (rand per USD),
 * not a market quote. Rand -> USDC floors to the micro-USDC; USDC -> rand rounds half-up to the cent.
 */

const MICRO_WEI = 10n ** 12n; // 1 micro-USDC in wei

/** "18.10" -> 18_100_000 (rand per USD, to 6 decimals). */
export function rateMicro(rate: string): bigint {
  const m = /^(\d+)(?:\.(\d{1,6}))?$/.exec(rate.trim());
  if (!m) throw new Error(`Bad FX rate "${rate}"`);
  const v = BigInt(m[1]!) * 1_000_000n + BigInt((m[2] ?? "").padEnd(6, "0"));
  if (v <= 0n) throw new Error("The FX rate must be more than 0");
  return v;
}

export function zarCentsToUsdc(cents: bigint, rate: string): bigint {
  // micro-USDC = cents / 100 / rate * 1e6 = cents * 1e10 / rateMicro
  return ((cents * 10_000_000_000n) / rateMicro(rate)) * MICRO_WEI;
}

export function usdcToZarCents(wei: bigint, rate: string): bigint {
  // cents = wei / 1e18 * rate * 100 = wei * rateMicro / 1e22
  const den = 10n ** 22n;
  return (wei * rateMicro(rate) + den / 2n) / den;
}

/** "R 1 234.50" style display of rand cents. */
export function fmtZar(cents: bigint | string): string {
  const c = BigInt(cents);
  const neg = c < 0n, a = neg ? -c : c;
  const r = (a / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  return `${neg ? "-" : ""}R${r}.${(a % 100n).toString().padStart(2, "0")}`;
}

/** "123.45" -> 12345n rand cents. */
export function zarCents(raw: string): bigint {
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(raw.trim().replace(/^R\s?/i, "").replace(/[ ,]/g, ""));
  if (!m) throw new Error(`Bad rand amount "${raw}"`);
  return BigInt(m[1]!) * 100n + BigInt((m[2] ?? "").padEnd(2, "0"));
}
