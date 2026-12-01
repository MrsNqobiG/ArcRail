import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState, type FormEvent } from "react";
import { call, useLoad, useMoneyAction } from "../call.ts";
import { feeRows, showApy, showUsdc } from "../core/format.ts";
import type { MoneyAction } from "../core/state.ts";
import { Button, Card, Choice, Field, Notice, Pill, Rows, Shell, Steps } from "../ui.tsx";

export const Route = createFileRoute("/earn")({ component: Earn });

type Fee = { label: string; token: string; amount: string | null };
interface Vault {
  address: string;
  name: string;
  protocol: string;
  apy: number | null;
  heldWei: string | null;
}
interface View {
  walletProblem: string | null;
  arcWei: string | null;
  vaults: Vault[] | null;
  heldWei: string | null;
  actions: MoneyAction[];
}
type Quote = { ok: true; id: string; direction: "in" | "out"; vault: string; amount: string; wei: string; fees: Fee[] } | { ok: false; message: string };
type Result = { ok: true; action: MoneyAction } | { ok: false; message: string };

function Earn() {
  const { data, error: loadError, reload } = useLoad<View>("earnView", {}, 20000);
  const [vault, setVault] = useState("");
  const [direction, setDirection] = useState<"in" | "out">("in");
  const [amount, setAmount] = useState("");
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [quote, setQuote] = useState<Extract<Quote, { ok: true }> | null>(null);
  const [done, setDone] = useState<MoneyAction | null>(null);
  const { steps, busy, run } = useMoneyAction<Result>();

  useEffect(() => {
    if (!vault && data?.vaults?.length) setVault(data.vaults[0]!.address);
  }, [vault, data]);
  const chosen = data?.vaults?.find((v) => v.address === vault);

  async function check(e: FormEvent) {
    e.preventDefault();
    setChecking(true);
    setError(null);
    try {
      const q = await call<Quote>("earnQuote", { direction, vault, amount });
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
      const r = await run("earnConfirm", { id: quote.id, direction: quote.direction, vault: quote.vault, amount: quote.amount });
      if (r.ok) {
        setDone(r.action);
        setQuote(null);
        reload();
      } else setError(r.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    }
  }

  return (
    <Shell>
      <h1 className="mb-2 font-display text-3xl font-semibold">Earn</h1>
      <p className="mb-5 text-sm text-mist">Put USDC you are not using into a vault that pays a yearly rate, and take it out when you need it.</p>
      {loadError && <Notice tone="bad">{loadError}</Notice>}
      {!data && !loadError && <p className="text-mist">Loading the vaults…</p>}
      {data && (
        <div className="space-y-5">
          {data.walletProblem && <Notice tone="warn">{data.walletProblem}</Notice>}
          <section className="rounded-panel border border-border bg-night p-6">
            <p className="text-sm text-mist">In vaults now</p>
            <p className="mt-1 font-display text-4xl font-semibold tracking-tight">
              {showUsdc(data.heldWei)} <span className="text-xl text-mist">USDC</span>
            </p>
            {data.vaults === null ? (
              <p className="mt-4 text-sm text-ember">The vault list could not be read just now.</p>
            ) : (
              <div role="radiogroup" aria-label="Vault" className="mt-5 space-y-2">
                {data.vaults.map((v) => (
                  <button
                    key={v.address}
                    type="button"
                    role="radio"
                    aria-checked={v.address === vault}
                    onClick={() => {
                      setVault(v.address);
                      setQuote(null);
                    }}
                    className={`flex w-full items-center gap-4 rounded-xl border px-4 py-3 text-left focus-visible:outline-2 focus-visible:outline-rail ${
                      v.address === vault ? "border-rail bg-dusk" : "border-border bg-void hover:bg-dusk"
                    }`}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{v.name}</span>
                      <span className="text-xs text-haze">You hold {showUsdc(v.heldWei)} USDC</span>
                    </span>
                    <span className="text-right">
                      <span className="block text-lg text-sky">{showApy(v.apy)}</span>
                      <span className="text-xs text-haze">a year</span>
                    </span>
                  </button>
                ))}
              </div>
            )}
            <p className="mt-3 text-xs text-haze">Rates move and are not a promise. These are test vaults on Arc testnet.</p>
          </section>

          {done ? (
            <Card>
              <div className="space-y-4">
                <div className="flex items-center gap-3">
                  <Pill status={done.status} />
                  <span className="text-lg">
                    {showUsdc(done.wei)} USDC {done.kind === "earn-in" ? "into the vault" : "back to your wallet"}
                  </span>
                </div>
                <Steps steps={steps} />
                {done.status === "done" && <Notice tone="good">Done. It is final on Arc.</Notice>}
                {done.status === "failed" && <Notice tone="bad">Not moved: {done.reason}</Notice>}
                {done.status === "checking" && <Notice tone="warn">We are not sure this went through. Check before trying again. {done.reason}</Notice>}
                <div className="flex flex-wrap gap-3">
                  {done.explorerUrl && (
                    <a href={done.explorerUrl} target="_blank" rel="noreferrer">
                      <Button quiet>See it on Arc</Button>
                    </a>
                  )}
                  <Button quiet onClick={() => { setDone(null); setAmount(""); }}>
                    Do another
                  </Button>
                </div>
              </div>
            </Card>
          ) : quote ? (
            <Card title="Check before you move it">
              <Rows
                rows={[
                  [quote.direction === "in" ? "Into the vault" : "Out of the vault", <span className="text-lg">{showUsdc(quote.wei)} USDC</span>],
                  ["Vault", chosen?.name ?? "the one you picked"],
                  ["Rate now", `${showApy(chosen?.apy)} a year`],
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
                  {busy ? "Moving…" : "Move it now"}
                </Button>
                <Button quiet onClick={() => setQuote(null)} disabled={busy}>
                  Back
                </Button>
              </div>
              <p className="mt-3 text-xs text-haze">The fee is an estimate and can be well off when the network is busy; it can be more than the amount itself. This cannot be undone, but you can move the money back.</p>
            </Card>
          ) : (
            <Card>
              <form onSubmit={check} className="space-y-4">
                <Choice label="What to do" value={direction} onChange={setDirection} options={[["in", "Put money in"], ["out", "Take money out"]]} />
                <Field
                  id="amount"
                  label="Amount in USDC"
                  inputMode="decimal"
                  placeholder="0.10"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  hint={
                    direction === "in"
                      ? `In your Arc wallet: ${showUsdc(data.arcWei)} USDC. Limits: 1 USDC each, 5 USDC per hour.`
                      : `You hold ${showUsdc(chosen?.heldWei)} USDC in this vault. Taking money out has no limit.`
                  }
                  required
                />
                {error && <Notice tone="bad">{error}</Notice>}
                <Button type="submit" disabled={checking || !vault}>
                  {checking ? "Checking…" : "Check and continue"}
                </Button>
              </form>
            </Card>
          )}

          {data.actions.length > 0 && (
            <Card title="Recent vault moves">
              <ul className="divide-y divide-border">
                {data.actions.map((a) => (
                  <li key={a.id} className="flex items-center gap-3 py-3 text-sm">
                    <span className="flex-1">{a.kind === "earn-in" ? "Into a vault" : "Out of a vault"}</span>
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
