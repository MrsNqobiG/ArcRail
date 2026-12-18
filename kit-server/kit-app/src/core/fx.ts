/**
 * FX: US dollars (USDC) to euros (EURC) and back, with a quote that lasts 30 seconds. Pure.
 *
 * The screen talks to an FxProvider. App Kit's swap prices and trades. Circle StableFX (a permissioned product) gives
 * real sandbox prices when its key is present, and trades from 2 to 2.5 USDC's worth when the wallet is held at
 * Circle (core/stablefx.ts). Every quote says which one priced it; nothing imitates StableFX.
 */
import { decimalToWei } from "./rates.ts";
import { swapFee } from "./more.ts";

export const FX_QUOTE_MS = 30_000;
export type FxCurrency = "USDC" | "EURC";
export type FxProviderId = "appkit-swap" | "stablefx";

export interface FxAsk {
  sell: FxCurrency;
  buy: FxCurrency;
  amount: string;
}
/** A quote as the server remembers it. The screen is shown a copy; the confirm step trusts only this record. */
export interface FxQuote {
  id: string;
  provider: FxProviderId;
  /** A firm StableFX quote: what the wallet will sign to accept it, already checked (core/stablefx.ts). */
  sfx?: { quoteId: string; typedData: unknown; sold6: string; bought6: string; fee6: string; expiresAt: string | null };
  sell: FxCurrency;
  buy: FxCurrency;
  /** What is sold, as the kit's 6-decimal text. */
  amount: string;
  estimatedOut: string;
  minOut: string;
  quotedAt: number;
  used: boolean;
}
export type FxRefusal = { ok: false; message: string };
/** What sits behind the FX screen. `Q` and `R` are whatever the provider returns on success. */
export interface FxProvider<Q = unknown, R = unknown> {
  id: FxProviderId;
  quote(ask: FxAsk): Promise<({ ok: true } & Q) | FxRefusal>;
  confirm(quote: FxQuote): Promise<({ ok: true } & R) | FxRefusal>;
}

const NEEDS_STABLEFX = "Needs a Circle StableFX key (Circle Hub sandbox)";
/** Circle StableFX's own minimum per quote and trade, as its sandbox reports it (3 Dec 2026). */
export const STABLEFX_MIN = "2.00";
const STABLEFX_NO_TRADES = "StableFX trades need the wallet held at Circle, which signs the trade. With this wallet the price is shown for comparison only.";

export interface FxProviderInfo {
  id: FxProviderId;
  label: string;
  quotes: boolean;
  trades: boolean;
  needs: string | null;
}
/**
 * What the screen lists. StableFX prices when a sandbox key is present, and trades (2 to 2.5 USDC's worth, its own
 * limit; see core/stablefx.ts) when the wallet is held at Circle, which signs the trade's permits.
 */
export function fxProviders(stableFxKey: boolean, canTrade = false): FxProviderInfo[] {
  return [
    { id: "appkit-swap", label: "Priced by App Kit swap", quotes: true, trades: true, needs: null },
    stableFxKey
      ? { id: "stablefx", label: "Priced by Circle StableFX (sandbox)", quotes: true, trades: canTrade, needs: canTrade ? null : STABLEFX_NO_TRADES }
      : { id: "stablefx", label: "Circle StableFX", quotes: false, trades: false, needs: NEEDS_STABLEFX },
  ];
}

export interface StableFxPrice {
  quoteId: string;
  rate: string;
  sold: string;
  bought: string;
  fee: string;
  expiresAt: string | null;
}
const DEC = /^\d+(\.\d+)?$/;
/** Reads Circle's quote answer exactly. Anything missing, negative or in the wrong currency gives null. */
export function parseStableFxQuote(raw: unknown, pair: { sell: FxCurrency; buy: FxCurrency }): StableFxPrice | null {
  const q = raw as { id?: unknown; rate?: unknown; from?: { amount?: unknown; currency?: unknown }; to?: { amount?: unknown; currency?: unknown }; fee?: unknown; expiresAt?: unknown } | null;
  if (!q || typeof q.id !== "string" || !q.id) return null;
  const rate = String(q.rate ?? "");
  const sold = String(q.from?.amount ?? "");
  const bought = String(q.to?.amount ?? "");
  if (!DEC.test(rate) || !DEC.test(sold) || !DEC.test(bought)) return null;
  if (q.from?.currency !== pair.sell || q.to?.currency !== pair.buy) return null;
  const fee =
    typeof q.fee === "string" && DEC.test(q.fee)
      ? q.fee
      : typeof q.fee === "object" && q.fee && DEC.test(String((q.fee as { amount?: unknown }).amount ?? ""))
        ? String((q.fee as { amount: unknown }).amount) + " " + String((q.fee as { currency?: unknown }).currency ?? "")
        : "unknown";
  return { quoteId: q.id, rate, sold, bought, fee: fee.trim(), expiresAt: typeof q.expiresAt === "string" ? q.expiresAt : null };
}

type FetchStableFx = (ask: FxAsk) => Promise<({ ok: true } & StableFxPrice) | FxRefusal>;
/**
 * The StableFX provider. With no key it refuses. With a key it asks Circle's sandbox for a price (nothing is
 * committed or signed), refusing amounts under StableFX's own minimum first. Confirming never trades here.
 */
export function stableFxProvider(fetchQuote: FetchStableFx | null): FxProvider<StableFxPrice, never> {
  return {
    id: "stablefx",
    async quote(ask) {
      if (!fetchQuote) return { ok: false, message: NEEDS_STABLEFX };
      const amount = decimalToWei(ask.amount);
      if (amount === null || amount < (decimalToWei(STABLEFX_MIN) ?? 0n)) return { ok: false, message: `Circle StableFX prices only from ${STABLEFX_MIN} ${ask.sell}. Enter at least ${STABLEFX_MIN} ${ask.sell} to see its price.` };
      return fetchQuote(ask);
    },
    confirm: async () => ({ ok: false, message: fetchQuote ? STABLEFX_NO_TRADES : NEEDS_STABLEFX }),
  };
}

/** Dollars to euros or euros to dollars; anything else is not FX. */
export function fxPair(sell: string, buy: string): { sell: FxCurrency; buy: FxCurrency } | null {
  if (sell === "USDC" && buy === "EURC") return { sell, buy };
  if (sell === "EURC" && buy === "USDC") return { sell, buy };
  return null;
}

export function quoteState(q: FxQuote | undefined, now: number): "live" | "expired" | "used" | "unknown" {
  if (!q) return "unknown";
  if (q.used) return "used";
  return now >= q.quotedAt && now - q.quotedAt < FX_QUOTE_MS ? "live" : "expired";
}

/**
 * Takes a quote for confirming. The quote is marked used before anything else happens, whatever its state, so an
 * expired quote can never be acted on later and a double click can never trade twice.
 */
export function takeQuote(book: Map<string, FxQuote>, id: string, now: number): { ok: true; quote: FxQuote } | FxRefusal {
  const q = book.get(id);
  const state = quoteState(q, now);
  if (q) q.used = true;
  if (state === "live") return { ok: true, quote: q! };
  if (state === "used") return { ok: false, message: "This quote was already used. Ask for a new quote." };
  if (state === "expired") return { ok: false, message: "This quote has run out. Ask for a new quote." };
  return { ok: false, message: "This quote is not known. Ask for a new quote." };
}

/** What one unit sold buys, to 6 decimals, from the quote's own figures. null when it cannot be worked out. */
export function fxRate(amount: string, estimatedOut: string): string | null {
  const sold = decimalToWei(amount);
  const bought = decimalToWei(estimatedOut);
  if (sold === null || bought === null || sold <= 0n || bought <= 0n) return null;
  const micro = (bought * 1_000_000n) / sold;
  return `${micro / 1_000_000n}.${(micro % 1_000_000n).toString().padStart(6, "0")}`;
}

/**
 * The ArcRail FX fee, in hundredths of a percent. It is the kit's own custom swap fee, so it is on only when the
 * owner has set both a fee wallet and a rate (at most 1%). On testnet neither is set: the fee is 0.
 */
export const fxFeeBps = (env: Record<string, string | undefined>): number => swapFee(env)?.bps ?? 0;
