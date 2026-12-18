import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState, type ReactNode } from "react";
import { Btn, Card, ErrorPanel, Field, Loading, PageTitle } from "@/app/ui";
import { api, get, useBooks } from "@/app/client";
import { EXPLORER, intervalText } from "@/app/format";

export const Route = createFileRoute("/app/settings")({ component: Settings });

/** What GET /api/poc/screening returns: on or off, why, and what decides when it is off. Never a key. */
interface Screening { on: boolean; why: string; fallback: string }

/** Batch intervals the server accepts (60 to 86400 seconds), in steps people use. */
const INTERVALS = [60, 300, 900, 1800, 3600, 21_600, 86_400];

const Row = ({ k, children }: { k: string; children: ReactNode }) => (
  <div className="grid gap-1 border-b border-slate-100 py-2 last:border-0 sm:grid-cols-3"><dt className="text-sm text-slate-500">{k}</dt><dd className="min-w-0 break-words text-sm text-slate-800 sm:col-span-2">{children}</dd></div>
);

/** The organisation, how it is paid out, its wallets, and whether address screening is on. */
function Settings() {
  const { books, run } = useBooks();
  const [screening, setScreening] = useState<Screening | null>(null);
  const [screeningError, setScreeningError] = useState<string | null>(null);
  const loadScreening = () => { setScreeningError(null); get<Screening>("screening").then(setScreening, (e: Error) => setScreeningError(e.message)); };
  useEffect(loadScreening, []);
  if (!books) return null;
  const st = books.settlement, interval = st?.batchIntervalSec ?? 900;
  const options = INTERVALS.includes(interval) ? INTERVALS : [...INTERVALS, interval].sort((a, b) => a - b);
  const settleIn = books.fiat?.settleIn;
  return (
    <div>
      <PageTitle title="Settings" sub="Your organisation, how you are paid out, and your wallets" />
      <div className="grid gap-5 lg:grid-cols-2">
        <Card title="Organisation">
          <dl>
            <Row k="Name">{books.org.name}</Row>
            <Row k="Reporting currency">South African rand (ZAR)</Row>
            <Row k="Reporting rate">R{books.org.rate} per USDC<span className="block text-xs text-slate-500">{books.org.rateSource}</span></Row>
          </dl>
        </Card>

        <Card title="Settlement">
          {!st ? <p className="text-sm text-slate-600">Settlement is not switched on yet. It switches on by itself the next time the books sync.</p> : (
            <dl>
              <Row k="ArcRail fee">{(st.feeBp / 100).toFixed(2)}% of each payment received<span className="block text-xs text-slate-500">Set by ArcRail, not here. A demo rate, not a price.</span></Row>
              <Row k="Batch small payouts every">
                <Field label="Batch interval" hidden>
                  <select className="w-full max-w-xs rounded border border-slate-300 px-2 py-1.5 text-sm" value={interval} onChange={(e) => { const n = Number(e.target.value); void run(`Batch payouts every ${intervalText(n)}`, () => api("settlement.update", { batchIntervalSec: n })); }}>
                    {options.map((n) => <option key={n} value={n}>{intervalText(n)}</option>)}
                  </select>
                </Field>
                <span className="mt-1 block text-xs text-slate-500">Payouts too small to send on their own are gathered and sent together at the latest this long after the batch opens. Automatic batch payouts are {st.autoBatchPayouts ? "on" : "off"}; see <Link to="/app/reconcile" className="text-sky-700 hover:underline">Reconcile</Link>.</span>
              </Row>
              <Row k="Settle me in">
                {!settleIn ? <span className="text-slate-500">Rand settlement is not switched on yet.</span> : <>
                  <div className="flex gap-1" role="group" aria-label="Settlement currency">
                    <Btn small kind={settleIn === "USDC" ? "primary" : "secondary"} onClick={() => run("Settle in USDC", () => api("fiat.settings", { settleIn: "USDC" }))}>USDC</Btn>
                    <Btn small kind={settleIn === "ZAR" ? "primary" : "secondary"} onClick={() => run("Settle in rand", () => api("fiat.settings", { settleIn: "ZAR" }))}>Rand (T+1)</Btn>
                  </div>
                  <span className="mt-1 block text-xs text-amber-800">Now: {settleIn === "ZAR" ? "rand, paid the next business day" : "USDC, on Arc testnet"}. Rand is a SIMULATION: no real rand moves.</span>
                </>}
              </Row>
            </dl>
          )}
        </Card>

        <Card title="Wallets">
          <dl>
            <Row k="Collection wallet"><Wallet a={books.org.collectionWallet} /><span className="block text-xs text-slate-500">Customers pay into this wallet.</span></Row>
            <Row k="Operating wallet">{st ? <><Wallet a={st.wallet} /><span className="block text-xs text-slate-500">Payouts land here, and bills are paid from here.</span></> : <span className="text-slate-500">Not set until settlement is switched on.</span>}</Row>
          </dl>
          <p className="mt-2 text-xs text-slate-500">Read-only. Wallets are set on the server, never in the browser. Arc testnet USDC has no value.</p>
        </Card>

        <Card title="Compliance screening">
          {screeningError ? <ErrorPanel text={`Screening status could not be loaded. ${screeningError}`} retry={loadScreening} />
            : !screening ? <Loading text="Checking screening…" />
            : <div className="space-y-2 text-sm">
              <p><span className={`mr-2 inline-block rounded-full px-2 py-0.5 text-xs font-medium ${screening.on ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-600"}`}>{screening.on ? "On" : "Off"}</span>Circle address screening</p>
              <p className="text-slate-600">{screening.why}</p>
              <p className="text-xs text-slate-500">{screening.fallback} Holds and the screening log are on the <Link to="/app/compliance" className="text-sky-700 hover:underline">Compliance</Link> page.</p>
            </div>}
        </Card>
      </div>
    </div>
  );
}

const Wallet = ({ a }: { a: string }) => (
  <a href={`${EXPLORER}/address/${a}`} target="_blank" rel="noreferrer" className="break-all font-mono text-xs text-sky-700 hover:underline">{a}</a>
);
