import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState, type FormEvent } from "react";
import { call, useLoad, useMoneyAction } from "../call.ts";
import { chainName, feeRows, showUsdc } from "../core/format.ts";
import type { MoneyAction } from "../core/state.ts";
import { Button, Card, Choice, Field, Notice, Pill, Rows, Select, Shell, Steps } from "../ui.tsx";

export const Route = createFileRoute("/bridge")({ component: Bridge });

type Fee = { label: string; token: string; amount: string | null };
interface View {
  address: string | null;
  walletProblem: string | null;
  chains: { id: string; name: string }[];
}
type Quote =
  | { ok: true; direction: "in" | "out"; from: string; to: string; amount: string; fees: Fee[]; canSend: boolean; id: string | null; why: string }
  | { ok: false; message: string };

function Bridge() {
  const { data, error: loadError } = useLoad<View>("bridgeView");
  const [direction, setDirection] = useState<"in" | "out">("in");
  const [chain, setChain] = useState("");
  const [amount, setAmount] = useState("");
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [quote, setQuote] = useState<Extract<Quote, { ok: true }> | null>(null);

  const [done, setDone] = useState<MoneyAction | null>(null);
  const { steps, busy, run } = useMoneyAction<{ ok: true; action: MoneyAction } | { ok: false; message: string }>();

  async function confirm() {
    if (!quote?.id) return;
    setError(null);
    try {
      const r = quote.direction === "out" ? await run("outConfirm", { id: quote.id, chain: quote.to, amount: quote.amount }) : await run("bridgeConfirm", { id: quote.id, chain: quote.from, amount: quote.amount });
      if (r.ok) {
        setDone(r.action);
        setQuote(null);
      } else setError(r.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    }
  }

  useEffect(() => {
    if (!chain && data?.chains.length) setChain((data.chains.find((c) => c.id === "Ethereum_Sepolia") ?? data.chains[0]!).id);
  }, [chain, data]);

  async function check(e: FormEvent) {
    e.preventDefault();
    setChecking(true);
    setError(null);
    setQuote(null);
    setDone(null);
    try {
      let q = await call<Quote>("bridgeQuote", { direction, chain, amount });
      if (q.ok && direction === "out") {
        // Out of Arc can be done for real when it passes the limits and the wallet exists on that chain.
        const real = await call<{ ok: true; id: string } | { ok: false; message: string }>("outQuote", { chain, amount });
        q = real.ok ? { ...q, canSend: true, id: real.id, why: "" } : { ...q, canSend: false, id: null, why: "This is a quote only. " + real.message };
      }
      if (q.ok) setQuote(q);
      else setError(q.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setChecking(false);
    }
  }

  return (
    <Shell>
      <h1 className="mb-2 font-display text-3xl font-semibold">Bridge</h1>
      <p className="mb-5 text-sm text-mist">Move USDC between Arc and another chain. Either way can be done for real, up to 1 USDC. Out of Arc only goes to your own address on a chain where your wallet is switched on.</p>
      {loadError && <Notice tone="bad">{loadError}</Notice>}
      {data?.walletProblem && <Notice tone="warn">{data.walletProblem}</Notice>}
      <Card>
        <form onSubmit={check} className="space-y-4">
          <Choice
            label="Direction"
            value={direction}
            onChange={(d) => {
              setDirection(d);
              setQuote(null);
            }}
            options={[["in", "Into Arc"], ["out", "Out of Arc"]]}
          />
          <Select id="chain" label={direction === "in" ? "From which chain" : "To which chain"} value={chain} onChange={(e) => setChain(e.target.value)}>
            {(data?.chains ?? []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
          <Field
            id="amount"
            label="Amount in USDC"
            inputMode="decimal"
            placeholder="1.00"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            hint={`${data?.chains.length ?? 0} chains listed by Circle's kit. A quote sends nothing.`}
            required
          />
          {error && <Notice tone="bad">{error}</Notice>}
          <Button type="submit" disabled={checking || !chain}>
            {checking ? "Getting the quote…" : "Get a quote"}
          </Button>
        </form>
        {quote && (
          <div className="mt-5 space-y-4 border-t border-border pt-5">
            <Rows
              rows={[
                ["Amount", <span className="text-lg">{quote.amount.replace(/0{1,4}$/, "")} USDC</span>],
                ["From", chainName(quote.from)],
                ["To", chainName(quote.to)],
                ["Arrives at", "Your own wallet address"],
                ...feeRows(quote.fees),
              ]}
            />
            {quote.canSend ? (
              <>
                {busy && <Steps steps={steps} />}
                <div className="flex flex-wrap gap-3">
                  <Button onClick={confirm} disabled={busy}>
                    {busy ? "Bridging…" : quote.direction === "out" ? "Bridge it out now" : "Bridge it in now"}
                  </Button>
                </div>
                <p className="text-xs text-haze">
                  {quote.direction === "out" ? "It goes to your own address on " + chainName(quote.to) + "." : "This needs test USDC and a little test ETH at your wallet address on " + chainName(quote.from) + "."} It can take a few minutes. A bridge cannot be undone.
                </p>
              </>
            ) : (
              <Notice tone="warn">{quote.why}</Notice>
            )}
          </div>
        )}
        {done && (
          <div className="mt-5 space-y-4 border-t border-border pt-5">
            <div className="flex items-center gap-3">
              <Pill status={done.status} />
              <span className="text-lg">{showUsdc(done.wei)} USDC {done.kind === "bridge-out" ? "to" : "from"} {chainName(done.chain ?? "")}</span>
            </div>
            <Steps steps={steps} />
            {done.status === "done" && <Notice tone="good">Bridged.{done.kind === "bridge-out" ? "" : " Your Arc wallet balance will show it."}</Notice>}
            {done.status === "failed" && <Notice tone="bad">Not bridged: {done.reason}</Notice>}
            {done.status === "checking" && <Notice tone="warn">{done.reason} Do not start it again; check your wallet first.</Notice>}
            {done.explorerUrl && (
              <a href={done.explorerUrl} target="_blank" rel="noreferrer">
                <Button quiet>See the proof</Button>
              </a>
            )}
          </div>
        )}
      </Card>
    </Shell>
  );
}
