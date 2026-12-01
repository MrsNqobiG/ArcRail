import { createFileRoute, Link } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { call, useMoneyAction } from "../call.ts";
import { feeRows, showUsdc } from "../core/format.ts";
import type { MoneyAction } from "../core/state.ts";
import { Button, Card, Choice, Field, Notice, Pill, Rows, Shell, Steps } from "../ui.tsx";

export const Route = createFileRoute("/swap")({ component: Swap });

type Fee = { label: string; token: string; amount: string | null };
type Quote =
  | {
      ok: true;
      id: string;
      tokenIn: string;
      tokenOut: string;
      amount: string;
      wei: string;
      slippageBps: number;
      retryOf: string | null;
      estimatedOut: string;
      minOut: string;
      estimatedOutWei: string | null;
      minOutWei: string | null;
      fees: Fee[];
      provider: string | null;
    }
  | { ok: false; message: string };
type Good = Extract<Quote, { ok: true }>;
type Result = { ok: true; action: MoneyAction } | { ok: false; message: string };

const ONE = 10n ** 18n;
const name = (t: string | undefined) => (t === "CIRBTC" ? "cirBTC" : (t ?? ""));
const rate = (q: Good) =>
  q.estimatedOutWei && BigInt(q.wei) > 0n ? `1 ${q.tokenIn} ≈ ${showUsdc(((BigInt(q.estimatedOutWei) * ONE) / BigInt(q.wei)).toString())} ${name(q.tokenOut)}` : "unknown";

function Swap() {
  const [pair, setPair] = useState<"USDC>EURC" | "EURC>USDC" | "USDC>CIRBTC">("USDC>EURC");
  const [amount, setAmount] = useState("");
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [quote, setQuote] = useState<Good | null>(null);
  const [done, setDone] = useState<MoneyAction | null>(null);
  const { steps, busy, run } = useMoneyAction<Result>();
  const [tokenIn, tokenOut] = pair.split(">") as [string, string];

  async function ask(body: Record<string, unknown>) {
    setChecking(true);
    setError(null);
    try {
      const q = await call<Quote>("swapQuote", body);
      if (q.ok) {
        setQuote(q);
        setDone(null);
      } else setError(q.message);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong.");
    } finally {
      setChecking(false);
    }
  }

  async function confirm() {
    if (!quote) return;
    setError(null);
    try {
      const r = await run("swapConfirm", { id: quote.id, tokenIn: quote.tokenIn, tokenOut: quote.tokenOut, amount: quote.amount, ...(quote.retryOf ? { retryOf: quote.retryOf } : {}) });
      if (r.ok) {
        setDone(r.action);
        setQuote(null);
      } else setError(r.message);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong.");
    }
  }

  return (
    <Shell>
      <h1 className="mb-5 font-display text-3xl font-semibold">Swap</h1>
      {done ? (
        <Card>
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <Pill status={done.status} />
              <span className="text-lg">
                {showUsdc(done.wei)} {done.tokenIn} → {done.amountOut ? `${done.amountOut} ` : ""}
                {name(done.tokenOut)}
              </span>
            </div>
            <Steps steps={steps} />
            {done.status === "done" && <Notice tone="good">Swapped. It is final on Arc.</Notice>}
            {done.status === "failed" && <Notice tone="bad">Not swapped: {done.reason}</Notice>}
            {done.status === "checking" && (
              <Notice tone="warn">We are not sure this swap went through. Check the wallet on Arc before trying again. {done.reason}</Notice>
            )}
            {error && <Notice tone="bad">{error}</Notice>}
            <div className="flex flex-wrap gap-3">
              {done.status === "failed" && done.retryAtBps && (
                <Button
                  disabled={checking}
                  onClick={() => ask({ tokenIn: done.tokenIn, tokenOut: done.tokenOut, amount: showUsdc(done.wei).replaceAll(",", ""), retryOf: done.id })}
                >
                  {checking ? "Checking…" : "Try once more, allowing 10% price movement"}
                </Button>
              )}
              {done.explorerUrl && (
                <a href={done.explorerUrl} target="_blank" rel="noreferrer">
                  <Button quiet>See it on Arc</Button>
                </a>
              )}
              <Button quiet onClick={() => { setDone(null); setAmount(""); }}>
                New swap
              </Button>
              <Link to="/">
                <Button quiet>Home</Button>
              </Link>
            </div>
            {done.status === "failed" && done.retryAtBps && (
              <p className="text-xs text-haze">Testnet pools are small, so swaps can fail. One retry is allowed, and it counts against your limits again.</p>
            )}
          </div>
        </Card>
      ) : quote ? (
        <Card title={quote.retryOf ? "Check the retry before you swap" : "Check before you swap"}>
          <Rows
            rows={[
              ["You pay", <span className="text-lg">{showUsdc(quote.wei)} {quote.tokenIn}</span>],
              ["You get about", <span className="text-lg">{quote.tokenOut === "CIRBTC" ? quote.estimatedOut : showUsdc(quote.estimatedOutWei)} {name(quote.tokenOut)}</span>],
              ["At the least", `${quote.tokenOut === "CIRBTC" ? quote.minOut : showUsdc(quote.minOutWei)} ${name(quote.tokenOut)}`],
              ["Rate", rate(quote)],
              ["Price may move by up to", `${quote.slippageBps / 100}%`],
              ...feeRows(quote.fees),
            ]}
          />
          {busy && (
            <div className="mt-4">
              <Steps steps={steps} />
            </div>
          )}
          {error && (
            <div className="mt-4">
              <Notice tone="bad">{error}</Notice>
            </div>
          )}
          <div className="mt-5 flex flex-wrap gap-3">
            <Button onClick={confirm} disabled={busy}>
              {busy ? "Swapping…" : "Swap now"}
            </Button>
            <Button quiet onClick={() => setQuote(null)} disabled={busy}>
              Back
            </Button>
          </div>
          <p className="mt-3 text-xs text-haze">
            The estimate is not a promise: you get at least the amount shown or the swap is cancelled. It runs through a swap service
            {quote.provider ? ` (${quote.provider})` : ""} chosen by Circle, and that service's terms apply. A swap cannot be undone.
          </p>
        </Card>
      ) : (
        <Card>
          <form
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              void ask({ tokenIn, tokenOut, amount });
            }}
            className="space-y-4"
          >
            <Choice label="Direction" value={pair} onChange={setPair} options={[["USDC>EURC", "USDC → EURC"], ["EURC>USDC", "EURC → USDC"], ["USDC>CIRBTC", "USDC → cirBTC"]]} />
            <Field
              id="amount"
              label={`Amount in ${tokenIn}`}
              inputMode="decimal"
              placeholder="0.10"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              hint="Limits: worth 1 USDC each, 5 USDC per hour. Dollars to euros, on Arc testnet."
              required
            />
            {error && <Notice tone="bad">{error}</Notice>}
            <Button type="submit" disabled={checking}>
              {checking ? "Getting the price…" : "See the price"}
            </Button>
          </form>
        </Card>
      )}
    </Shell>
  );
}
