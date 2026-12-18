import assert from "node:assert/strict";
import test from "node:test";
import { fxFeeBps, fxPair, fxProviders, fxRate, FX_QUOTE_MS, parseStableFxQuote, quoteState, STABLEFX_MIN, stableFxProvider, takeQuote, type FxQuote } from "./fx.ts";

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

test("each quote says who priced it; StableFX gives prices only when a sandbox key is present, and never trades here", () => {
  const off = fxProviders(false);
  assert.deepEqual(off.map((p) => [p.id, p.quotes, p.trades]), [["appkit-swap", true, true], ["stablefx", false, false]]);
  assert.equal(off[0]!.label, "Priced by App Kit swap");
  assert.equal(off[1]!.needs, "Needs a Circle StableFX key (Circle Hub sandbox)");
  const on = fxProviders(true);
  assert.deepEqual(on.map((p) => [p.id, p.quotes, p.trades]), [["appkit-swap", true, true], ["stablefx", true, false]]);
  assert.equal(on[1]!.label, "Priced by Circle StableFX (sandbox)");
  assert.match(on[1]!.needs!, /wallet held at Circle/);
  const trading = fxProviders(true, true);
  assert.deepEqual(trading.map((p) => [p.id, p.quotes, p.trades]), [["appkit-swap", true, true], ["stablefx", true, true]]);
  assert.equal(trading[1]!.label, "Priced by Circle StableFX (sandbox)");
  assert.equal(trading[1]!.needs, null);
});

test("a StableFX quote is read exactly from Circle's answer; anything odd is refused rather than guessed", () => {
  const good = { id: "q-1", rate: "1.1119", from: { amount: "10", currency: "USDC" }, to: { amount: "8.993614", currency: "EURC" }, fee: "0", createdAt: "2026-12-03T11:39:42Z", expiresAt: "2026-12-03T11:40:12Z" };
  assert.deepEqual(parseStableFxQuote(good, { sell: "USDC", buy: "EURC" }), { quoteId: "q-1", rate: "1.1119", sold: "10", bought: "8.993614", fee: "0", expiresAt: "2026-12-03T11:40:12Z" });
  assert.deepEqual(parseStableFxQuote({ ...good, fee: { amount: "0.5", currency: "EURC" }, expiresAt: undefined }, { sell: "USDC", buy: "EURC" }), { quoteId: "q-1", rate: "1.1119", sold: "10", bought: "8.993614", fee: "0.5 EURC", expiresAt: null });
  assert.equal(parseStableFxQuote({ ...good, to: { amount: "8.99", currency: "USDC" } }, { sell: "USDC", buy: "EURC" }), null, "wrong currency back");
  assert.equal(parseStableFxQuote({ ...good, to: { amount: "-1", currency: "EURC" } }, { sell: "USDC", buy: "EURC" }), null);
  assert.equal(parseStableFxQuote({ ...good, id: "" }, { sell: "USDC", buy: "EURC" }), null);
  assert.equal(parseStableFxQuote(null, { sell: "USDC", buy: "EURC" }), null);
});

test("StableFX price-only (no Circle-held wallet): below its 2.00 minimum is refused before asking Circle; confirming a price never trades", async () => {
  assert.equal(STABLEFX_MIN, "2.00");
  let asked = 0;
  const fetchQuote = async () => { asked++; return { ok: true as const, quoteId: "q-1", rate: "1.1", sold: "2.000000", bought: "1.8", fee: "0", expiresAt: null }; };
  const p = stableFxProvider(fetchQuote);
  const low = await p.quote({ sell: "USDC", buy: "EURC", amount: "1.99" });
  assert.equal(low.ok, false);
  assert.match(low.ok ? "" : low.message, /at least 2\.00 USDC/);
  assert.equal(asked, 0, "Circle is not asked for an amount it refuses");
  const q = await p.quote({ sell: "USDC", buy: "EURC", amount: "2" });
  assert.equal(q.ok, true);
  assert.equal(asked, 1);
  const c = await p.confirm({ id: "x", provider: "stablefx", sell: "USDC", buy: "EURC", amount: "2.000000", estimatedOut: "1.8", minOut: "1.8", quotedAt: 0, used: false });
  assert.equal(c.ok, false);
  assert.match(c.ok ? "" : c.message, /wallet held at Circle.*comparison only/);
  const none = stableFxProvider(null);
  const nq = await none.quote({ sell: "USDC", buy: "EURC", amount: "5" });
  assert.deepEqual(nq, { ok: false, message: "Needs a Circle StableFX key (Circle Hub sandbox)" });
});
