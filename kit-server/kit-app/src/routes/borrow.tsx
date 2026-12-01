import { createFileRoute } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { call, useLoad, useMoneyAction } from "../call.ts";
import { feeRows, healthWords, showApy, showUsdc } from "../core/format.ts";
import { Mini } from "../mini.tsx";
import type { MoneyAction } from "../core/state.ts";
import { Button, Card, Field, Notice, Pill, Rows, Shell, Steps } from "../ui.tsx";

export const Route = createFileRoute("/borrow")({ component: Borrow });

type Fee = { label: string; token: string; amount: string | null };
interface Loan {
  loanId: string;
  owed: string | null;
  collateral: string | null;
  band: string | null;
  healthFactor: number | null;
  ltv: number | null;
  liquidationPrice: string | null;
}
interface View {
  walletProblem: string | null;
  market: { marketId: string; borrowApy: number | null; lltv: number | null } | null;
  marketsKnown: boolean;
  loanWallet: string | null;
  loanKind: "sca" | "key" | null;
  keyWallet: string | null;
  keyWalletWei: string | null;
  resumable: string[];
  cirbtc: string | null;
  arcWei: string | null;
  loans: Loan[] | null;
  actions: MoneyAction[];
}
type Quote =
  | {
      ok: true;
      id: string | null;
      refused: string | null;
      market: string;
      amount: string;
      wei: string;
      collateral: string;
      band: string;
      healthFactor: number | null;
      ltv: number | null;
      liquidationPrice: string | null;
      fees: Fee[];
    }
  | { ok: false; message: string };
type Result = { ok: true; action: MoneyAction } | { ok: false; message: string };
type Check = { ok: true; id: string; loanId: string; amount?: string; wei: string; fees?: Fee[] } | { ok: false; message: string };

const pct = (v: number | null) => (v === null ? "unknown" : `${(v * 100).toFixed(1)}%`);
const num = (v: number | null) => (v === null ? "unknown" : v.toFixed(2));
const WORDS: Record<string, string> = { "loan-open": "Borrow", "loan-repay": "Repay", "loan-close": "Close a loan" };

function Borrow() {
  const { data, error: loadError, reload } = useLoad<View>("borrowView", {}, 20000);
  const [amount, setAmount] = useState("");
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [quote, setQuote] = useState<Extract<Quote, { ok: true }> | null>(null);
  const [done, setDone] = useState<MoneyAction | null>(null);
  const [pending, setPending] = useState<{ kind: "repay" | "close"; id: string; loanId: string; amount?: string; wei: string; fees: Fee[] } | null>(null);
  const { steps, busy, run } = useMoneyAction<Result>();

  async function attempt<T>(fn: () => Promise<T>): Promise<T | null> {
    setError(null);
    try {
      return await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
      return null;
    }
  }
  async function check(e: FormEvent) {
    e.preventDefault();
    if (!data?.market) return;
    setChecking(true);
    setDone(null);
    const q = await attempt(() => call<Quote>("loanQuote", { market: data.market!.marketId, amount }));
    if (q?.ok) setQuote(q);
    else if (q) setError(q.message);
    setChecking(false);
  }
  async function finish(r: Result | null) {
    if (r?.ok) {
      setDone(r.action);
      setQuote(null);
      reload();
    } else if (r) setError(r.message);
  }
  const open = () => quote?.id && attempt(() => run("loanOpen", { id: quote.id!, market: quote.market, amount: quote.amount })).then(finish);
  async function repay(loanId: string, value: string) {
    const c = await attempt(() => call<Check>("loanRepayCheck", { loanId, amount: value }));
    if (!c) return;
    if (!c.ok) return setError(c.message);
    setPending({ kind: "repay", id: c.id, loanId, amount: c.amount ?? value, wei: c.wei, fees: c.fees ?? [] });
  }
  async function close(loanId: string) {
    const c = await attempt(() => call<Check>("loanCloseCheck", { loanId }));
    if (!c) return;
    if (!c.ok) return setError(c.message);
    setPending({ kind: "close", id: c.id, loanId, wei: c.wei, fees: c.fees ?? [] });
  }
  async function confirmPending() {
    if (!pending) return;
    const p = pending;
    const r = await attempt(() => (p.kind === "repay" ? run("loanRepay", { id: p.id, loanId: p.loanId, amount: p.amount ?? "" }) : run("loanClose", { id: p.id, loanId: p.loanId })));
    setPending(null);
    await finish(r);
  }

  return (
    <Shell>
      <h1 className="mb-2 font-display text-3xl font-semibold">Borrow</h1>
      <p className="mb-5 text-sm text-mist">Borrow USDC against test Bitcoin (cirBTC) you hold. The Bitcoin is locked until you pay the loan back.</p>
      {loadError && <Notice tone="bad">{loadError}</Notice>}
      {!data && !loadError && <p className="text-mist">Loading…</p>}
      {data && (
        <div className="space-y-5">
          {data.walletProblem && <Notice tone="warn">{data.walletProblem}</Notice>}
          <section className="rounded-panel border border-border bg-night p-6">
            <dl className="grid gap-3 text-sm sm:grid-cols-3">
              <div className="rounded-xl bg-void px-4 py-3">
                <dt className="text-haze">{data.loanWallet ? "cirBTC in the loan wallet" : "cirBTC in your wallet"}</dt>
                <dd className="mt-0.5 text-lg">{data.cirbtc ?? "unknown"}</dd>
              </div>
              <div className="rounded-xl bg-void px-4 py-3">
                <dt className="text-haze">Cost of borrowing</dt>
                <dd className="mt-0.5 text-lg">{showApy(data.market?.borrowApy)} a year</dd>
              </div>
              <div className="rounded-xl bg-void px-4 py-3">
                <dt className="text-haze">Sold off if the loan passes</dt>
                <dd className="mt-0.5 text-lg">{pct(data.market?.lltv ?? null)} of the Bitcoin's value</dd>
              </div>
            </dl>
            {!data.market && (
              <p className="mt-4 text-sm text-ember">{data.marketsKnown ? "Circle lists no USDC-against-cirBTC market on Arc testnet right now." : "The market could not be read just now."}</p>
            )}
            {data.cirbtc !== null && /^0\.0+$/.test(data.cirbtc) && <p className="mt-4 text-sm text-haze">You hold no cirBTC yet, so you can see a quote but not borrow.</p>}
          </section>

          {error && <Notice tone="bad">{error}</Notice>}
          {pending && !busy && (
            <Card title={pending.kind === "repay" ? "Check before you repay" : "Check before you close this loan"}>
              <Rows
                rows={[
                  [pending.kind === "repay" ? "You repay" : "You repay what is left", <span className="text-lg">{showUsdc(pending.wei)} USDC</span>],
                  ...(pending.kind === "close" ? ([["You get back", "Your locked cirBTC"]] as const) : []),
                  ...feeRows(pending.fees),
                ]}
              />
              <div className="mt-5 flex flex-wrap gap-3">
                <Button onClick={confirmPending}>{pending.kind === "repay" ? "Repay now" : "Pay it all and close"}</Button>
                <Button quiet onClick={() => setPending(null)}>
                  Back
                </Button>
              </div>
              <p className="mt-3 text-xs text-haze">The fee is an estimate and can be well off when the network is busy. This cannot be undone.</p>
            </Card>
          )}
          {busy && (
            <Card title="Working on it">
              <Steps steps={steps} />
            </Card>
          )}
          {done && (
            <Card>
              <div className="space-y-4">
                <div className="flex items-center gap-3">
                  <Pill status={done.status} />
                  <span className="text-lg">
                    {WORDS[done.kind] ?? done.kind}: {showUsdc(done.wei)} USDC
                  </span>
                </div>
                <Steps steps={steps} />
                {done.status === "failed" && <Notice tone="bad">Not done: {done.reason}</Notice>}
                {done.status === "checking" && <Notice tone="warn">We are not sure this went through. Check before trying again. {done.reason}</Notice>}
              </div>
            </Card>
          )}

          <LoanWallet address={data.loanWallet} kind={data.loanKind} keyWallet={data.keyWallet} keyWalletWei={data.keyWalletWei} onDone={reload} />

          <Card title="Your loans">
            {data.loans === null ? (
              <p className="text-sm text-ember">Your loans could not be read just now.</p>
            ) : data.loans.length === 0 ? (
              <p className="text-sm text-haze">No open loans.</p>
            ) : (
              <ul className="space-y-4">
                {data.loans.map((l) => (
                  <li key={l.loanId} className="rounded-xl bg-void p-4">
                    <Rows
                      rows={[
                        ["You owe", <span className="text-lg">{l.owed ?? "unknown"} USDC</span>],
                        ["Bitcoin locked", `${l.collateral ?? "unknown"} cirBTC`],
                        ["Health", `${healthWords(l.band)} (${num(l.healthFactor)})`],
                        ["Borrowed against its value", pct(l.ltv)],
                        ["Sold off if Bitcoin falls to", l.liquidationPrice ? `${l.liquidationPrice} USDC` : "unknown"],
                      ]}
                    />
                    <RepayRow disabled={busy} onRepay={(v) => repay(l.loanId, v)} onClose={() => close(l.loanId)} />
                    <LoanExtras loanId={l.loanId} onDone={reload} />
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card title="New loan">
            <form onSubmit={check} className="space-y-4">
              <Field id="amount" label="Amount to borrow in USDC" inputMode="decimal" placeholder="0.50" value={amount} onChange={(e) => setAmount(e.target.value)} hint="Limit: 1 USDC a loan. Circle works out how much Bitcoin to lock." required />
              <Button type="submit" disabled={checking || !data.market}>
                {checking ? "Getting the quote…" : "See what it takes"}
              </Button>
            </form>
            {quote && (
              <div className="mt-5 space-y-4 border-t border-border pt-5">
                <Rows
                  rows={[
                    ["You borrow", <span className="text-lg">{showUsdc(quote.wei)} USDC</span>],
                    ["Bitcoin locked", `${quote.collateral} cirBTC`],
                    ["Health at the start", `${healthWords(quote.band)} (${num(quote.healthFactor)})`],
                    ["Borrowed against its value", pct(quote.ltv)],
                    ["Sold off if Bitcoin falls to", quote.liquidationPrice ? `${quote.liquidationPrice} USDC` : "unknown"],
                    ...feeRows(quote.fees),
                  ]}
                />
                {quote.refused ? (
                  <Notice tone="warn">This is a quote only. {quote.refused}</Notice>
                ) : (
                  <>
                    <Button onClick={open} disabled={busy}>
                      {busy ? "Borrowing…" : "Borrow now"}
                    </Button>
                    <p className="text-xs text-haze">If Bitcoin's price falls far enough the lending market sells your locked Bitcoin to cover the loan. The app does not watch for that for you yet.</p>
                  </>
                )}
              </div>
            )}
          </Card>

          {data.actions.length > 0 && (
            <Card title="Recent loan moves">
              <ul className="divide-y divide-border">
                {data.actions.map((a) => (
                  <li key={a.id} className="flex items-center gap-3 py-3 text-sm">
                    <span className="flex-1">{WORDS[a.kind] ?? a.kind}</span>
                    <span className="tabular-nums">{showUsdc(a.wei)}</span>
                    <Pill status={a.status} />
                    {data.resumable.includes(a.id) && (
                      <Button quiet disabled={busy} onClick={() => attempt(() => run("loanResume", { id: a.id })).then(finish)}>
                        Pick it up again
                      </Button>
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

const health = (c: { band?: string; healthFactor?: number | null; ltv?: number | null; liquidationPrice?: string | null }): (readonly [string, string])[] => [
  ["Health after", healthWords(c.band) + " (" + num(c.healthFactor ?? null) + ")"],
  ["Borrowed against its value", pct(c.ltv ?? null)],
  ["Sold off if Bitcoin falls to", c.liquidationPrice ? c.liquidationPrice + " USDC" : "unknown"],
];

/** The app's own wallet for loans: money in, buy the Bitcoin to lock, money back out. */
function LoanWallet({ address, kind, keyWallet, keyWalletWei, onDone }: { address: string | null; kind: "sca" | "key" | null; keyWallet: string | null; keyWalletWei: string | null; onDone: () => void }) {
  const [f, setF] = useState<Record<string, string>>({});
  const amount = (k: string) => <Field id={k} label="Amount in USDC" inputMode="decimal" placeholder="0.50" value={f[k] ?? ""} onChange={(e) => setF((v) => ({ ...v, [k]: e.target.value }))} required />;
  if (!address) return null;
  return (
    <>
      <Notice tone="warn">
        {kind === "sca" ? (
          <>
            Loans run from a separate loan wallet: a smart-contract wallet held at Circle, like your main wallet. Its address is <span className="break-all font-mono">{address}</span>. The same limits apply to everything it does.
          </>
        ) : (
          <>
            This app made a separate loan wallet (address <span className="break-all font-mono">{address}</span>), but Circle's lending refuses it: a loan needs a smart-contract wallet at Circle, which has not been created.
          </>
        )}
      </Notice>
      <Mini title="1. Put USDC in the loan wallet" note="Moves USDC from your main wallet. It pays the loan's fees and buys the Bitcoin to lock." body={{ amount: f.fund ?? "" }} check="loanFundCheck" confirm="loanFund" checkLabel="Check and continue" confirmLabel="Move it now" onDone={onDone}>
        {amount("fund")}
      </Mini>
      <Mini
        title="2. Buy the Bitcoin to lock"
        note="The loan wallet swaps some of its USDC for test Bitcoin (cirBTC)."
        body={{ amount: f.buy ?? "" }}
        check="loanBuyCheck"
        confirm="loanBuy"
        checkLabel="See the price"
        confirmLabel="Buy now"
        rows={(c) => [["You get about", (c.estimatedOut ?? "unknown") + " cirBTC"], ["At the least", (c.minOut ?? "unknown") + " cirBTC"]]}
        onDone={onDone}
      >
        {amount("buy")}
      </Mini>
      <Mini title="Send USDC back to your main wallet" note="Moves USDC out of the loan wallet, for example after borrowing." body={{ amount: f.sweep ?? "" }} check="loanSweepCheck" confirm="loanSweep" checkLabel="Check and continue" confirmLabel="Send it now" onDone={onDone}>
        {amount("sweep")}
      </Mini>
      {keyWallet && (
        <Mini
          title="Bring back the old key wallet's USDC"
          note={"An earlier loan wallet (" + keyWallet + ") could not borrow. It still holds " + showUsdc(keyWalletWei) + " USDC."}
          body={{ from: "key", amount: f.keySweep ?? "" }}
          check="loanSweepCheck"
          confirm="loanSweep"
          checkLabel="Check and continue"
          confirmLabel="Send it now"
          onDone={onDone}
        >
          {amount("keySweep")}
        </Mini>
      )}
    </>
  );
}

/** Borrow more, lock more Bitcoin, or take some back, on one open loan. */
function LoanExtras({ loanId, onDone }: { loanId: string; onDone: () => void }) {
  const [f, setF] = useState<Record<string, string>>({});
  const field = (k: string, label: string, placeholder: string) => <Field id={k + loanId} label={label} inputMode="decimal" placeholder={placeholder} value={f[k] ?? ""} onChange={(e) => setF((v) => ({ ...v, [k]: e.target.value }))} required />;
  return (
    <div className="mt-4 space-y-4">
      <Mini title="Borrow more on this loan" note="The whole loan stays at 1 USDC or less." body={{ loanId, amount: f.more ?? "" }} check="loanMoreCheck" confirm="loanMore" checkLabel="See what it takes" confirmLabel="Borrow now" rows={health} onDone={onDone}>
        {field("more", "Amount in USDC", "0.10")}
      </Mini>
      <Mini title="Lock more Bitcoin" note="Makes the loan safer." body={{ loanId, amount: f.add ?? "" }} check="loanAddCheck" confirm="loanAdd" checkLabel="Check and continue" confirmLabel="Lock it now" rows={(c) => [["You lock", (c.amount ?? "") + " cirBTC"], ...health(c)]} onDone={onDone}>
        {field("add", "Amount in cirBTC", "0.000001")}
      </Mini>
      <Mini
        title="Take some Bitcoin back"
        note="Only if the loan stays safe. Circle may repay part of the loan to keep it so."
        body={{ loanId, amount: f.take ?? "" }}
        check="loanTakeCheck"
        confirm="loanTake"
        checkLabel="See what it takes"
        confirmLabel="Take it back now"
        rows={(c) => [["You get back", (c.amount ?? "") + " cirBTC"], ["Repaid as part of this", showUsdc(c.wei ?? "0") + " USDC"], ...health(c)]}
        onDone={onDone}
      >
        {field("take", "Amount in cirBTC", "0.000001")}
      </Mini>
    </div>
  );
}

function RepayRow({ disabled, onRepay, onClose }: { disabled: boolean; onRepay: (amount: string) => void; onClose: () => void }) {
  const [value, setValue] = useState("");
  return (
    <form
      className="mt-4 flex flex-wrap items-end gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        onRepay(value);
      }}
    >
      <div className="min-w-40 flex-1">
        <Field id="repay" label="Repay (USDC)" inputMode="decimal" placeholder="0.10" value={value} onChange={(e) => setValue(e.target.value)} required />
      </div>
      <Button type="submit" quiet disabled={disabled}>
        Repay
      </Button>
      <Button type="button" quiet disabled={disabled} onClick={onClose}>
        Pay it all and close
      </Button>
    </form>
  );
}
