/**
 * FX: US dollars (USDC) to euros (EURC) and back, with a quote that lasts 30 seconds. Pure.
 *
 * The screen talks to an FxProvider. The only working one prices with App Kit's swap and says so. Circle StableFX is
 * a different, permissioned product: its provider here is a stub that refuses, makes no network call and reads no
 * key. Nothing in this app imitates StableFX.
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
/** What the screen lists. StableFX is shown as not available, with what it waits for. */
export const FX_PROVIDERS: readonly { id: FxProviderId; label: string; ready: boolean; needs: string | null }[] = [
  { id: "appkit-swap", label: "Priced by App Kit swap", ready: true, needs: null },
  { id: "stablefx", label: "Circle StableFX", ready: false, needs: NEEDS_STABLEFX },
];
/** The StableFX stub: it refuses. No network call, no key. */
export const stableFx: FxProvider<never, never> = {
  id: "stablefx",
  quote: async () => ({ ok: false, message: NEEDS_STABLEFX }),
  confirm: async () => ({ ok: false, message: NEEDS_STABLEFX }),
};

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
