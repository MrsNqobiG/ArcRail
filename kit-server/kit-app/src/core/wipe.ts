/**
 * Rules that keep the limits and one-use ids safe when the host wipes the app's disk. Pure: no network.
 *
 * On Render's free tier the disk is erased on every sleep, restart and deploy, so the app's own spending ledger
 * and its list of used ids can start empty. Two rules make that harmless:
 * - The hour limit is checked against the larger of the ledger and what the chain shows left the app's wallets
 *   in the last hour. The chain is never wiped.
 * - Every confirm id carries the second it was issued. An id issued before this copy of the app started, or more
 *   than 15 minutes ago, is refused, so a store that was wiped cannot be replayed.
 */

/** Euros leaving the wallet are counted at 1.25 dollars each: above any real EUR/USD rate, so never undercounted. */
export const EURC_CEILING_PCT = 125n;
const EURC_TO_WEI = 10n ** 12n; // EURC has 6 decimals; amounts here are 18-decimal wei

/** Dollar value (wei) of what left the wallets on chain this hour: USDC as is, EURC at the ceiling rate. */
export function chainOutflowWei(o: { usdcWei: bigint; eurcUnits: bigint }): bigint {
  return o.usdcWei + (o.eurcUnits * EURC_TO_WEI * EURC_CEILING_PCT) / 100n;
}

export type CapCheck = { ok: true } | { ok: false; message: string };

/** Reservations younger than this may not be on chain yet, so they are added to the chain's figure. */
export const IN_FLIGHT_MS = 15 * 60_000;

/**
 * `ledgerWei`: this hour's reservations in the app's ledger (may have been wiped). `recentWei`: the part of those
 * made in the last 15 minutes, which may not be on chain yet. `chainWei`: what the chain shows left the wallets this
 * hour, or null when it could not be read (then nothing is sent). The larger of the ledger and chain-plus-recent
 * counts, so neither a wiped ledger nor two sends racing past one chain reading can pass the limit. A recent send
 * that is already on chain is counted twice for a few minutes: stricter, never looser.
 */
export function capCheck(p: { ledgerWei: bigint; recentWei: bigint; chainWei: bigint | null; wei: bigint; capWei: bigint }): CapCheck {
  if (p.chainWei === null) {
    return { ok: false, message: "This hour's spending could not be checked on Arc, so nothing was sent. Try again." };
  }
  const chainSide = p.chainWei + p.recentWei;
  const spent = p.ledgerWei > chainSide ? p.ledgerWei : chainSide;
  if (spent + p.wei > p.capWei) {
    return { ok: false, message: "This would pass the 5 USDC per hour limit. Try a smaller amount or wait." };
  }
  return { ok: true };
}

const SECONDS = 6; // base-36 seconds fit in 6 characters until the year 2038 and beyond
export const ID_MAX_AGE_S = 15 * 60;

/** A one-use id: the issue second in base 36, then four random base-36 characters. */
export function issueId(nowS: number, random4: string): string {
  return Math.floor(nowS).toString(36).padStart(SECONDS, "0") + random4.toLowerCase().replace(/[^a-z0-9]/g, "0").padEnd(4, "0").slice(0, 4);
}

export function idUsable(id: string, nowS: number, startedS: number, maxAgeS = ID_MAX_AGE_S): boolean {
  if (!/^[a-z0-9]{10}$/.test(id)) return false;
  const issued = parseInt(id.slice(0, SECONDS), 36);
  if (!Number.isFinite(issued)) return false;
  return issued >= Math.floor(startedS) && issued <= nowS && nowS - issued <= maxAgeS;
}
