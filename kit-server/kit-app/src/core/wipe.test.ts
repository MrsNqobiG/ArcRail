/** Rules that keep the limits and one-use ids safe when the host wipes the app's disk (Render free tier). */
import assert from "node:assert/strict";
import test from "node:test";
import { capCheck, chainOutflowWei, EURC_CEILING_PCT, idUsable, issueId } from "./wipe.ts";

const USDC = 10n ** 18n;
const CAP = 5n * USDC;

test("the hour limit uses the larger of the app's own ledger and what the chain shows left the wallets", () => {
  assert.equal(capCheck({ recentWei: 0n, ledgerWei: 0n, chainWei: 4n * USDC, wei: USDC, capWei: CAP }).ok, true);
  assert.equal(capCheck({ recentWei: 0n, ledgerWei: 0n, chainWei: 4n * USDC + 1n, wei: USDC, capWei: CAP }).ok, false);
  assert.equal(capCheck({ recentWei: 0n, ledgerWei: 4n * USDC + 1n, chainWei: 0n, wei: USDC, capWei: CAP }).ok, false);
});

test("two sends racing after a wipe cannot both use the chain's figure: recent reservations are added to it", () => {
  // The chain shows 4 USDC; a 1 USDC send was just reserved (in the ledger) but is not on chain yet.
  const r = capCheck({ ledgerWei: USDC, recentWei: USDC, chainWei: 4n * USDC, wei: USDC, capWei: CAP });
  assert.equal(r.ok, false);
  assert.equal(capCheck({ ledgerWei: USDC, recentWei: USDC, chainWei: 3n * USDC, wei: USDC, capWei: CAP }).ok, true);
});

test("a wiped disk (empty ledger) does not reset the limit: the chain still counts", () => {
  const r = capCheck({ recentWei: 0n, ledgerWei: 0n, chainWei: CAP, wei: 1n, capWei: CAP });
  assert.equal(r.ok, false);
  assert.match(r.ok ? "" : r.message, /5 USDC per hour/);
});

test("when the chain could not be read, nothing is sent", () => {
  const r = capCheck({ recentWei: 0n, ledgerWei: 0n, chainWei: null, wei: 1n, capWei: CAP });
  assert.equal(r.ok, false);
  assert.match(r.ok ? "" : r.message, /could not be checked/i);
});

test("euros leaving the wallet count at a ceiling rate, never below a dollar each", () => {
  assert.ok(EURC_CEILING_PCT >= 125n);
  // 1 EURC is 1_000_000 units (6 decimals); counted as 1.25 USDC in wei.
  assert.equal(chainOutflowWei({ usdcWei: USDC, eurcUnits: 1_000_000n }), USDC + (USDC * EURC_CEILING_PCT) / 100n);
  assert.equal(chainOutflowWei({ usdcWei: 0n, eurcUnits: 0n }), 0n);
});

test("an id carries when it was issued", () => {
  const id = issueId(1_800_000_000, "ab12");
  assert.match(id, /^[a-z0-9]{6,12}$/);
  assert.equal(idUsable(id, 1_800_000_010, 1_799_999_000), true);
});

test("an id issued before this copy of the app started is refused, so a wiped store cannot be replayed", () => {
  const id = issueId(1_800_000_000, "ab12");
  assert.equal(idUsable(id, 1_800_000_100, 1_800_000_050), false);
});

test("an id older than 15 minutes, from the future, or not ours is refused", () => {
  const id = issueId(1_800_000_000, "ab12");
  assert.equal(idUsable(id, 1_800_000_000 + 15 * 60 + 1, 1_799_000_000), false);
  assert.equal(idUsable(id, 1_799_999_000, 1_799_000_000), false);
  assert.equal(idUsable("zz", 1_800_000_000, 1_799_000_000), false);
  assert.equal(idUsable("abcdefghij", 1_800_000_000, 1_799_000_000), false);
});
