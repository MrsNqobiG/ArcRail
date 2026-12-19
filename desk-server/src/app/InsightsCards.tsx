/** Dashboard cards for Xero's business snapshot. Plain markup on the shared Card, Money and Table parts. */
import { Link } from "@tanstack/react-router";
import type { Books } from "@/lib/poc/books";
import { insights } from "@/lib/poc/insights";
import { cashForecast } from "@/lib/poc/cashflow";
import { thingsToDo, type ThingToDo } from "@/lib/poc/actions";
import { useState } from "react";
import { WhereMoneyIs } from "@/app/WhereMoneyIs";
import { fmt } from "@/lib/poc/money";
import { Card, Money, Table } from "@/app/ui";

const today = () => new Date().toISOString().slice(0, 10);
const abs = (v: bigint) => (v < 0n ? -v : v);

export function InsightsCards({ books }: { books: Books }) {
  const x = insights(books, today(), 6);
  const max = x.profit.reduce((m, p) => (abs(p.netProfit) > m ? abs(p.netProfit) : p.income > m ? p.income : m), 1n);
  return (
    <div className="grid gap-4 lg:grid-cols-4">
      <WhereMoneyIs books={books} />
      <ThingsToDoCard books={books} />
      <Card title="Profit trend (6 months)" className="lg:col-span-2" action={<Link to="/app/reports" search={{ name: "profit-loss" }} className="text-sm text-sky-700 hover:underline">Profit and loss</Link>}>
        <div className="flex h-36 items-end gap-3">
          {x.profit.map((p) => (
            <div key={p.month} className="flex flex-1 flex-col items-center gap-1" title={`${p.month}: income ${fmt(p.income)}, expenses ${fmt(p.expenses)}, profit ${fmt(p.netProfit)}`}>
              <div className="flex h-28 w-full items-end justify-center gap-1">
                <div className="w-1/3 rounded-t bg-sky-400" style={{ height: `${Number((p.income * 110n) / max)}px` }} />
                <div className={`w-1/3 rounded-t ${p.netProfit < 0n ? "bg-rose-400" : "bg-emerald-500"}`} style={{ height: `${Number((abs(p.netProfit) * 110n) / max)}px` }} />
              </div>
              <span className="text-xs text-slate-500">{p.month}</span>
              <span className="sr-only">Income {fmt(p.income)}, net profit {fmt(p.netProfit)} USDC</span>
            </div>
          ))}
        </div>
        <p className="mt-2 text-xs text-slate-500"><span className="mr-1 inline-block h-2 w-2 rounded-full bg-sky-400" />Income <span className="ml-4 mr-1 inline-block h-2 w-2 rounded-full bg-emerald-500" />Net profit (red: a loss)</p>
      </Card>
      <Card title="Owed, as at today" className="lg:col-span-2">
        <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm">
          <Kv k={`Customers owe you (${x.owed.count})`} v={<Money v={x.owed.total} zar={false} tidy />} />
          <Kv k={`of which overdue (${x.owed.overdueCount})`} v={<Money v={x.owed.overdue} zar={false} tidy className={x.owed.overdue ? "text-rose-700" : ""} />} />
          <Kv k={`You owe suppliers (${x.toPay.count})`} v={<Money v={x.toPay.total} zar={false} tidy />} />
          <Kv k={`of which overdue (${x.toPay.overdueCount})`} v={<Money v={x.toPay.overdue} zar={false} tidy className={x.toPay.overdue ? "text-rose-700" : ""} />} />
        </dl>
      </Card>
      <Card title="Top customers" className="lg:col-span-2" action={<Link to="/app/sales" className="text-sm text-sky-700 hover:underline">Sales</Link>}>
        <Table head={["Customer", "Sales", "Owes"]} num={[1, 2]} empty="No sales in the last 6 months." rows={x.topCustomers.map((c) => [c.name, <Money v={c.amount} zar={false} tidy />, <Money v={c.owed} zar={false} tidy />])} />
        {x.customersOther !== 0n && <p className="mt-2 text-xs text-slate-500">Everyone else: {fmt(x.customersOther)} USDC</p>}
      </Card>
      <Card title="Top suppliers" className="lg:col-span-2" action={<Link to="/app/purchases" className="text-sm text-sky-700 hover:underline">Purchases</Link>}>
        <Table head={["Supplier", "Spend", "You owe"]} num={[1, 2]} empty="No spend in the last 6 months." rows={x.topSuppliers.map((c) => [c.name, <Money v={c.amount} zar={false} tidy />, <Money v={c.owed} zar={false} tidy />])} />
        {x.suppliersOther !== 0n && <p className="mt-2 text-xs text-slate-500">Fees, journals and other spend: {fmt(x.suppliersOther)} USDC</p>}
      </Card>
      <Card title="Settlements and fees" className="lg:col-span-4">
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-3">
          <Kv k="Received (gross)" v={<Money v={x.settlement.gross} zar={false} tidy />} />
          <Kv k={`Fees kept (${x.settlement.feeBp / 100}%)`} v={<Money v={x.settlement.fees} zar={false} tidy />} />
          <Kv k={`Paid out to you (${x.settlement.settled.count})`} v={<Money v={x.settlement.settled.net} zar={false} tidy />} />
          <Kv k={`Payouts queued (${x.settlement.inFlight.count})`} v={<Money v={x.settlement.inFlight.net} zar={false} tidy />} />
          <Kv k="Fees in the last 6 months" v={<Money v={x.settlement.feesInPeriod} zar={false} tidy />} />
        </dl>
      </Card>
      <CashForecastCard books={books} />
    </div>
  );
}

/** Xero's short-term cash flow: 30/60/90 days from open invoices and bills, plus payouts on their way to you. */
export function CashForecastCard({ books }: { books: Books }) {
  const f = cashForecast(books, today());
  return (
    <Card title="Cash flow: next 30, 60 and 90 days" className="lg:col-span-4">
      <Table caption="Cash forecast" head={["", "Money in", f.feeBp ? `Fees (${f.feeBp / 100}%)` : "Fees", "Money out", "Net", "Total cash", "Operating wallet"]} num={[1, 2, 3, 4, 5, 6]}
        rows={[
          ["Today", "", "", "", "", <Money v={f.opening.total} zar={false} tidy />, <Money v={f.opening.operating} zar={false} tidy />],
          ...f.horizons.map((h) => [`By ${h.until} (${h.days} days)`, <Money v={h.moneyIn} zar={false} tidy />, <Money v={h.fees} zar={false} tidy />, <Money v={h.moneyOut} zar={false} tidy />, <Money v={h.net} zar={false} tidy />, <Money v={h.closing} zar={false} tidy className="font-semibold" />, <Money v={h.operatingClosing} zar={false} tidy className={h.operatingClosing < 0n ? "text-rose-700" : ""} />]),
        ]} />
      <p className="mt-2 text-xs text-slate-500">
        Overdue items count as due today ({fmt(f.overdue.moneyIn)} in, {fmt(f.overdue.moneyOut)} out). {f.queuedPayouts.count > 0 && `${f.queuedPayouts.count} queued payout${f.queuedPayouts.count > 1 ? "s" : ""} (${fmt(f.queuedPayouts.net)} USDC) will move to your operating wallet. `}
        {(f.later.moneyIn > 0n || f.later.moneyOut > 0n) && `Due after 90 days: ${fmt(f.later.moneyIn)} in, ${fmt(f.later.moneyOut)} out.`}
      </p>
      <details className="mt-2 text-sm"><summary className="cursor-pointer text-sky-700">Expected items ({f.items.length})</summary>
        <Table caption="Expected invoices and bills" head={["Due", "Document", "Contact", "Amount", "When"]} num={[3]} empty="Nothing open."
          rows={f.items.map((i) => [i.dueDate, <Link to={i.kind === "invoice" ? "/app/sales" : "/app/purchases"} className="text-sky-700 hover:underline">{i.number}</Link>, i.contact, <Money v={i.amount} zar={false} tidy />, i.bucket === "overdue" ? <span className="text-rose-700">overdue</span> : i.bucket === "later" ? "after 90 days" : `within ${i.bucket} days`])} />
      </details>
    </Card>
  );
}

export const Kv = ({ k, v }: { k: string; v: React.ReactNode }) => <div className="flex justify-between gap-3"><dt className="text-slate-500">{k}</dt><dd className="text-right">{v}</dd></div>;

/** Xero's "things to do": most urgent first, each linked to the page where it is done. */
export function ThingsToDoCard({ books }: { books: Books }) {
  const list = thingsToDo(books, today(), typeof window === "undefined" ? "" : window.location.origin);
  return (
    <Card title={`Things to do (${list.length})`} className="lg:col-span-4">
      {list.length === 0 ? <p className="text-sm text-slate-500">Nothing needs you right now.</p> : (
        <ul className="divide-y divide-slate-100 text-sm">{list.map((a) => <ToDo key={a.id} a={a} />)}</ul>
      )}
    </Card>
  );
}

function ToDo({ a }: { a: ThingToDo }) {
  const [open, setOpen] = useState(false);
  const r = a.reminder;
  return (
    <li className="py-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className={`inline-block h-2 w-2 rounded-full ${a.priority === 1 ? "bg-rose-500" : "bg-amber-400"}`} aria-label={a.priority === 1 ? "Urgent" : "Soon"} />
        <Link to={a.href} className="font-medium text-sky-700 hover:underline">{a.title}</Link>
        <span className="text-slate-500">{a.detail}</span>
        {a.amount !== undefined && <Money v={a.amount} zar={false} tidy className="ml-auto" />}
        {r && <button type="button" className="text-xs text-sky-700 hover:underline" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Hide reminder" : "Draft reminder"}</button>}
      </div>
      {r && open && (
        <div className="mt-2 rounded border border-slate-200 bg-slate-50 p-3">
          <p className="text-xs text-slate-500">To: {r.to ?? "no email on file for this customer"} · Subject: {r.subject}</p>
          <pre className="mt-2 whitespace-pre-wrap font-sans text-sm text-slate-700">{r.body}</pre>
          <div className="mt-2 flex gap-3 text-xs">
            <button type="button" className="text-sky-700 hover:underline" onClick={() => void navigator.clipboard?.writeText(`${r.subject}

${r.body}`)}>Copy</button>
            {r.to && <a className="text-sky-700 hover:underline" href={`mailto:${encodeURIComponent(r.to)}?subject=${encodeURIComponent(r.subject)}&body=${encodeURIComponent(r.body)}`}>Open in your email app</a>}
            <span className="text-slate-500">ArcRail does not send it for you.</span>
          </div>
        </div>
      )}
    </li>
  );
}
