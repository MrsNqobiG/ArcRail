import { createFileRoute, Link } from "@tanstack/react-router";
import { healthWords, shortAddress, showCirbtc, showUsd, showUsdc } from "../core/format.ts";
import type { MoneyAction, Payout, PayRequest, Received } from "../core/state.ts";
import { useLoad } from "../call.ts";
import { Button, Card, Notice, Pill, Shell } from "../ui.tsx";

export const Route = createFileRoute("/")({ component: Home });

interface HomeData {
  address: string | null;
  walletProblem: string | null;
  arcWei: string | null;
  unifiedWei: string | null;
  totalWei: string | null;
  pendingWei: string | null;
  eurcWei: string | null;
  cirbtcSats: string | null;
  eurcUsdWei: string | null;
  vaultWei: string | null;
  loanWarnings: { loanId: string; band: string | null; urgent: boolean }[] | null;
  arcUsdWei: string | null;
  unifiedUsdWei: string | null;
  allUsdWei: string | null;
  actions: MoneyAction[];
  hourSpentWei: string;
  synced: boolean;
  explorer: string;
  faucet: string;
  requests: PayRequest[];
  unmatched: Received[];
  payouts: Payout[];
}

function Home() {
  const { data, error } = useLoad<HomeData>("home", {}, 8000);
  return (
    <Shell>
      {error && <Notice tone="bad">{error}</Notice>}
      {!data && !error && <p className="text-mist">Loading your money…</p>}
      {data && (
        <div className="space-y-5">
          {data.walletProblem && (
            <Notice tone="warn">{data.walletProblem} You can look around, but nothing can be sent.</Notice>
          )}
          {data.loanWarnings === null && <Notice tone="warn">Your loans could not be checked just now.</Notice>}
          {data.loanWarnings?.map((w) => (
            <Notice key={w.loanId} tone={w.urgent ? "bad" : "warn"}>
              A loan needs attention: its health is "{healthWords(w.band)}".{" "}
              <Link to="/borrow" className="underline">
                Open Borrow
              </Link>
            </Notice>
          ))}
          <section className="rounded-panel border border-border bg-night p-6">
            <p className="text-sm text-mist">Your money</p>
            <p className="mt-1 font-display text-5xl font-semibold tracking-tight">
              {showUsdc(data.totalWei)} <span className="text-2xl text-mist">USDC</span>
            </p>
            <p className="mt-1 text-sm text-mist">
              Worth about {showUsd(data.allUsdWei)} with your euros{data.allUsdWei === null ? " (a price or balance could not be read)" : ""}
            </p>
            <dl className="mt-5 grid gap-3 text-sm sm:grid-cols-3">
              <div className="rounded-xl bg-void px-4 py-3">
                <dt className="text-haze">In your Arc wallet</dt>
                <dd className="mt-0.5 text-lg">{showUsdc(data.arcWei)} <span className="text-xs text-haze">USDC</span></dd>
                <dd className="text-xs text-haze">about {showUsd(data.arcUsdWei)}</dd>
              </div>
              <Link to="/shared" className="rounded-xl bg-void px-4 py-3 hover:bg-dusk focus-visible:outline-2 focus-visible:outline-rail">
                <dt className="text-haze">In your shared balance</dt>
                <dd className="mt-0.5 text-lg">{showUsdc(data.unifiedWei)} <span className="text-xs text-haze">USDC</span></dd>
                <dd className="text-xs text-haze">about {showUsd(data.unifiedUsdWei)}</dd>
                {data.pendingWei !== null && data.pendingWei !== "0" && (
                  <dd className="text-xs text-ember">+ {showUsdc(data.pendingWei)} still arriving</dd>
                )}
              </Link>
              <Link to="/swap" className="rounded-xl bg-void px-4 py-3 hover:bg-dusk focus-visible:outline-2 focus-visible:outline-rail">
                <dt className="text-haze">Euros (EURC)</dt>
                <dd className="mt-0.5 text-lg">{showUsdc(data.eurcWei)} <span className="text-xs text-haze">EURC</span></dd>
                <dd className="text-xs text-haze">about {showUsd(data.eurcUsdWei)}</dd>
              </Link>
            </dl>
            {data.cirbtcSats !== "0" && (
              <p className="mt-3 text-sm text-mist">
                Also holds {showCirbtc(data.cirbtcSats)} cirBTC (bitcoin on Arc, used to back loans), not counted above.{" "}
                <Link to="/borrow" className="text-sky underline">Borrow</Link>
              </p>
            )}
            {data.vaultWei !== "0" && (
              <p className="mt-3 text-sm text-mist">
                Plus{" "}
                <Link to="/earn" className="text-sky underline">
                  {showUsdc(data.vaultWei)} USDC in vaults
                </Link>
                , not counted above.
              </p>
            )}
            <div className="mt-5 flex flex-wrap gap-3">
              <Link to="/get-paid">
                <Button>Get paid</Button>
              </Link>
              <Link to="/pay-out">
                <Button quiet>Pay out</Button>
              </Link>
              <Link to="/swap">
                <Button quiet>Swap</Button>
              </Link>
            </div>
            {data.address && (
              <p className="mt-4 text-xs text-haze">
                Wallet{" "}
                <a
                  className="font-mono text-sky underline"
                  href={`${data.explorer}/address/${data.address}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  {shortAddress(data.address)}
                </a>{" "}
                · Sent this hour {showUsdc(data.hourSpentWei)} of 5.00 · Need test money?{" "}
                <a className="text-sky underline" href={data.faucet} target="_blank" rel="noreferrer">
                  Circle faucet
                </a>
              </p>
            )}
          </section>
          {!data.synced && (
            <Notice tone="warn">
              Arc testnet could not be read just now. New payments will show when it answers.
            </Notice>
          )}

          <Card title="Payment requests">
            {data.requests.length === 0 ? (
              <p className="text-sm text-haze">None yet. Create one from Get paid.</p>
            ) : (
              <ul className="divide-y divide-border">
                {data.requests.map((r) => (
                  <li key={r.id} className="flex items-center gap-3 py-3">
                    <Link to="/pay/$id" params={{ id: r.id }} className="min-w-0 flex-1 hover:text-sky">
                      <span className="block truncate">{r.note || r.ref}</span>
                      <span className="text-xs text-haze">{r.ref}</span>
                    </Link>
                    <span className="tabular-nums">{showUsdc(r.wei)}</span>
                    <Pill status={r.status} />
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card title="Pay-outs">
            {data.payouts.length === 0 ? (
              <p className="text-sm text-haze">None yet.</p>
            ) : (
              <ul className="divide-y divide-border">
                {data.payouts.map((p) => (
                  <li key={p.id} className="flex items-center gap-3 py-3">
                    <span className="min-w-0 flex-1 truncate font-mono text-sm">{shortAddress(p.to)}</span>
                    <span className="tabular-nums">{showUsdc(p.wei)}</span>
                    {p.explorerUrl ? (
                      <a href={p.explorerUrl} target="_blank" rel="noreferrer">
                        <Pill status={p.status} />
                      </a>
                    ) : (
                      <Pill status={p.status} />
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Card>

          {data.actions.length > 0 && (
            <Card title="Swaps and shared-balance moves">
              <ul className="divide-y divide-border">
                {data.actions.map((a) => (
                  <li key={a.id} className="flex items-center gap-3 py-3 text-sm">
                    <span className="min-w-0 flex-1 truncate">
                      {a.kind === "swap" ? `${a.tokenIn} → ${a.tokenOut}` : a.kind === "spend" ? "Paid from shared balance" : a.kind === "bridge-in" ? "Bridged into Arc" : a.kind === "earn-in" ? "Into a vault" : a.kind === "earn-out" ? "Out of a vault" : a.kind === "bridge-out" ? "Bridged out of Arc" : a.kind === "deposit-from" ? "Into shared balance from another chain" : a.kind === "deposit-for" ? "Into someone else's shared balance" : a.kind === "earn-from" ? "Into a vault from another chain" : a.kind === "rewards" ? "Collect rewards" : a.kind === "delegate" ? "Change a delegate" : a.kind === "recovery" ? "Recovery withdrawal" : a.kind === "loan-open" ? "Borrow" : a.kind === "loan-repay" ? "Repay a loan" : a.kind === "loan-close" ? "Close a loan" : "Into shared balance"}
                    </span>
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

          {data.unmatched.length > 0 && (
            <Card title="Money in without a reference">
              <ul className="divide-y divide-border">
                {data.unmatched.map((u) => (
                  <li key={`${u.txHash}:${u.logIndex}`} className="flex items-center gap-3 py-3 text-sm">
                    <span className="min-w-0 flex-1 truncate font-mono">from {shortAddress(u.from)}</span>
                    <a
                      className="tabular-nums text-sky underline"
                      href={`${data.explorer}/tx/${u.txHash}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {showUsdc(u.valueWei)}
                    </a>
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
