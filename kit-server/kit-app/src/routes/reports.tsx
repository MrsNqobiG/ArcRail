import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { call, useLoad } from "../call.ts";
import { showUsdc } from "../core/format.ts";
import { Button, Card, Choice, Notice, Shell } from "../ui.tsx";

export const Route = createFileRoute("/reports")({ component: Reports });

type Row = { code: string; name: string; wei: string };
interface View {
  startedOn: string;
  profit: { income: Row[]; expenses: Row[]; incomeWei: string; expensesWei: string; netWei: string };
  sheet: { assets: Row[]; liabilities: Row[]; equity: Row[]; assetsWei: string; liabilitiesWei: string; equityWei: string };
  trial: { rows: { code: string; name: string; debitWei: string; creditWei: string }[]; debitWei: string; creditWei: string };
  owedToYou: { rows: { contact: string; wei: string; overdueWei: string }[]; totalWei: string };
  youOwe: { rows: { contact: string; wei: string; overdueWei: string }[]; totalWei: string };
  reconcile: { onChainWei: string | null; ledgerWei: string; differenceWei: string | null; suspenseWei: string; unexplainedPayoutsWei: string };
  closes: { id: string; at: string; onChain: string; ledger: string; difference: string; ok: boolean }[];
}

function Lines({ rows, total, totalLabel }: { rows: Row[]; total: string; totalLabel: string }) {
  return (
    <table className="w-full text-sm">
      <tbody className="divide-y divide-border">
        {rows.map((r) => (
          <tr key={r.code + r.name}>
            <td className="py-2">{r.name}</td>
            <td className="py-2 text-right tabular-nums">{showUsdc(r.wei)}</td>
          </tr>
        ))}
        {rows.length === 0 && (
          <tr>
            <td className="py-2 text-haze" colSpan={2}>
              Nothing yet.
            </td>
          </tr>
        )}
        <tr className="font-semibold">
          <td className="py-2">{totalLabel}</td>
          <td className="py-2 text-right tabular-nums">{showUsdc(total)}</td>
        </tr>
      </tbody>
    </table>
  );
}

function Reports() {
  const { data, error: loadError, reload } = useLoad<View>("reportsView", {}, 20000);
  const [tab, setTab] = useState<"check" | "profit" | "sheet" | "owed">("check");
  const [error, setError] = useState<string | null>(null);
  const [closing, setClosing] = useState(false);

  async function close() {
    setClosing(true);
    setError(null);
    try {
      await call("closeRun");
      reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong.");
    } finally {
      setClosing(false);
    }
  }

  const r = data?.reconcile;
  const tied = r?.differenceWei === "0";
  return (
    <Shell>
      <h1 className="mb-2 font-display text-3xl font-semibold">Reports</h1>
      <p className="mb-5 text-sm text-mist">All figures are in USDC{data ? ` and cover what happened since the books were opened on ${data.startedOn}` : ""}.</p>
      {loadError && <Notice tone="bad">{loadError}</Notice>}
      {error && <Notice tone="bad">{error}</Notice>}
      {!data && !loadError && <p className="text-mist">Working out your reports…</p>}
      {data && r && (
        <div className="space-y-5">
          <Choice label="Report" value={tab} onChange={setTab} options={[["check", "Wallet check"], ["profit", "Profit"], ["sheet", "What you have"], ["owed", "Who owes"]]} />

          {tab === "check" && (
            <>
              <section className="rounded-panel border border-border bg-night p-6">
                <p className="text-sm text-mist">Does your wallet on Arc match your books?</p>
                <p className="mt-1 font-display text-4xl font-semibold tracking-tight">{r.differenceWei === null ? "Could not check" : tied ? "Yes, exactly" : "Not yet"}</p>
                <dl className="mt-5 grid gap-3 text-sm sm:grid-cols-3">
                  <div className="rounded-xl bg-void px-4 py-3">
                    <dt className="text-haze">Wallet on Arc</dt>
                    <dd className="mt-0.5 text-lg">{showUsdc(r.onChainWei)}</dd>
                  </div>
                  <div className="rounded-xl bg-void px-4 py-3">
                    <dt className="text-haze">Your books say</dt>
                    <dd className="mt-0.5 text-lg">{showUsdc(r.ledgerWei)}</dd>
                  </div>
                  <div className="rounded-xl bg-void px-4 py-3">
                    <dt className="text-haze">Difference</dt>
                    <dd className={`mt-0.5 text-lg ${tied ? "" : "text-ember"}`}>{showUsdc(r.differenceWei)}</dd>
                  </div>
                </dl>
                {!tied && r.differenceWei !== null && (
                  <p className="mt-4 text-sm text-mist">
                    A difference is shown as it is and never adjusted away. It is usually network fees not read yet, the fee side of swaps and loans, or money that moved outside this app.
                  </p>
                )}
                <div className="mt-5">
                  <Button onClick={close} disabled={closing}>
                    {closing ? "Recording…" : "Record this check"}
                  </Button>
                </div>
              </section>
              <Card title="Waiting to be explained">
                <Lines
                  rows={[
                    { code: "2150", name: "Money in with no invoice", wei: r.suspenseWei },
                    { code: "6900", name: "Pay-outs with no bill", wei: r.unexplainedPayoutsWei },
                  ].filter((x) => x.wei !== "0")}
                  total={(BigInt(r.suspenseWei) + BigInt(r.unexplainedPayoutsWei)).toString()}
                  totalLabel="Total"
                />
              </Card>
              {data.closes.length > 0 && (
                <Card title="Recorded checks">
                  <ul className="divide-y divide-border text-sm">
                    {data.closes.map((c) => (
                      <li key={c.id} className="flex items-center gap-3 py-2">
                        <span className="flex-1">{c.at.slice(0, 16).replace("T", " ")}</span>
                        <span className={c.ok ? "text-sky" : "text-ember"}>{c.ok ? "Matched" : "Off by " + showUsdc(c.difference)}</span>
                      </li>
                    ))}
                  </ul>
                </Card>
              )}
            </>
          )}

          {tab === "profit" && (
            <>
              <section className="rounded-panel border border-border bg-night p-6">
                <p className="text-sm text-mist">Profit so far</p>
                <p className="mt-1 font-display text-4xl font-semibold tracking-tight">
                  {showUsdc(data.profit.netWei)} <span className="text-xl text-mist">USDC</span>
                </p>
              </section>
              <Card title="Money earned">
                <Lines rows={data.profit.income} total={data.profit.incomeWei} totalLabel="Total earned" />
              </Card>
              <Card title="Money spent">
                <Lines rows={data.profit.expenses} total={data.profit.expensesWei} totalLabel="Total spent" />
              </Card>
            </>
          )}

          {tab === "sheet" && (
            <>
              <Card title="What you have">
                <Lines rows={data.sheet.assets} total={data.sheet.assetsWei} totalLabel="Total" />
              </Card>
              <Card title="What you owe">
                <Lines rows={data.sheet.liabilities} total={data.sheet.liabilitiesWei} totalLabel="Total" />
              </Card>
              <Card title="What is yours">
                <Lines rows={data.sheet.equity} total={data.sheet.equityWei} totalLabel="Total" />
              </Card>
              <Card title="Every account (trial balance)">
                <table className="w-full text-sm">
                  <thead className="text-left text-haze">
                    <tr>
                      <th className="py-1 font-normal">Account</th>
                      <th className="py-1 text-right font-normal">Debit</th>
                      <th className="py-1 text-right font-normal">Credit</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {data.trial.rows.map((t) => (
                      <tr key={t.code}>
                        <td className="py-2">{t.name}</td>
                        <td className="py-2 text-right tabular-nums">{t.debitWei === "0" ? "" : showUsdc(t.debitWei)}</td>
                        <td className="py-2 text-right tabular-nums">{t.creditWei === "0" ? "" : showUsdc(t.creditWei)}</td>
                      </tr>
                    ))}
                    <tr className="font-semibold">
                      <td className="py-2">Total</td>
                      <td className="py-2 text-right tabular-nums">{showUsdc(data.trial.debitWei)}</td>
                      <td className="py-2 text-right tabular-nums">{showUsdc(data.trial.creditWei)}</td>
                    </tr>
                  </tbody>
                </table>
              </Card>
            </>
          )}

          {tab === "owed" && (
            <>
              <Card title="Customers owe you">
                <Lines rows={data.owedToYou.rows.map((x) => ({ code: x.contact, name: x.contact + (x.overdueWei !== "0" ? " (overdue)" : ""), wei: x.wei }))} total={data.owedToYou.totalWei} totalLabel="Total owed to you" />
              </Card>
              <Card title="You owe suppliers">
                <Lines rows={data.youOwe.rows.map((x) => ({ code: x.contact, name: x.contact + (x.overdueWei !== "0" ? " (overdue)" : ""), wei: x.wei }))} total={data.youOwe.totalWei} totalLabel="Total you owe" />
              </Card>
            </>
          )}
        </div>
      )}
    </Shell>
  );
}
