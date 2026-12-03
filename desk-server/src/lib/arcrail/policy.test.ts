import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  ARC_MAINNET_CHAIN_ID,
  ARC_TESTNET_CHAIN_ID,
  GAS_RESERVE_WEI,
  MAX_TRANSFER_WEI,
  FEE_CEILING_WEI,
  formatUsdc,
  localMaxFee,
  paidPerGas,
  parseUsdc,
  reviewTransfer,
  sweepAmount,
} from "./policy.ts";

const FROM = "0x1111111111111111111111111111111111111111";
const TO = "0x2222222222222222222222222222222222222222";

function review(over: Partial<Parameters<typeof reviewTransfer>[0]> = {}) {
  return reviewTransfer({
    chainId: ARC_TESTNET_CHAIN_ID,
    from: FROM,
    to: TO,
    amountWei: parseUsdc("0.01"),
    balanceWei: parseUsdc("10"),
    spentThisHourWei: 0n,
    data: "0x",
    ...over,
  });
}

describe("testnet transfer policy", () => {
  it("accepts a small native transfer on 5042002", () => {
    const r = review();
    assert.equal(r.ok, true);
  });

  it("refuses mainnet 5042", () => {
    const r = review({ chainId: ARC_MAINNET_CHAIN_ID });
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.code, "MAINNET_DISABLED");
  });

  it("refuses any other chain", () => {
    const r = review({ chainId: 1 });
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.code, "CHAIN_PIN");
  });

  it("refuses calldata, self, zero, precompile, and the USDC contract", () => {
    assert.equal(review({ data: "0xa9059cbb" }).ok, false);
    assert.equal(review({ to: FROM }).ok, false);
    assert.equal(review({ to: `0x${"0".repeat(40)}` }).ok, false);
    assert.equal(review({ to: `0x${"0".repeat(36)}0001` }).ok, false);
    const usdc = review({ to: "0x3600000000000000000000000000000000000000" });
    assert.equal(usdc.ok, false);
    if (!usdc.ok) assert.equal(usdc.code, "INVALID_DESTINATION");
  });

  it("caps a single transfer at 1 USDC and keeps a gas reserve", () => {
    const over = review({ amountWei: MAX_TRANSFER_WEI + 1n });
    assert.equal(over.ok, false);
    if (!over.ok) assert.equal(over.code, "AMOUNT_CAP");
    const tight = review({ amountWei: parseUsdc("0.01"), balanceWei: parseUsdc("0.01") });
    assert.equal(tight.ok, false);
    if (!tight.ok) assert.equal(tight.code, "INSUFFICIENT_FUNDS");
    const exact = review({
      amountWei: parseUsdc("1"),
      balanceWei: parseUsdc("1") + GAS_RESERVE_WEI,
    });
    assert.equal(exact.ok, true);
  });

  it("refuses a third-party address when the desk is locked to its own wallets", () => {
    const locked = review({ allowedPeers: [TO] });
    assert.equal(locked.ok, true);
    const other = review({ to: "0x3333333333333333333333333333333333333333", allowedPeers: [TO] });
    assert.equal(other.ok, false);
    if (!other.ok) assert.equal(other.code, "DESTINATION_LOCKED");
  });
  it("refuses a published sanctions-list address before any signature", () => {
    const hit = review({ to: "0x098B716B8Aaf21512996dC57EB0615e2383E2f96" });
    assert.equal(hit.ok, false);
    if (!hit.ok) assert.equal(hit.code, "SANCTIONS_HIT");
  });

  it("parses USDC without floats", () => {
    assert.equal(parseUsdc("0.01"), 10_000_000_000_000_000n);
    assert.equal(parseUsdc("1"), 1_000_000_000_000_000_000n);
    assert.equal(formatUsdc(parseUsdc("0.5")), "0.500000");
    assert.throws(() => parseUsdc("0.0000001"));
    assert.throws(() => parseUsdc("1e-2"));
  });

  it("sweeps at most 1 USDC and keeps the gas reserve", () => {
    const rich = sweepAmount(parseUsdc("20"), 0n);
    assert.equal(rich.ok, true);
    if (rich.ok) assert.equal(rich.amountWei, parseUsdc("1"));
    const tight = sweepAmount(parseUsdc("0.5"), 0n);
    assert.equal(tight.ok, true);
    if (tight.ok) assert.equal(formatUsdc(tight.amountWei), "0.498000");
    const empty = sweepAmount(parseUsdc("0.001"), 0n);
    assert.equal(empty.ok, false);
    const capped = sweepAmount(parseUsdc("3"), parseUsdc("4.5"));
    assert.equal(capped.ok, true);
    if (capped.ok) assert.equal(capped.amountWei, parseUsdc("0.5"));
  });
});

describe("fees", () => {
  it("local keys keep the tight rule: twice the base fee, floor 20 gwei, ceiling 20,000 gwei", () => {
    assert.equal(localMaxFee(20_000_000_000n), 40_000_000_000n);
    assert.equal(localMaxFee(null), 40_000_000_000n);
    assert.equal(localMaxFee(1n), 20_000_000_000n);
    assert.equal(localMaxFee(FEE_CEILING_WEI / 2n), FEE_CEILING_WEI);
    assert.equal(localMaxFee(FEE_CEILING_WEI / 2n + 1n), null, "above the ceiling: refuse");
  });

  it("the fee paid per gas is min(max fee, base + priority)", () => {
    assert.equal(paidPerGas({ maxFee: 51n, priority: 11n, base: 20n }), 31n);
    assert.equal(paidPerGas({ maxFee: 25n, priority: 11n, base: 20n }), 25n);
    assert.equal(
      paidPerGas({ maxFee: 40n, priority: 0n, base: 20n }),
      20n,
      "old records: no priority",
    );
    assert.equal(paidPerGas({ maxFee: undefined, priority: 0n, base: 20n }), 20n);
  });
});
