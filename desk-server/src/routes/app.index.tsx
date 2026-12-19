import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState, type ReactNode } from "react";
import { AlertTriangle, ArrowDownLeft, ArrowUpRight, CheckCircle2, FileText, Inbox, Plus, Radio, RefreshCw, Scale, ShieldAlert, TrendingDown, TrendingUp, Wallet } from "lucide-react";
import { Btn, Card, PageTitle } from "@/app/ui";
import { api, get, useBooks } from "@/app/client";
import { dashboard, BUCKETS } from "@/lib/poc/reports";
import { fmt, fmtExact } from "@/lib/poc/money";
import { pct } from "@/app/format";
import { InsightsCards } from "@/app/InsightsCards";

export const Route = createFileRoute("/app/")({ component: Dashboard });

type Dash = ReturnType<typeof dashboard>;
const WALLET_TONE: Record<string, { bar: string; dot: string }> = {
  "1000": { bar: "bg-sky-500", dot: "bg-sky-500" },
  "1020": { bar: "bg-indigo-500", dot: "bg-indigo-500" },
  "1010": { bar: "bg-violet-300", dot: "bg-violet-300" },
};
const monthName = (ym: string) => new Date(`${ym}-01T00:00:00Z`).toLocaleString(undefined, { month: "short", timeZone: "UTC" });
const max = (...xs: bigint[]) => xs.reduce((m, x) => (x > m ? x : m), 0n);

function Dashboard() {
  const { books, run } = useBooks();
  const [net, setNet] = useState<{ block: string; gasGwei: string; rpc: string } | null>(null);
  useEffect(() => { const f = () => get<typeof net>("network").then(setNet).catch(() => setNet(null)); f(); const t = setInterval(f, 6000); return () => clearInterval(t); }, []);
  if (!books) return null; // the shell shows loading and errors
  const d = dashboard(books);
  return (
    <div className="space-y-5">
      <PageTitle title="Dashboard" sub={`${books.org.name} · everything at a glance, in USDC on Arc testnet`} actions={<>
        <Link to="/app/sales" className={LINK_PRIMARY}><Plus aria-hidden className="mr-1 inline h-4 w-4" />New invoice</Link>
        <Link to="/app/purchases" className={LINK_SECONDARY}><Plus aria-hidden className="mr-1 inline h-4 w-4" />New bill</Link>
        <Btn onClick={() => run("Sync wallet", () => api("sync"))}><RefreshCw aria-hidden className="mr-1 inline h-4 w-4" />Sync wallet</Btn>
      </>} />

      <Hero d={d} />
      <NeedsYou d={d} />

      <div className="grid gap-4 lg:grid-cols-3">
        <Card title={<Title icon={<ArrowDownLeft className="h-4 w-4 text-emerald-600" />}>Money owed to you</Title>} action={<Link to="/app/sales" className={MORE}>View invoices</Link>}>
          <StackedStatus parts={[["Draft", d.invoicesOwed.draft, "bg-slate-300"], ["Waiting", d.invoicesOwed.awaiting, "bg-sky-500"], ["Overdue", d.invoicesOwed.overdue, "bg-rose-500"]]} />
          <Ageing totals={d.invoicesOwed.ageing} />
        </Card>
        <Card title={<Title icon={<ArrowUpRight className="h-4 w-4 text-rose-600" />}>Bills you owe</Title>} action={<Link to="/app/purchases" className={MORE}>View bills</Link>}>
          <StackedStatus parts={[["Draft", d.billsToPay.draft, "bg-slate-300"], ["Due later", d.billsToPay.awaiting, "bg-amber-400"], ["Overdue", d.billsToPay.overdue, "bg-rose-500"]]} />
        </Card>
        <Performance d={d} />
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <CashChart cash={d.cash} />
        <Forecast d={d} />
      </div>

      <InsightsCards books={books} />

      <div className="grid gap-4 lg:grid-cols-3">
        <Card title={<Title icon={<Scale className="h-4 w-4 text-slate-500" />}>Accounts to watch</Title>} className="lg:col-span-2">
          <Watchlist rows={d.watchlist} />
        </Card>
        <Card title={<Title icon={<Radio className="h-4 w-4 text-slate-500" />}>Arc network</Title>}>
          {net ? (
            <div className="space-y-3 text-sm">
              <p className="flex items-center gap-2 font-medium text-emerald-700"><span className="relative flex h-2.5 w-2.5"><span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60 motion-reduce:hidden" /><span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-emerald-500" /></span>Connected, live</p>
              <dl className="space-y-1"><Kv k="Latest block" v={<span className="font-mono">{net.block}</span>} /><Kv k="Network fee" v={`${Number(net.gasGwei).toFixed(1)} gwei`} /><Kv k="Node" v={net.rpc} /></dl>
            </div>
          ) : <p role="status" className="flex items-center gap-2 text-sm text-slate-500"><span className="h-2.5 w-2.5 rounded-full bg-amber-400" />Connecting to Arc testnet… retrying every few seconds.</p>}
        </Card>
      </div>
    </div>
  );
}

/** The big picture: how much money there is, where it sits, and what is coming and going. */
function Hero({ d }: { d: Dash }) {
  const total = d.wallets.reduce((s, w) => s + (w.ledger > 0n ? w.ledger : 0n), 0n);
  const toCollect = d.invoicesOwed.awaiting.total + d.invoicesOwed.overdue.total;
  const toPay = d.billsToPay.awaiting.total + d.billsToPay.overdue.total;
  const up = d.performance.netProfit >= 0n;
  return (
    <section aria-label="Your money at a glance" className="overflow-hidden rounded-xl bg-gradient-to-br from-[#0b2a5b] via-[#14408a] to-[#4a3aa8] p-5 text-white shadow-md sm:p-6">
      <div className="grid gap-6 lg:grid-cols-5">
        <div className="lg:col-span-2">
          <p className="flex items-center gap-2 text-sm text-white/75"><Wallet aria-hidden className="h-4 w-4" />Money in ArcRail</p>
          <p className="mt-1 font-display text-4xl font-semibold tabular-nums tracking-tight" title={`${fmtExact(total)} USDC exact`}>{fmt(total)} <span className="text-lg font-normal text-white/70">USDC</span></p>
          <div className="mt-4 grid grid-cols-3 gap-2 text-center">
            <Stat label="To collect" value={toCollect} icon={<ArrowDownLeft aria-hidden className="h-4 w-4" />} />
            <Stat label="To pay" value={toPay} icon={<ArrowUpRight aria-hidden className="h-4 w-4" />} />
            <Stat label="Profit this month" value={d.performance.netProfit} icon={up ? <TrendingUp aria-hidden className="h-4 w-4" /> : <TrendingDown aria-hidden className="h-4 w-4" />} />
          </div>
        </div>
        <div className="lg:col-span-3">
          <p className="text-sm text-white/75">Where it sits</p>
          <div className="mt-2 flex h-4 w-full overflow-hidden rounded-full bg-white/15" role="img" aria-label={d.wallets.map((w) => `${w.name} ${fmt(w.ledger)} USDC`).join(", ")}>
            {d.wallets.map((w) => <div key={w.code} className={`${WALLET_TONE[w.code]?.bar ?? "bg-white/40"} h-full`} style={{ width: `${pct(w.ledger, total)}%` }} />)}
          </div>
          <ul className="mt-3 grid gap-2 sm:grid-cols-3">
            {d.wallets.map((w) => (
              <li key={w.code} className="rounded-lg bg-white/10 p-3">
                <p className="flex items-center gap-2 text-xs text-white/80"><span className={`h-2.5 w-2.5 rounded-full ${WALLET_TONE[w.code]?.dot ?? "bg-white/40"}`} />{w.name}</p>
                <p className="mt-1 text-lg font-semibold tabular-nums" title={`${fmtExact(w.ledger)} USDC exact`}>{fmt(w.ledger)}</p>
                <p className="text-[11px] text-white/60">{w.label}</p>
                {w.live && w.toReconcile > 0 && <Link to="/app/reconcile" className="mt-1 inline-block text-xs font-medium text-sky-200 underline-offset-2 hover:underline">{w.toReconcile} to reconcile →</Link>}
              </li>
            ))}
          </ul>
          {d.lastClose && <p className="mt-3 flex items-center gap-2 text-xs text-white/80">{d.lastClose.ok ? <CheckCircle2 aria-hidden className="h-4 w-4 text-emerald-300" /> : <AlertTriangle aria-hidden className="h-4 w-4 text-amber-300" />}Last daily close: {d.lastClose.ok ? "books match the chain" : `off by ${fmtExact(d.lastClose.difference)} USDC`}</p>}
        </div>
      </div>
    </section>
  );
}

const Stat = ({ label, value, icon }: { label: string; value: bigint; icon: ReactNode }) => (
  <div className="rounded-lg bg-white/10 px-2 py-2.5">
    <p className="flex items-center justify-center gap-1 text-[11px] text-white/75">{icon}{label}</p>
    <p className="mt-0.5 font-semibold tabular-nums" title={`${fmtExact(value)} USDC exact`}>{fmt(value)}</p>
  </div>
);

/** Only what needs a person, as tappable tiles; "All clear" when nothing does. */
function NeedsYou({ d }: { d: Dash }) {
  const reconcile = d.wallets.reduce((s, w) => s + w.toReconcile, 0);
  const items: { n: number; label: string; to: string; icon: ReactNode; tone: string }[] = [
    { n: d.invoicesOwed.overdue.count, label: "overdue invoices to chase", to: "/app/sales", icon: <FileText className="h-5 w-5" />, tone: "text-rose-700 bg-rose-50 border-rose-200" },
    { n: d.billsToPay.overdue.count, label: "overdue bills to pay", to: "/app/purchases", icon: <AlertTriangle className="h-5 w-5" />, tone: "text-rose-700 bg-rose-50 border-rose-200" },
    { n: d.invoicesOwed.draft.count + d.billsToPay.draft.count, label: "drafts to finish or approve", to: "/app/sales", icon: <FileText className="h-5 w-5" />, tone: "text-slate-700 bg-white border-slate-200" },
    { n: reconcile, label: "payments to reconcile", to: "/app/reconcile", icon: <Inbox className="h-5 w-5" />, tone: "text-sky-800 bg-sky-50 border-sky-200" },
    { n: d.risk.held, label: "payments held for review", to: "/app/reconcile", icon: <ShieldAlert className="h-5 w-5" />, tone: "text-orange-800 bg-orange-50 border-orange-200" },
  ].filter((x) => x.n > 0);
  return (
    <section aria-labelledby="needs-you">
      <h2 id="needs-you" className="mb-2 text-sm font-semibold text-slate-700">Needs you</h2>
      {items.length === 0 ? (
        <p className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800"><CheckCircle2 aria-hidden className="h-5 w-5" />All clear. Nothing is waiting on you.</p>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {items.map((x) => (
            <li key={x.label}><Link to={x.to} className={`flex h-full items-center gap-3 rounded-lg border px-4 py-3 shadow-sm transition hover:-translate-y-0.5 hover:shadow motion-reduce:transform-none ${x.tone}`}>
              <span aria-hidden>{x.icon}</span><span><span className="block text-2xl font-semibold leading-none tabular-nums">{x.n}</span><span className="text-xs">{x.label}</span></span>
            </Link></li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** One bar split by status, with the amounts under it. */
function StackedStatus({ parts }: { parts: [string, { count: number; total: bigint }, string][] }) {
  const whole = parts.reduce((s, [, g]) => s + g.total, 0n);
  return (
    <div>
      <div className="flex h-3 w-full overflow-hidden rounded-full bg-slate-100" role="img" aria-label={parts.map(([k, g]) => `${k}: ${g.count}, ${fmt(g.total)} USDC`).join("; ")}>
        {parts.map(([k, g, tone]) => <div key={k} className={`${tone} h-full`} style={{ width: `${pct(g.total, whole)}%` }} />)}
      </div>
      <dl className="mt-3 grid grid-cols-3 gap-2 text-sm">
        {parts.map(([k, g, tone]) => (
          <div key={k}>
            <dt className="flex items-center gap-1.5 text-xs text-slate-500"><span className={`h-2 w-2 rounded-full ${tone}`} />{k} · {g.count}</dt>
            <dd className="font-semibold tabular-nums text-slate-800" title={`${fmtExact(g.total)} USDC exact`}>{fmt(g.total)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function Ageing({ totals }: { totals: bigint[] }) {
  const top = max(...totals);
  if (top === 0n) return <p className="mt-4 text-xs text-slate-500">Nothing outstanding, so nothing is ageing.</p>;
  return (
    <div className="mt-5">
      <p className="mb-1 text-xs text-slate-500">How long it has been owed</p>
      <div className="flex h-24 items-end gap-2">
        {totals.map((v, i) => (
          <div key={i} className="flex h-full flex-1 flex-col items-center justify-end gap-1">
            <span className="text-[10px] tabular-nums text-slate-600">{v > 0n ? fmt(v) : ""}</span>
            <div className={`w-full rounded-t ${i === 0 ? "bg-sky-400" : i === 1 ? "bg-amber-400" : "bg-rose-400"}`} style={{ height: `${Math.max(pct(v, top) * 0.6, v > 0n ? 2 : 0)}px` }} title={`${BUCKETS[i]}: ${fmt(v)} USDC`} />
            <span className="text-[10px] text-slate-500">{BUCKETS[i]!.replace(" days", "d")}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function Performance({ d }: { d: Dash }) {
  const p = d.performance;
  const top = max(p.income, p.expenses);
  const up = p.netProfit >= 0n;
  return (
    <Card title={<Title icon={up ? <TrendingUp className="h-4 w-4 text-emerald-600" /> : <TrendingDown className="h-4 w-4 text-rose-600" />}>This month</Title>} action={<Link to="/app/reports" className={MORE}>Reports</Link>}>
      <p className="text-xs text-slate-500">Net profit</p>
      <p className={`font-display text-3xl font-semibold tabular-nums ${up ? "text-emerald-700" : "text-rose-700"}`} title={`${fmtExact(p.netProfit)} USDC exact`}>{fmt(p.netProfit)} <span className="text-sm font-normal text-slate-400">USDC</span></p>
      <div className="mt-4 space-y-2">
        <HBar label="Income" v={p.income} top={top} tone="bg-emerald-500" />
        <HBar label="Expenses" v={p.expenses} top={top} tone="bg-rose-400" />
      </div>
      <div className="mt-4 grid grid-cols-2 gap-2 text-center text-xs">
        <div className="rounded-md bg-slate-50 p-2"><p className="text-slate-500">Paid in about</p><p className="text-base font-semibold text-slate-800">{p.debtorDays} days</p></div>
        <div className="rounded-md bg-slate-50 p-2"><p className="text-slate-500">VAT due</p><p className="text-base font-semibold tabular-nums text-slate-800">{fmt(d.vatDue)}</p></div>
      </div>
    </Card>
  );
}

const HBar = ({ label, v, top, tone }: { label: string; v: bigint; top: bigint; tone: string }) => (
  <div>
    <div className="flex justify-between text-xs"><span className="text-slate-600">{label}</span><span className="font-medium tabular-nums text-slate-800" title={`${fmtExact(v)} USDC exact`}>{fmt(v)}</span></div>
    <div className="mt-1 h-2.5 w-full rounded-full bg-slate-100"><div className={`h-full rounded-full ${tone}`} style={{ width: `${pct(v, top)}%` }} /></div>
  </div>
);

function CashChart({ cash }: { cash: Dash["cash"] }) {
  const top = max(...cash.flatMap((c) => [c.cashIn, c.cashOut]));
  const sumIn = cash.reduce((s, c) => s + c.cashIn, 0n), sumOut = cash.reduce((s, c) => s + c.cashOut, 0n);
  return (
    <Card title={<Title icon={<Wallet className="h-4 w-4 text-slate-500" />}>Cash in and out, last 6 months</Title>} className="lg:col-span-2">
      <div className="mb-3 flex flex-wrap gap-4 text-xs">
        <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-emerald-500" />In <b className="tabular-nums">{fmt(sumIn)}</b></span>
        <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-slate-400" />Out <b className="tabular-nums">{fmt(sumOut)}</b></span>
      </div>
      {top === 0n ? <p className="py-10 text-center text-sm text-slate-500">No cash has moved yet. Your first payment will show here.</p> : (
        <div className="flex h-44 items-end gap-3" role="img" aria-label={cash.map((c) => `${monthName(c.month)}: in ${fmt(c.cashIn)}, out ${fmt(c.cashOut)}`).join("; ")}>
          {cash.map((c) => (
            <div key={c.month} className="group flex h-full flex-1 flex-col items-center justify-end gap-1">
              <div className="flex h-36 w-full items-end justify-center gap-1">
                <div className="w-2/5 rounded-t bg-emerald-500 transition group-hover:bg-emerald-600" style={{ height: `${pct(c.cashIn, top)}%` }} title={`In ${fmt(c.cashIn)} USDC`} />
                <div className="w-2/5 rounded-t bg-slate-400 transition group-hover:bg-slate-500" style={{ height: `${pct(c.cashOut, top)}%` }} title={`Out ${fmt(c.cashOut)} USDC`} />
              </div>
              <span className="text-xs text-slate-500">{monthName(c.month)}</span>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

function Forecast({ d }: { d: Dash }) {
  const { incoming, outgoing } = d.forecast;
  const net = incoming - outgoing;
  const top = max(incoming, outgoing);
  return (
    <Card title={<Title icon={<TrendingUp className="h-4 w-4 text-slate-500" />}>Next 30 days</Title>}>
      <div className="space-y-2">
        <HBar label="Coming in (invoices due)" v={incoming} top={top} tone="bg-emerald-500" />
        <HBar label="Going out (bills due)" v={outgoing} top={top} tone="bg-rose-400" />
      </div>
      <p className={`mt-4 rounded-md p-3 text-sm ${net >= 0n ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-800"}`}>
        {net >= 0n ? "You should end up " : "You may be short by "}<b className="tabular-nums">{fmt(net < 0n ? -net : net)} USDC</b>{net >= 0n ? " ahead." : ". Chase invoices or plan bill dates."}
      </p>
    </Card>
  );
}

function Watchlist({ rows }: { rows: Dash["watchlist"] }) {
  const top = max(...rows.map((r) => r.ytd));
  if (top === 0n) return <p className="text-sm text-slate-500">No activity on these accounts yet.</p>;
  return (
    <ul className="space-y-3">
      {rows.map((r) => (
        <li key={r.code}>
          <div className="flex justify-between text-sm"><span className="text-slate-700">{r.name} <span className="text-xs text-slate-400">{r.code}</span></span><span className="text-xs text-slate-500">month <b className="tabular-nums text-slate-800">{fmt(r.month)}</b> · year <b className="tabular-nums text-slate-800">{fmt(r.ytd)}</b></span></div>
          <div className="relative mt-1 h-2.5 w-full rounded-full bg-slate-100" role="img" aria-label={`${r.name}: this month ${fmt(r.month)}, year to date ${fmt(r.ytd)} USDC`}>
            <div className="absolute inset-y-0 left-0 rounded-full bg-sky-200" style={{ width: `${pct(r.ytd, top)}%` }} />
            <div className="absolute inset-y-0 left-0 rounded-full bg-sky-600" style={{ width: `${pct(r.month, top)}%` }} />
          </div>
        </li>
      ))}
      <li className="flex gap-4 pt-1 text-xs text-slate-500"><span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-sky-600" />This month</span><span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-sky-200" />Year to date</span></li>
    </ul>
  );
}

const Title = ({ icon, children }: { icon: ReactNode; children: ReactNode }) => <span className="flex items-center gap-2"><span aria-hidden>{icon}</span>{children}</span>;
const LINK_PRIMARY = "inline-flex items-center whitespace-nowrap rounded-md bg-sky-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-sky-700";
const LINK_SECONDARY = "inline-flex items-center whitespace-nowrap rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50";
const MORE = "text-sm text-sky-700 hover:underline";
const Kv = ({ k, v }: { k: string; v: ReactNode }) => <div className="flex justify-between gap-3"><dt className="text-slate-500">{k}</dt><dd className="text-right">{v}</dd></div>;
