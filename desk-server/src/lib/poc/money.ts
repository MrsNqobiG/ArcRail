/** Money is native USDC on Arc: bigint wei, 18 decimals. Never floats. Stored as decimal strings. */
export type Wei = string;
export const ONE = 10n ** 18n;
export const MICRO = 10n ** 12n; // 0.000001 USDC

export const w = (s: Wei | bigint | number): bigint => (typeof s === "bigint" ? s : BigInt(s));
export const ws = (b: bigint): Wei => b.toString();

/** "1250.5" -> wei. At most 6 decimals (the desk's precision). */
export function usdc(raw: string): bigint {
  const m = /^(-)?(\d+)(?:\.(\d{1,6}))?$/.exec(raw.trim());
  if (!m) throw new Error(`Not a USDC amount: ${raw}`);
  const v = BigInt(m[2]!) * ONE + BigInt((m[3] ?? "").padEnd(6, "0")) * MICRO;
  return m[1] ? -v : v;
}

/** wei -> "1,250.50" (2dp, grouped). Full precision is available via fmtExact. */
export function fmt(v: Wei | bigint, dp = 2): string {
  const b = w(v);
  const neg = b < 0n;
  const a = neg ? -b : b;
  const unit = 10n ** BigInt(18 - dp);
  const rounded = (a + unit / 2n) / unit;
  const whole = rounded / 10n ** BigInt(dp);
  const frac = (rounded % 10n ** BigInt(dp)).toString().padStart(dp, "0");
  const grouped = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${neg ? "-" : ""}${grouped}${dp ? "." + frac : ""}`;
}
/**
 * A single transaction's amount, never rounded: grouped, at least six places (so the reference tag shows), and any
 * sub-micro digits a foreign transfer carries.
 */
export function fmtExact(v: Wei | bigint): string {
  const b = w(v);
  const a = b < 0n ? -b : b;
  const frac = (a % ONE).toString().padStart(18, "0").replace(/0+$/, "").padEnd(6, "0");
  const whole = (a / ONE).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${b < 0n ? "-" : ""}${whole}.${frac}`;
}

/** basis-point percentage of an amount, rounded half up to the micro unit. */
export function pct(v: bigint, bp: number): bigint {
  const raw = (v * BigInt(bp)) / 10000n;
  return (raw / MICRO) * MICRO;
}

/** ZAR value at a recorded rate (rate as decimal string, e.g. "18.42"). Returns cents as bigint, rounded half away from zero. */
export function toZarCents(v: Wei | bigint, rate: string): bigint {
  const [i, f = ""] = rate.split(".");
  const rateMilli = BigInt(i!) * 1000n + BigInt(f.padEnd(3, "0").slice(0, 3));
  const x = w(v) * rateMilli, d = ONE * 10n, a = x < 0n ? -x : x;
  const cents = (a + d / 2n) / d;
  return x < 0n ? -cents : cents;
}
/** "R -1,234.56": the sign is kept even below R 1. */
export const fmtZar = (cents: bigint) => {
  const a = cents < 0n ? -cents : cents;
  return `R ${cents < 0n ? "-" : ""}${(a / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${(a % 100n).toString().padStart(2, "0")}`;
};
