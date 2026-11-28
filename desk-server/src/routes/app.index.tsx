import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState, type ReactNode } from "react";
import { Btn, Card, Money, PageTitle, Table } from "@/app/ui";
import { api, get, useBooks } from "@/app/client";
import { dashboard } from "@/lib/poc/reports";
import { BUCKETS } from "@/lib/poc/reports";
import { fmt, fmtExact } from "@/lib/poc/money";
import { InsightsCards } from "@/app/InsightsCards";

export const Route = createFileRoute("/app/")({ component: Dashboard });

function Dashboard() {
  const { books, run } = useBooks();
  const [net, setNet] = useState<{ block: string; gasGwei: string; rpc: string } | null>(null);
  useEffect(() => { const f = () => get<typeof net>("network").then(setNet).catch(() => setNet(null)); f(); const t = setInterval(f, 6000); return () => clearInterval(t); }, []);
  if (!books) return null; // the shell shows loading and errors
  const d = dashboard(books);
  const maxCash = d.cash.reduce((m, c) => (c.cashIn > m ? c.cashIn : c.cashOut > m ? c.cashOut : m), 1n);
  const maxAge = d.invoicesOwed.ageing.reduce((m, x) => (x > m ? x : m), 1n);
  return (
    <div className="space-y-5">
      <PageTitle title="Dashboard" sub={`${books.org.name} · Arc testnet · amounts in USDC with ZAR at the recorded rate`} actions={<>
        <Link to="/app/sales" className={LINK_PRIMARY}>New invoice</Link>
        <Link to="/app/purchases" className={LINK_SECONDARY}>New bill</Link>
        <Btn onClick={() => run("Sync wallet", () => api("sync"))}>Sync wallet</Btn>
      </>} />

      <div className="grid gap-4 md:grid-cols-3">
        {d.wallets.map((wl) => (
          <Card key={wl.code} title={<span>{wl.name}<span className="block text-xs font-normal text-slate-500">{wl.label}</span></span>} action={wl.live ? <Link to="/app/reconcile" className="text-sm text-sky-700 hover:underline">Reconcile {wl.toReconcile} items</Link> : wl.code === "1020" ? <Link to="/app/purchases" className="text-sm text-sky-700 hover:underline">Pay bills</Link> : <span className="text-xs text-slate-400">demo history</span>}>
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div><div className="text-xs text-slate-500">Balance in ArcRail</div><Money v={wl.ledger} tidy className="text-2xl font-semibold" /></div>
              {wl.live && d.lastClose && <div className="text-right text-xs"><div className="text-slate-500">On-chain at last close</div><Money v={d.lastClose.onChain} zar={false} tidy className="font-medium" /></div>}
            </div>
          </Card>
        ))}
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card title="Invoices owed to you" action={<Link to="/app/sales" className="text-sm text-sky-700 hover:underline">View all</Link>}>
          <Rows rows={[["Draft", d.invoicesOwed.draft], ["Awaiting payment", d.invoicesOwed.awaiting], ["Overdue", d.invoicesOwed.overdue]]} />
          <div className="mt-4 flex h-20 items-end gap-2">
            {d.invoicesOwed.ageing.map((v, i) => (
              <div key={i} className="flex flex-1 flex-col items-center gap-1" title={`${fmt(v)} USDC`}>
                <div className={`w-full rounded-t ${i === 0 ? "bg-sky-400" : "bg-rose-400"}`} style={{ height: `${Number((v * 64n) / maxAge)}px` }} />
                <span className="text-[10px] text-slate-500">{BUCKETS[i]!.replace(" days", "")}</span><span className="sr-only">{fmt(v)} USDC</span>
              </div>
            ))}
          </div>
        </Card>
        <Card title="Bills to pay" action={<Link to="/app/purchases" className="text-sm text-sky-700 hover:underline">View all</Link>}>
          <Rows rows={[["Draft", d.billsToPay.draft], ["Awaiting payment", d.billsToPay.awaiting], ["Overdue", d.billsToPay.overdue]]} />
        </Card>
        <Card title="Business performance (this month)">
          <dl className="space-y-2 text-sm">
            <Kv k="Income" v={<Money v={d.performance.income} zar={false} tidy />} />
            <Kv k="Expenses" v={<Money v={d.performance.expenses} zar={false} tidy />} />
            <Kv k="Net profit" v={<Money v={d.performance.netProfit} zar={false} tidy className="font-semibold" />} />
            <Kv k="Debtor days" v={`${d.performance.debtorDays} days`} />
            <Kv k="VAT due" v={<Money v={d.vatDue} zar={false} tidy />} />
          </dl>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card title="Total cash in and out" className="lg:col-span-2">
          <div className="flex h-40 items-end gap-4">
            {d.cash.map((c) => (
              <div key={c.month} className="flex flex-1 flex-col items-center gap-1">
                <div className="flex h-32 w-full items-end justify-center gap-1">
                  <div className="w-1/3 rounded-t bg-emerald-400" style={{ height: `${Number((c.cashIn * 120n) / maxCash)}px` }} title={`In ${fmt(c.cashIn)}`} />
                  <div className="w-1/3 rounded-t bg-slate-400" style={{ height: `${Number((c.cashOut * 120n) / maxCash)}px` }} title={`Out ${fmt(c.cashOut)}`} />
                </div>
                <span className="text-xs text-slate-500">{c.month}</span>
              </div>
            ))}
          </div>
          <p className="mt-2 text-xs text-slate-500"><span className="mr-3 inline-block h-2 w-2 rounded-full bg-emerald-400" />Cash in <span className="ml-4 mr-1 inline-block h-2 w-2 rounded-full bg-slate-400" />Cash out</p>
        </Card>
        <Card title="Short-term cash forecast (30 days)">
          <dl className="space-y-2 text-sm">
            <Kv k="Expected in (invoices due)" v={<Money v={d.forecast.incoming} zar={false} tidy />} />
            <Kv k="Expected out (bills due)" v={<Money v={d.forecast.outgoing} zar={false} tidy />} />
            <Kv k="Net" v={<Money v={d.forecast.incoming - d.forecast.outgoing} zar={false} tidy className="font-semibold" />} />
          </dl>
        </Card>
      </div>

      <InsightsCards books={books} />

      <div className="grid gap-4 lg:grid-cols-4">
        <Card title="Account watchlist" className="lg:col-span-2">
          <Table head={["Account", "This month", "Year to date"]} num={[1, 2]} empty="No activity on these accounts yet." rows={d.watchlist.map((r) => [`${r.code} · ${r.name}`, <Money v={r.month} zar={false} tidy />, <Money v={r.ytd} zar={false} tidy />])} />
        </Card>
        <Card title="Arc network">
          {net ? <dl className="space-y-1 text-sm"><Kv k="Block" v={<span className="font-mono">{net.block}</span>} /><Kv k="Gas" v={`${Number(net.gasGwei).toFixed(1)} gwei`} /><Kv k="RPC" v={net.rpc} /></dl> : <p role="status" className="text-sm text-slate-500">Connecting to Arc testnet… (retrying every few seconds)</p>}
        </Card>
        <Card title="Needs attention">
          <dl className="space-y-1 text-sm">
            <Kv k="Risk holds to review" v={<Link to="/app/reconcile" className="text-sky-700">{d.risk.held}</Link>} />
            <Kv k="Blocked receipts" v={d.risk.blocked} />
            <Kv k="Reconciliation exceptions" v={<Link to="/app/reconcile" className="text-sky-700">{d.exceptions}</Link>} />
            <Kv k="Last daily close" v={d.lastClose ? (d.lastClose.ok ? <span className="text-emerald-700">Balanced</span> : <span className="text-rose-700">Off by {fmtExact(d.lastClose.difference)}</span>) : "Not run yet"} />
          </dl>
        </Card>
      </div>
    </div>
  );
}

const LINK_PRIMARY = "whitespace-nowrap rounded-md bg-sky-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-sky-700";
const LINK_SECONDARY = "whitespace-nowrap rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50";
const Kv = ({ k, v }: { k: string; v: ReactNode }) => <div className="flex justify-between gap-3"><dt className="text-slate-500">{k}</dt><dd className="text-right">{v}</dd></div>;
function Rows({ rows }: { rows: [string, { count: number; total: bigint }][] }) {
  return <dl className="space-y-2 text-sm">{rows.map(([k, g]) => <div key={k} className="flex justify-between"><dt className="text-slate-500">{g.count} {k.toLowerCase()}</dt><dd><Money v={g.total} zar={false} tidy /></dd></div>)}</dl>;
}
