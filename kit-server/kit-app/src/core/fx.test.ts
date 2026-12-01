import assert from "node:assert/strict";
import test from "node:test";
import { fxFeeBps, fxPair, fxRate, FX_PROVIDERS, FX_QUOTE_MS, quoteState, stableFx, takeQuote, type FxQuote } from "./fx.ts";

const NOW = 1_800_000_000_000;
const quote = (over: Partial<FxQuote> = {}): FxQuote => ({ id: "q1abcdef", provider: "appkit-swap", sell: "USDC", buy: "EURC", amount: "0.100000", estimatedOut: "0.085", minOut: "0.0824", quotedAt: NOW, used: false, ...over });

test("FX is between US dollars and euros only, one way or the other", () => {
  assert.deepEqual(fxPair("USDC", "EURC"), { sell: "USDC", buy: "EURC" });
  assert.deepEqual(fxPair("EURC", "USDC"), { sell: "EURC", buy: "USDC" });
  for (const [a, b] of [["USDC", "USDC"], ["USDC", "CIRBTC"], ["CIRBTC", "USDC"], ["", "EURC"], ["usdc", "eurc"]]) assert.equal(fxPair(a!, b!), null, a + ">" + b);
});

test("a quote lasts 30 seconds; after that, or once used, it can never be acted on", () => {
  assert.equal(FX_QUOTE_MS, 30_000);
  assert.equal(quoteState(quote(), NOW), "live");
  assert.equal(quoteState(quote(), NOW + 29_999), "live");
  assert.equal(quoteState(quote(), NOW + 30_000), "expired");
  assert.equal(quoteState(quote({ used: true }), NOW + 1), "used");
  assert.equal(quoteState(quote(), NOW - 1), "expired", "a quote from the future is not trusted");
  assert.equal(quoteState(undefined, NOW), "unknown");
});

test("confirming takes the quote out of play first, so an old or repeated confirm never trades", () => {
  const book = new Map<string, FxQuote>([["q1abcdef", quote()]]);
  const first = takeQuote(book, "q1abcdef", NOW + 5_000);
  assert.equal(first.ok && first.quote.amount, "0.100000");
  assert.equal(book.get("q1abcdef")!.used, true);
  const again = takeQuote(book, "q1abcdef", NOW + 6_000);
  assert.equal(again.ok, false);
  assert.match(again.ok ? "" : again.message, /already used/);
  book.set("q2abcdef", quote({ id: "q2abcdef" }));
  const late = takeQuote(book, "q2abcdef", NOW + 31_000);
  assert.match(late.ok ? "" : late.message, /run out.*new quote/);
  assert.equal(book.get("q2abcdef")!.used, true, "an expired quote is spent too");
  assert.match((() => { const r = takeQuote(book, "nope", NOW); return r.ok ? "" : r.message; })(), /new quote/);
});

test("the rate is what one unit sold buys, worked out exactly from the quote", () => {
  assert.equal(fxRate("0.100000", "0.085"), "0.850000");
  assert.equal(fxRate("1", "1.176470"), "1.176470");
  assert.equal(fxRate("0", "1"), null);
  assert.equal(fxRate("abc", "1"), null);
  assert.equal(fxRate("0.1", ""), null);
});

test("the ArcRail FX fee is off on testnet: with no fee settings it is 0 and nothing is charged", () => {
  assert.equal(fxFeeBps({}), 0);
  assert.equal(fxFeeBps({ ARCRAIL_SWAP_FEE_BPS: "25" }), 0, "a rate without a fee wallet charges nothing");
  assert.equal(fxFeeBps({ ARCRAIL_FEE_ADDRESS: "0x2222222222222222222222222222222222222222", ARCRAIL_SWAP_FEE_BPS: "0" }), 0);
  assert.equal(fxFeeBps({ ARCRAIL_FEE_ADDRESS: "0x2222222222222222222222222222222222222222", ARCRAIL_SWAP_FEE_BPS: "25" }), 25, "it uses the kit's own swap fee when the owner sets one");
  assert.equal(fxFeeBps({ ARCRAIL_FEE_ADDRESS: "0x2222222222222222222222222222222222222222", ARCRAIL_SWAP_FEE_BPS: "500" }), 0, "never more than 1%");
});

test("App Kit swap is the only working provider; StableFX refuses plainly and is never imitated", async () => {
  assert.deepEqual(FX_PROVIDERS.map((p) => [p.id, p.ready]), [["appkit-swap", true], ["stablefx", false]]);
  assert.equal(FX_PROVIDERS[0]!.label, "Priced by App Kit swap");
  assert.ok(!/stablefx/i.test(FX_PROVIDERS[0]!.label));
  const need = "Needs a Circle StableFX key (Circle Hub sandbox)";
  assert.equal(FX_PROVIDERS[1]!.needs, need);
  assert.deepEqual(await stableFx.quote({ sell: "USDC", buy: "EURC", amount: "0.1" }), { ok: false, message: need });
  assert.deepEqual(await stableFx.confirm(quote({ provider: "stablefx" })), { ok: false, message: need });
});
