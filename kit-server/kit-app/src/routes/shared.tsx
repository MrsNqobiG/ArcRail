import { createFileRoute } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { call, useLoad, useMoneyAction } from "../call.ts";
import { chainName, feeRows, showUsd, showUsdc } from "../core/format.ts";
import type { MoneyAction } from "../core/state.ts";
import { Button, Card, Choice, Field, Notice, Pill, Rows, SecondLook, Select, Shell, Steps } from "../ui.tsx";

export const Route = createFileRoute("/shared")({ component: Shared });

type Fee = { label: string; token: string; amount: string | null };
interface View {
  address: string | null;
  walletProblem: string | null;
  confirmedWei: string | null;
  confirmedUsdWei: string | null;
  pendingWei: string | null;
  chains: { chain: string; confirmedWei: string; pendingWei: string }[] | null;
  arcWei: string | null;
  spendChains: { id: string; name: string }[];
  actions: MoneyAction[];
}
type DepositQuote = { ok: true; id: string; amount: string; wei: string; fees: Fee[] } | { ok: false; message: string };
type DepositResult = { ok: true; action: MoneyAction } | { ok: false; message: string };
type SpendQuote = { ok: true; id: string; to: string; chain: string; amount: string; wei: string; fees: Fee[]; delivery: string; screen?: { decision: string; reasons: string[] } } | { ok: false; message: string };

function Shared() {
  const { data, error, reload } = useLoad<View>("sharedView", {}, 15000);
  const [mode, setMode] = useState<"in" | "out">("in");
  const held = data?.chains?.filter((c) => c.confirmedWei !== "0" || c.pendingWei !== "0") ?? [];
  return (
    <Shell>
      <h1 className="mb-2 font-display text-3xl font-semibold">Shared balance</h1>
      <p className="mb-5 text-sm text-mist">One pot of USDC that can be paid out on many chains. You fill it from your Arc wallet.</p>
      {error && <Notice tone="bad">{error}</Notice>}
      {!data && !error && <p className="text-mist">Loading…</p>}
      {data && (
        <div className="space-y-5">
          {data.walletProblem && <Notice tone="warn">{data.walletProblem}</Notice>}
          <section className="rounded-panel border border-border bg-night p-6">
            <dl className="grid gap-3 sm:grid-cols-2">
              <div>
                <dt className="text-sm text-mist">Ready to use</dt>
                <dd className="mt-1 font-display text-4xl font-semibold tracking-tight">
                  {showUsdc(data.confirmedWei)} <span className="text-xl text-mist">USDC</span>
                  <span className="mt-1 block font-sans text-sm font-normal text-mist">about {showUsd(data.confirmedUsdWei)}</span>
                </dd>
              </div>
              <div className="rounded-xl bg-void px-4 py-3">
                <dt className="text-sm text-haze">Still arriving (not usable yet)</dt>
                <dd className="mt-0.5 text-lg text-ember">{showUsdc(data.pendingWei)}</dd>
              </div>
            </dl>
            {data.chains === null ? (
              <p className="mt-4 text-sm text-ember">The shared balance could not be read just now.</p>
            ) : held.length === 0 ? (
              <p className="mt-4 text-sm text-haze">Nothing held on any of the {data.chains.length} chains yet.</p>
            ) : (
              <table className="mt-5 w-full text-sm">
                <thead className="text-left text-haze">
                  <tr>
                    <th className="py-1 font-normal">Chain</th>
                    <th className="py-1 text-right font-normal">Ready</th>
                    <th className="py-1 text-right font-normal">Arriving</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {held.map((c) => (
                    <tr key={c.chain}>
                      <td className="py-2">{chainName(c.chain)}</td>
                      <td className="py-2 text-right tabular-nums">{showUsdc(c.confirmedWei)}</td>
                      <td className="py-2 text-right tabular-nums text-ember">{showUsdc(c.pendingWei)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>

          <Choice label="What to do" value={mode} onChange={setMode} options={[["in", "Put money in"], ["out", "Pay from it"]]} />
          {mode === "in" ? <Deposit arcWei={data.arcWei} onDone={reload} /> : <Spend chains={data.spendChains} self={data.address} onDone={reload} />}

          {data.actions.length > 0 && (
            <Card title="Recent moves">
              <ul className="divide-y divide-border">
                {data.actions.map((a) => (
                  <li key={a.id} className="flex items-center gap-3 py-3 text-sm">
                    <span className="flex-1">{a.kind === "spend" ? `Paid out on ${chainName(a.chain ?? "")}` : "Into shared balance"}</span>
                    <span className="tabular-nums">{showUsdc(a.wei)}</span>
                    {a.explorerUrl ? (
                      <a href={a.explorerUrl} target="_blank" rel="noreferrer">
                        <Pill status={a.status} />
                      </a>
                    ) : (
                      <Pill status={a.status} />
                    )}
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      )}
    </Shell>
  );
}

function Deposit({ arcWei, onDone }: { arcWei: string | null; onDone: () => void }) {
  const [amount, setAmount] = useState("");
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [quote, setQuote] = useState<Extract<DepositQuote, { ok: true }> | null>(null);
  const [done, setDone] = useState<MoneyAction | null>(null);
  const { steps, busy, run } = useMoneyAction<DepositResult>();

  async function check(e: FormEvent) {
    e.preventDefault();
    setChecking(true);
    setError(null);
    try {
      const q = await call<DepositQuote>("depositQuote", { amount });
      if (q.ok) setQuote(q);
      else setError(q.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setChecking(false);
    }
  }
  async function confirm() {
    if (!quote) return;
    setError(null);
    try {
      const r = await run("depositConfirm", { id: quote.id, amount: quote.amount });
      if (r.ok) {
        setDone(r.action);
        setQuote(null);
        onDone();
      } else setError(r.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    }
  }

  if (done) {
    return (
      <Card>
        <div className="space-y-4">
          <div className="flex items-center gap-3">
            <Pill status={done.status} />
            <span className="text-lg">{showUsdc(done.wei)} USDC into your shared balance</span>
          </div>
          <Steps steps={steps} />
          {done.status === "done" && <Notice tone="good">Sent. It shows under "Still arriving" until Circle confirms it.</Notice>}
          {done.status === "failed" && <Notice tone="bad">Not moved: {done.reason}</Notice>}
          {done.status === "checking" && <Notice tone="warn">We are not sure this went out. Check the wallet on Arc before trying again. {done.reason}</Notice>}
          <div className="flex flex-wrap gap-3">
            {done.explorerUrl && (
              <a href={done.explorerUrl} target="_blank" rel="noreferrer">
                <Button quiet>See it on Arc</Button>
              </a>
            )}
            <Button quiet onClick={() => { setDone(null); setAmount(""); }}>
              Put in more
            </Button>
          </div>
        </div>
      </Card>
    );
  }
  if (quote) {
    return (
      <Card title="Check before you move it">
        <Rows rows={[["From your Arc wallet", <span className="text-lg">{showUsdc(quote.wei)} USDC</span>], ["To", "Your shared balance"], ...feeRows(quote.fees)]} />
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
            {busy ? "Moving…" : "Move it now"}
          </Button>
          <Button quiet onClick={() => setQuote(null)} disabled={busy}>
            Back
          </Button>
        </div>
        <p className="mt-3 text-xs text-haze">To get it back out later, use "Pay from it".</p>
      </Card>
    );
  }
  return (
    <Card title="Put money in from your Arc wallet">
      <form onSubmit={check} className="space-y-4">
        <Field
          id="deposit"
          label="Amount in USDC"
          inputMode="decimal"
          placeholder="0.10"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          hint={`In your Arc wallet: ${showUsdc(arcWei)} USDC. Limits: 1 USDC each, 5 USDC per hour.`}
          required
        />
        {error && <Notice tone="bad">{error}</Notice>}
        <Button type="submit" disabled={checking}>
          {checking ? "Checking…" : "Check and continue"}
        </Button>
      </form>
    </Card>
  );
}

function Spend({ chains, self, onDone }: { chains: { id: string; name: string }[]; self: string | null; onDone: () => void }) {
  const [chain, setChain] = useState(chains[0]?.id ?? "");
  const [to, setTo] = useState(self ?? "");
  const [amount, setAmount] = useState("");
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [quote, setQuote] = useState<Extract<SpendQuote, { ok: true }> | null>(null);
  const [looked, setLooked] = useState(false);
  const [done, setDone] = useState<MoneyAction | null>(null);
  const { steps, busy, run } = useMoneyAction<DepositResult>();

  async function check(e: FormEvent) {
    e.preventDefault();
    setChecking(true);
    setError(null);
    setQuote(null);
    setLooked(false);
    try {
      const q = await call<SpendQuote>("spendQuote", { chain, to, amount });
      if (q.ok) setQuote(q);
      else setError(q.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setChecking(false);
    }
  }
  async function confirm() {
    if (!quote) return;
    setError(null);
    try {
      const r = await run("spendConfirm", { id: quote.id, chain: quote.chain, to: quote.to, amount: quote.amount, reviewed: looked });
      if (r.ok) {
        setDone(r.action);
        setQuote(null);
        onDone();
      } else setError(r.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    }
  }

  if (done) {
    return (
      <Card>
        <div className="space-y-4">
          <div className="flex items-center gap-3">
            <Pill status={done.status} />
            <span className="text-lg">{showUsdc(done.wei)} USDC paid from your shared balance</span>
          </div>
          <Steps steps={steps} />
          {done.status === "done" && <Notice tone="good">Paid on {chainName(done.chain ?? "")}.</Notice>}
          {done.status === "failed" && <Notice tone="bad">Not paid: {done.reason}</Notice>}
          {done.status === "checking" && <Notice tone="warn">We are not sure this went out. Check before trying again. {done.reason}</Notice>}
          <div className="flex flex-wrap gap-3">
            {done.explorerUrl && (
              <a href={done.explorerUrl} target="_blank" rel="noreferrer">
                <Button quiet>See the proof</Button>
              </a>
            )}
            <Button quiet onClick={() => { setDone(null); setAmount(""); }}>
              Pay again
            </Button>
          </div>
        </div>
      </Card>
    );
  }
  if (quote) {
    return (
      <Card title="Check before you pay">
        <Rows
          rows={[
            ["From your shared balance", <span className="text-lg">{showUsdc(quote.wei)} USDC</span>],
            ["To", <span className="break-all font-mono">{quote.to}</span>],
            ["Arrives on", chainName(quote.chain)],
            ...feeRows(quote.fees),
          ]}
        />
        {busy && (
          <div className="mt-4">
            <Steps steps={steps} />
          </div>
        )}
        <SecondLook screen={quote.screen} ticked={looked} onTick={setLooked} />
        {error && (
          <div className="mt-4">
            <Notice tone="bad">{error}</Notice>
          </div>
        )}
        <div className="mt-5 flex flex-wrap gap-3">
          <Button onClick={confirm} disabled={busy || (quote.screen?.decision === "review" && !looked)}>
            {busy ? "Paying…" : "Pay now"}
          </Button>
          <Button quiet onClick={() => setQuote(null)} disabled={busy}>
            Back
          </Button>
        </div>
        <p className="mt-3 text-xs text-haze">
          The fee also comes out of your shared balance. {quote.delivery === "forwarder" ? "Circle delivers this on the other chain. " : ""}A payment cannot be undone.
        </p>
      </Card>
    );
  }
  return (
    <Card title="Pay from your shared balance">
      <form onSubmit={check} className="space-y-4">
        <Select id="chain" label="Pay out on" value={chain} onChange={(e) => setChain(e.target.value)}>
          {chains.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
        <Field id="to" label="Send to (wallet address)" placeholder="0x…" value={to} onChange={(e) => setTo(e.target.value)} autoComplete="off" spellCheck={false} required />
        <Field id="spend" label="Amount in USDC" inputMode="decimal" placeholder="0.10" value={amount} onChange={(e) => setAmount(e.target.value)} required />
        {error && <Notice tone="bad">{error}</Notice>}
        <Button type="submit" disabled={checking}>
          {checking ? "Getting the fees…" : "See the fees"}
        </Button>
      </form>
      <p className="mt-3 text-xs text-haze">Pick Arc Testnet and your own address to bring money back to your wallet. Limits: 1 USDC each, 5 USDC per hour.</p>
    </Card>
  );
}
