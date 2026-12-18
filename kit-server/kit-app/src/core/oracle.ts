/**
 * Oracle prices on Arc testnet. Pure: no network here. Arc's docs list the providers but no addresses; these come
 * from RedStone's own feed list for Arc testnet and were checked on chain (18 Dec 2026). Read only: the app never
 * writes to an oracle. Chainlink, Pyth, Stork and Band have no live EUR or BTC price on Arc testnet today.
 */
export const ORACLE_FEEDS = [
  { pair: "USDC/USD", address: "0xab6982a14e811DF558F49C79923723281D0DD16A" },
  { pair: "EURC/USD", address: "0xEB9972BE4202493316cd7459F1722de0E806D394" },
] as const satisfies readonly { pair: string; address: `0x${string}` }[];

/** RedStone updates on a 0.5% move or every 6 hours; a price older than 8 hours is not shown. */
export const ORACLE_MAX_AGE_S = 8 * 3600;
const DECIMALS = 8;

const show = (v: bigint, d: number) => {
  const p = 10n ** BigInt(d);
  return (v / p).toString() + "." + (v % p).toString().padStart(d, "0");
};

/** A feed's latest round as a price string, or why it is not usable. */
export function readFeed(r: { answer: bigint; updatedAt: bigint } | null, nowS: number): { ok: true; price: string; ageS: number } | { ok: false; why: string } {
  if (!r) return { ok: false, why: "The price feed could not be read just now." };
  if (r.answer <= 0n) return { ok: false, why: "The price feed gave no price." };
  const age = nowS - Number(r.updatedAt);
  if (age < -60) return { ok: false, why: "The price feed's time is wrong." };
  if (age > ORACLE_MAX_AGE_S) return { ok: false, why: "The price feed has not been updated for over 8 hours." };
  return { ok: true, price: show(r.answer, DECIMALS), ageS: Math.max(0, age) };
}

/** One EURC in USDC (6 decimals, rounded down) from two dollar prices with 8 decimals. */
export function eurcInUsdc(eurcUsd: string, usdcUsd: string): string | null {
  const n = (s: string) => {
    const m = /^(\d{1,12})(?:\.(\d{1,8}))?$/.exec(s);
    return m ? BigInt(m[1]! + (m[2] ?? "").padEnd(8, "0")) : null;
  };
  const e = n(eurcUsd);
  const u = n(usdcUsd);
  if (e === null || u === null || u === 0n || e === 0n) return null;
  return show((e * 1_000_000n) / u, 6);
}
