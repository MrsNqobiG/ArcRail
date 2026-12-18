import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState, type FormEvent } from "react";
import { call, useLoad, useMoneyAction } from "../call.ts";
import { feeRows, showUsdc } from "../core/format.ts";
import type { MoneyAction } from "../core/state.ts";
import { Button, Card, Choice, Field, Notice, Pill, Rows, Shell, Steps } from "../ui.tsx";

export const Route = createFileRoute("/fx")({ component: Fx });

type Fee = { label: string; token: string; amount: string | null };
interface View {
  address: string | null;
  walletProblem: string | null;
  usdcWei: string | null;
  eurcWei: string | null;
  feeBps: number;
  quoteSeconds: number;
  providers: { id: string; label: string; quotes: boolean; trades: boolean; needs: string | null }[];
  oracle: { ok: true; source: string; eurcUsd: string; usdcUsd: string; eurcInUsdc: string | null; ageS: number } | { ok: false; why: string };
}
type Quote =
  | { ok: true; id: string; sell: string; buy: string; amount: string; wei?: string; estimatedOut: string; minOut: string; fees?: Fee[]; pricedBy: string; rate: string | null; feeBps: number; seconds: number; fee?: string; circleRate?: string }
  | { ok: false; message: string };
type Good = Extract<Quote, { ok: true }>;
type Price = { ok: true; priceOnly: true; sell: string; buy: string; amount: string; estimatedOut: string; rate: string | null; circleRate: string; fee: string; pricedBy: string; why: string | null } | { ok: false; message: string };
type Result = { ok: true; action: MoneyAction } | { ok: false; message: string };

const NAME: Record<string, string> = { USDC: "US dollars (USDC)", EURC: "euros (EURC)" };

function Fx() {
  const { data, error: loadError, reload } = useLoad<View>("fxView", {}, 20000);
  const [sell, setSell] = useState<"USDC" | "EURC">("USDC");
  const [provider, setProvider] = useState<"appkit-swap" | "stablefx">("appkit-swap");
  const [price, setPrice] = useState<Extract<Price, { ok: true }> | null>(null);
  const [amount, setAmount] = useState("");
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [quote, setQuote] = useState<{ q: Good; gotAt: number } | null>(null);
  const [left, setLeft] = useState(0);
  const [done, setDone] = useState<MoneyAction | null>(null);
  const { steps, busy, run } = useMoneyAction<Result>();
  const buy = sell === "USDC" ? "EURC" : "USDC";

  // The countdown. When it reaches zero the quote can no longer be used; the server refuses it too.
  useEffect(() => {
    if (!quote) return;
    const tick = () => setLeft(Math.max(0, Math.ceil((quote.q.seconds * 1000 - (Date.now() - quote.gotAt)) / 1000)));
    tick();
    const t = setInterval(tick, 250);
    return () => clearInterval(t);
  }, [quote]);

  async function ask(e?: FormEvent) {
    e?.preventDefault();
    setAsking(true);
    setError(null);
    setDone(null);
    setQuote(null);
    setPrice(null);
    try {
      if (provider === "stablefx") {
        // A firm quote when StableFX can trade here, otherwise a price to compare.
        const pr = await call<Price | Quote>("fxQuote", { sell, buy, amount, provider });
        if (!pr.ok) setError(pr.message);
        else if ("priceOnly" in pr) setPrice(pr);
        else setQuote({ q: pr, gotAt: Date.now() });
        return;
      }
      const q = await call<Quote>("fxQuote", { sell, buy, amount });
      if (q.ok) setQuote({ q, gotAt: Date.now() });
      else setError(q.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setAsking(false);
    }
  }
  async function confirm() {
    if (!quote || left <= 0) return;
    setError(null);
    try {
      const r = await run("fxConfirm", { id: quote.q.id });
      setQuote(null);
      if (r.ok) setDone(r.action);
      else setError(r.message);
      reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    }
  }

  const q = quote?.q;
  const firmSfx = q?.fee !== undefined;
  const expired = !!quote && left <= 0 && !busy;
  const stablefx = data?.providers.find((p) => p.id === "stablefx");
  return (
    <Shell>
      <h1 className="mb-2 font-display text-3xl font-semibold">FX</h1>
      <p className="mb-5 text-sm text-mist">Change US dollars to euros, or back. You see a price first; it is held for {data?.quoteSeconds ?? 30} seconds.</p>
      {loadError && <Notice tone="bad">{loadError}</Notice>}
      {data?.walletProblem && <Notice tone="warn">{data.walletProblem}</Notice>}
      <div className="space-y-5">
        {data && (
          <section className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-panel border border-border bg-night p-5">
              <p className="text-sm text-mist">US dollars</p>
              <p className="mt-1 font-display text-3xl font-semibold tracking-tight">
                {showUsdc(data.usdcWei)} <span className="text-base text-mist">USDC</span>
              </p>
            </div>
            <div className="rounded-panel border border-border bg-night p-5">
              <p className="text-sm text-mist">Euros</p>
              <p className="mt-1 font-display text-3xl font-semibold tracking-tight">
                {showUsdc(data.eurcWei)} <span className="text-base text-mist">EURC</span>
              </p>
            </div>
          </section>
        )}

        {done ? (
          <Card>
            <div className="space-y-4">
              <div className="flex items-center gap-3">
                <Pill status={done.status} />
                <span className="text-lg">
                  {showUsdc(done.wei)} {done.tokenIn} to {done.tokenOut}
                </span>
              </div>
              <Steps steps={steps} />
              {done.status === "done" && <Notice tone="good">Converted. You received {done.amountOut ?? "the amount shown on Arc"} {done.tokenOut}.</Notice>}
              {done.status === "failed" && <Notice tone="bad">Not converted: {done.reason}</Notice>}
              {done.status === "checking" && <Notice tone="warn">We are not sure this went through. Check your balances before trying again. {done.reason}</Notice>}
              <div className="flex flex-wrap gap-3">
                {done.explorerUrl && (
                  <a href={done.explorerUrl} target="_blank" rel="noreferrer">
                    <Button quiet>See it on Arc</Button>
                  </a>
                )}
                <Button onClick={() => setDone(null)}>New conversion</Button>
                <Link to="/">
                  <Button quiet>Home</Button>
                </Link>
              </div>
            </div>
          </Card>
        ) : price ? (
          <Card title="Circle StableFX price">
            <div className="mb-4">
              <span className="rounded-full bg-dusk px-3 py-1 text-xs text-mist">{price.pricedBy}</span>
            </div>
            <Rows
              rows={[
                ["You would sell", <span className="text-lg">{price.amount} {price.sell}</span>],
                ["Rate", price.rate ? `1 ${price.sell} = ${price.rate} ${price.buy}` : "unknown"],
                ["You would get", <span className="text-lg">{price.estimatedOut} {price.buy}</span>],
                ["StableFX fee", price.fee === "0" ? "None" : price.fee],
              ]}
            />
            <div className="mt-4">
              <Notice tone="warn">{price.why}</Notice>
            </div>
            <div className="mt-5 flex flex-wrap gap-3">
              <Button quiet onClick={() => setPrice(null)}>
                Back
              </Button>
            </div>
          </Card>
        ) : q ? (
          <Card title="Your quote">
            <div className="mb-4 flex items-center justify-between gap-3">
              <span className="rounded-full bg-dusk px-3 py-1 text-xs text-mist">{q.pricedBy}</span>
              <span className={`text-sm tabular-nums ${expired ? "text-alert" : left <= 10 ? "text-ember" : "text-sky"}`} role="timer" aria-live="off">
                {expired ? "Quote ran out" : `Held for ${left} s`}
              </span>
            </div>
            <div className="mb-4 h-1.5 overflow-hidden rounded-full bg-dusk" aria-hidden>
              <div className={`h-full rounded-full ${left <= 10 ? "bg-ember" : "bg-sky"}`} style={{ width: `${Math.min(100, (left / q.seconds) * 100)}%` }} />
            </div>
            <Rows
              rows={[
                ["You sell", <span className="text-lg">{q.amount} {q.sell}</span>],
                ["Rate", q.rate ? `1 ${q.sell} = ${q.rate} ${q.buy}` : "unknown"],
                ...(firmSfx
                  ? ([
                      ["You get", <span className="text-lg">{q.estimatedOut} {q.buy}</span>],
                      ["StableFX fee", q.fee === "0" ? "None" : `${q.fee} ${q.buy}, already taken off what you get`],
                      ["How it settles", "Both sides pay into Circle's trade contract on Arc; it swaps them together, or returns the money"],
                    ] as [string, React.ReactNode][])
                  : ([
                      ["You get about", <span className="text-lg">{q.estimatedOut} {q.buy}</span>],
                      ["At the least", `${q.minOut} ${q.buy}`],
                      ...feeRows(q.fees ?? []),
                    ] as [string, React.ReactNode][])),
                ["ArcRail FX fee", q.feeBps === 0 ? "None (switched off on the test network)" : `${(q.feeBps / 100).toFixed(2)}%`],
              ]}
            />
            {busy && (
              <div className="mt-4">
                <Steps steps={steps} />
              </div>
            )}
            {expired && (
              <div className="mt-4">
                <Notice tone="warn">This price has run out, so it can no longer be used. Ask for a new quote.</Notice>
              </div>
            )}
            {error && (
              <div className="mt-4">
                <Notice tone="bad">{error}</Notice>
              </div>
            )}
            <div className="mt-5 flex flex-wrap gap-3">
              {expired ? (
                <Button onClick={() => ask()} disabled={asking}>
                  {asking ? "Asking…" : "Get a new quote"}
                </Button>
              ) : (
                <Button onClick={confirm} disabled={busy || left <= 0}>
                  {busy ? "Converting…" : "Convert now"}
                </Button>
              )}
              <Button quiet onClick={() => setQuote(null)} disabled={busy}>
                Back
              </Button>
            </div>
            <p className="mt-3 text-xs text-haze">
              {firmSfx
                ? "A firm price from Circle StableFX: what you get is fixed. StableFX trades are 2 to 2.5 USDC's worth each, their own limit, and count toward the 5 USDC per hour."
                : 'The price can move a little before it settles; you never get less than "At the least". The same limits apply as everywhere: 1 USDC each, 5 USDC per hour.'}
            </p>
          </Card>
        ) : (
          <Card>
            <form onSubmit={ask} className="space-y-4">
              <Choice label="What to sell" value={sell} onChange={setSell} options={[["USDC", "Dollars to euros"], ["EURC", "Euros to dollars"]]} />
              {stablefx?.quotes && (
                <Choice label="Who prices it" value={provider} onChange={setProvider} options={[["appkit-swap", "App Kit swap (up to 1)"], ["stablefx", stablefx.trades ? "Circle StableFX (2 to 2.5)" : "Circle StableFX (price only)"]]} />
              )}
              <Field id="fx-amount" label={`Amount of ${NAME[sell]} to sell`} inputMode="decimal" placeholder="0.10" value={amount} onChange={(e) => setAmount(e.target.value)} required />
              {error && <Notice tone="bad">{error}</Notice>}
              <Button type="submit" disabled={asking}>
                {asking ? "Asking for a price…" : provider === "stablefx" && !stablefx?.trades ? "Get a StableFX price" : "Get a quote"}
              </Button>
            </form>
          </Card>
        )}

        {data && (
          <Card title="Independent price check">
            {data.oracle.ok ? (
              <p className="text-sm text-mist">
                Arc's price feed ({data.oracle.source}) says 1 EURC is about <span className="font-medium tabular-nums">{data.oracle.eurcInUsdc ?? "?"} USDC</span> (EURC {data.oracle.eurcUsd} and USDC {data.oracle.usdcUsd} in dollars, updated {Math.round(data.oracle.ageS / 60)} min ago). Compare it with the rate in any quote; a big gap means wait.
              </p>
            ) : (
              <p className="text-sm text-mist">Arc's price feed cannot be used just now: {data.oracle.why}</p>
            )}
          </Card>
        )}

        {stablefx && (
          <Card title="Who prices this">
            <p className="text-sm text-mist">Each quote says who priced it. App Kit swap converts up to 1 USDC at a time, at the market price, never below "At the least".</p>
            <p className="mt-2 text-sm text-mist">
              {stablefx.trades
                ? "Circle StableFX, Circle's exchange for businesses, is connected to its test (sandbox) service. Professional traders quote a firm price; you sign to accept, your money goes into Circle's trade contract on Arc, and both sides settle together or not at all. Trades are 2 to 2.5 USDC's worth."
                : stablefx.quotes
                  ? "Circle StableFX, Circle's exchange for businesses, is connected to its test (sandbox) service. You can compare its price for 2 USDC or more. " + (stablefx.needs ?? "")
                  : "Circle StableFX, Circle's exchange for businesses, is not connected: " + (stablefx.needs ?? "") + "."}
            </p>
          </Card>
        )}
      </div>
    </Shell>
  );
}
