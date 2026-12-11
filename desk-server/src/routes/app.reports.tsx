import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { Card, Empty, Money, PageTitle, Btn } from "@/app/ui";
import { useBooks } from "@/app/client";
import { downloadCsv, reportCsvCell } from "@/app/format";
import { aged, balanceSheet, balanceSheetCompare, BUCKETS, cashSummary, comparisonRange, drillRange, priorAsAt, profitLossCompare, type CmpRow, type CompareMode, profitLoss, trialBalance, vat201 } from "@/lib/poc/reports";
import { fmt, fmtExact } from "@/lib/poc/money";
import { budgetVsActual } from "@/lib/poc/budgets";
import { generalLedgerTracked, parseTrackingFilter, profitLossByTracking, profitLossTracked } from "@/lib/poc/tracking";

interface Search { name?: string; account?: string; from?: string; to?: string; compare?: string; track?: string; category?: string }
const str = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : undefined); // ?account=4000 parses as a number
export const Route = createFileRoute("/app/reports")({
  component: Reports,
  validateSearch: (s: Record<string, unknown>): Search => ({ name: str(s.name), account: str(s.account), from: str(s.from), to: str(s.to), compare: str(s.compare), track: str(s.track), category: str(s.category) }),
});

const LIST = [
  ["profit-loss", "Profit and loss"], ["balance-sheet", "Balance sheet"], ["trial-balance", "Trial balance"], ["aged-receivables", "Aged receivables"],
  ["aged-payables", "Aged payables"], ["cash-summary", "Cash summary"], ["general-ledger", "General ledger"], ["vat201", "VAT201 return"], ["executive", "Executive summary"], ["profit-loss-tracking", "P&L by tracking"], ["budget-vs-actual", "Budget vs actual"],
] as const;
type Name = (typeof LIST)[number][0];
type Row = { label: string; amount?: bigint; strong?: boolean; cols?: bigint[]; code?: string };

function Reports() {
  const { books } = useBooks();
  const search = Route.useSearch();
  const navigate = useNavigate({ from: "/app/reports" });
  const set = (patch: Search) => navigate({ search: (s: Search) => ({ ...s, ...patch }), replace: true });
  const name = (LIST.some((l) => l[0] === search.name) ? search.name : "profit-loss") as Name;
  const from = search.from ?? new Date().getFullYear() + "-01-01"; // "" = from the first entry
  const to = search.to || new Date().toISOString().slice(0, 10);
  const account = search.account || "1000";
  const setName = (n: Name) => set({ name: n }), setFrom = (v: string) => set({ from: v }), setTo = (v: string) => set({ to: v }), setAccount = (v: string) => set({ account: v });
  if (!books) return null;
  const drill = drillRange(name, from || undefined, to);
  const compare = (search.compare === "previous" || search.compare === "year" ? search.compare : "") as CompareMode | "";
  const cmp = (x: CmpRow) => ({ label: `${x.code} ${x.name}`, cols: [x.amount, x.prior, x.change], code: x.code });
  const tot = (label: string, t: { amount: bigint; prior: bigint; change: bigint }) => ({ label, cols: [t.amount, t.prior, t.change], strong: true });
  const track = parseTrackingFilter(books, search.track);
  const cats = books.tracking ?? [];
  let note = "";
  let rows: Row[] = [], head: string[] = ["", "USDC"];
  if (name === "profit-loss" && compare) {
    const p = comparisonRange(from || "2000-01-01", to, compare), r = profitLossCompare(books, from || undefined, to, p.from, p.to);
    head = ["", "This period", `${p.from} to ${p.to}`, "Change"]; note = `Compared with ${p.from} to ${p.to}`;
    rows = [{ label: "Income", strong: true }, ...r.income.map(cmp), tot("Total income", r.totalIncome), { label: "Expenses", strong: true }, ...r.expenses.map(cmp), tot("Total expenses", r.totalExpenses), tot("Net profit", r.netProfit)];
  } else if (name === "balance-sheet" && compare) {
    const pTo = priorAsAt(to, compare), r = balanceSheetCompare(books, to, pTo);
    head = ["", `As at ${to}`, `As at ${pTo}`, "Change"]; note = `Compared with ${pTo}`;
    rows = [{ label: "Assets", strong: true }, ...r.assets.map(cmp), tot("Total assets", r.totalAssets), { label: "Liabilities", strong: true }, ...r.liabilities.map(cmp), tot("Total liabilities", r.totalLiabilities),
      { label: "Equity", strong: true }, ...r.equity.map(cmp), tot("Total equity", r.totalEquity)];
  } else if (name === "budget-vs-actual") {
    const r = budgetVsActual(books, from || to.slice(0, 4) + "-01-01", to);
    head = ["", "Budget", "Actual", "Variance"]; note = "Variance is favourable when positive: income above budget, spend below it";
    const pct = (bp: number | null) => (bp === null ? "" : ` (${bp > 0 ? "+" : ""}${(bp / 100).toFixed(2)}%)`);
    const v = (x: { code: string; name: string; budget: bigint; actual: bigint; variance: bigint; varianceBp: number | null }) => ({ label: `${x.code} ${x.name}${pct(x.varianceBp)}`, cols: [x.budget, x.actual, x.variance], code: x.code });
    const t = (label: string, x: { budget: bigint; actual: bigint; variance: bigint }) => ({ label, cols: [x.budget, x.actual, x.variance], strong: true });
    rows = [{ label: "Income", strong: true }, ...r.income.map(v), t("Total income", r.totalIncome), { label: "Expenses", strong: true }, ...r.expenses.map(v), t("Total expenses", r.totalExpenses), t("Net profit", r.netProfit)];
  } else if (name === "profit-loss-tracking") {
    const cat = cats.find((c) => c.id === search.category) ?? cats[0];
    if (cat) {
      const r = profitLossByTracking(books, cat.id, from || undefined, to);
      head = ["", ...r.columns.map((c) => c.name), "Total"];
      const split = (x: { code: string; name: string; amounts: bigint[]; total: bigint }) => ({ label: `${x.code} ${x.name}`, cols: [...x.amounts, x.total], code: x.code });
      rows = [{ label: "Income", strong: true }, ...r.income.map(split), { label: "Total income", cols: [...r.totalIncome, r.total.income], strong: true },
        { label: "Expenses", strong: true }, ...r.expenses.map(split), { label: "Total expenses", cols: [...r.totalExpenses, r.total.expenses], strong: true }, { label: "Net profit", cols: [...r.netProfit, r.total.netProfit], strong: true }];
    }
  } else if (name === "profit-loss") {
    const r = profitLossTracked(books, from || undefined, to, track);
    rows = [{ label: "Income", strong: true }, ...r.income.map((x) => ({ label: `${x.code} ${x.name}`, amount: x.amount, code: x.code })), { label: "Total income", amount: r.totalIncome, strong: true },
      { label: "Expenses", strong: true }, ...r.expenses.map((x) => ({ label: `${x.code} ${x.name}`, amount: x.amount, code: x.code })), { label: "Total expenses", amount: r.totalExpenses, strong: true }, { label: "Net profit", amount: r.netProfit, strong: true }];
  } else if (name === "balance-sheet") {
    const r = balanceSheet(books, to);
    rows = [{ label: "Assets", strong: true }, ...r.assets.map((x) => ({ label: `${x.code} ${x.name}`, amount: x.amount, code: x.code })), { label: "Total assets", amount: r.totalAssets, strong: true },
      { label: "Liabilities", strong: true }, ...r.liabilities.map((x) => ({ label: `${x.code} ${x.name}`, amount: x.amount, code: x.code })), { label: "Total liabilities", amount: r.totalLiabilities, strong: true },
      { label: "Equity", strong: true }, ...r.equity.map((x) => ({ label: `${x.code} ${x.name}`, amount: x.amount, code: x.code })), { label: "Total equity", amount: r.totalEquity, strong: true },
      { label: "Net assets (assets − liabilities)", amount: r.totalAssets - r.totalLiabilities, strong: true }];
  } else if (name === "trial-balance") {
    const r = trialBalance(books, to); head = ["Account", "Debit", "Credit"];
    rows = [...r.rows.map((x) => ({ label: `${x.code} ${x.name}`, cols: [x.debit, x.credit], code: x.code })), { label: "Total", cols: [r.debit, r.credit], strong: true }];
  } else if (name === "aged-receivables" || name === "aged-payables") {
    const r = aged(books, name === "aged-receivables" ? "receivables" : "payables", to); head = ["Contact", ...BUCKETS, "Total"];
    rows = [...r.rows.map((x) => ({ label: x.contact, cols: [...x.buckets, x.total] })), { label: "Total", cols: [...r.totals, r.total], strong: true }];
  } else if (name === "cash-summary") {
    head = ["Month", "Cash in", "Cash out", "Net"];
    rows = cashSummary(books, 12).map((c) => ({ label: c.month, cols: [c.cashIn, c.cashOut, c.cashIn - c.cashOut] }));
  } else if (name === "general-ledger") {
    const r = generalLedgerTracked(books, account, from || undefined, to, track); head = ["Date · memo", "Amount", "Running balance"];
    rows = [{ label: "Opening balance", cols: [0n, r.opening], strong: true }, ...r.rows.map((e) => ({ label: `${e.date} · ${e.memo}`, cols: [BigInt(e.amount), e.running] })), { label: "Closing balance", cols: [0n, r.closing], strong: true }];
  } else if (name === "vat201") {
    const r = vat201(books, from || undefined, to);
    rows = [{ label: "Output VAT on sales (field 4)", amount: r.output }, { label: "Input VAT on purchases (field 15)", amount: r.input }, { label: r.net >= 0n ? "VAT payable to SARS" : "VAT refundable", amount: r.net, strong: true }];
  } else {
    const pl = profitLoss(books, from || undefined, to), bs = balanceSheet(books, to), ar = aged(books, "receivables", to), ap = aged(books, "payables", to);
    rows = [{ label: "Income", amount: pl.totalIncome }, { label: "Expenses", amount: pl.totalExpenses }, { label: "Net profit", amount: pl.netProfit, strong: true },
      { label: "Total assets", amount: bs.totalAssets }, { label: "Total liabilities", amount: bs.totalLiabilities }, { label: "Owed to you", amount: ar.total }, { label: "You owe", amount: ap.total }];
  }
  const csv = () => downloadCsv(name, [head, ...rows.map((r) => [r.label, ...(r.cols ? r.cols.map((v, j) => reportCsvCell(r.label, j, v, fmtExact)) : r.amount !== undefined ? [fmtExact(r.amount)] : [])])]);
  const input = "rounded border border-slate-300 px-2 py-1.5 text-sm";
  return (
    <div className="grid min-w-0 gap-5 lg:grid-cols-[220px_1fr]">
      <Card title="Reports"><ul aria-label="Reports" className="space-y-1 text-sm">{LIST.map(([id, label]) => <li key={id}><button type="button" aria-current={name === id ? "page" : undefined} onClick={() => setName(id)} className={`w-full rounded px-2 py-1 text-left ${name === id ? "bg-sky-50 font-medium text-sky-700" : "hover:bg-slate-50"}`}>{label}</button></li>)}</ul></Card>
      <div className="min-w-0">
        <PageTitle title={LIST.find((l) => l[0] === name)![1]} sub={`${books.org.name} · USDC, with ZAR at ${books.org.rate} (${books.org.rateSource})`} actions={<Btn onClick={csv}>Export CSV</Btn>} />
        <div className="mb-4 flex flex-wrap gap-3 text-xs text-slate-500">
          {!["balance-sheet", "trial-balance", "aged-receivables", "aged-payables", "cash-summary"].includes(name) && <label>From <input type="date" className={input} value={from} onChange={(e) => setFrom(e.target.value)} /></label>}
          {name !== "cash-summary" && <label>{["balance-sheet", "trial-balance", "aged-receivables", "aged-payables"].includes(name) ? "As at" : "To"} <input type="date" className={input} value={to} onChange={(e) => setTo(e.target.value)} /></label>}
          {(name === "profit-loss" || name === "balance-sheet") && <label>Compare with <select className={input} value={compare} onChange={(e) => set({ compare: e.target.value || undefined })}><option value="">No comparison</option><option value="previous">{name === "profit-loss" ? "Previous period" : "One month earlier"}</option><option value="year">Same period last year</option></select></label>}
          {note && <span className="self-center">{note}</span>}
          {((name === "profit-loss" && !compare) || name === "general-ledger") && cats.length > 0 && <label>Tracking <select className={input} value={search.track ?? ""} onChange={(e) => set({ track: e.target.value || undefined })}><option value="">All lines</option>{cats.map((c) => <optgroup key={c.id} label={c.name}>{c.options.map((o) => <option key={o.id} value={`${c.id}:${o.id}`}>{o.name}</option>)}<option value={`${c.id}:none`}>No {c.name.toLowerCase()}</option></optgroup>)}</select></label>}
          {name === "profit-loss-tracking" && (cats.length ? <label>Split by <select className={input} value={search.category ?? cats[0]!.id} onChange={(e) => set({ category: e.target.value })}>{cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label> : <span className="self-center">Add a tracking category under Accounting → Tracking first.</span>)}
          {name === "general-ledger" && <label>Account <select className={input} value={account} onChange={(e) => setAccount(e.target.value)}>{books.accounts.map((a) => <option key={a.code} value={a.code}>{a.code} {a.name}</option>)}</select></label>}
        </div>
        <Card>
          {rows.length === 0 ? <Empty text="Nothing in this report for these dates. Try an earlier From date, or record some activity first." /> : <div className="relative -mx-4 overflow-x-auto px-4"><table className="w-full min-w-max text-sm">
            <caption className="sr-only">{LIST.find((l) => l[0] === name)![1]}</caption>
            <thead><tr className="border-b border-slate-200 text-left text-xs uppercase text-slate-500">{head.map((h, i) => <th key={i} scope="col" className={`py-2 ${i ? "pl-4 text-right" : ""}`}>{h || <span className="sr-only">Line</span>}</th>)}</tr></thead>
            <tbody>{rows.map((r, i) => (
              <tr key={i} className={`border-b border-slate-100 ${r.strong ? "font-semibold" : ""}`}>
                <td className="py-1.5">{r.code && r.code !== "—" ? <Link to="/app/reports" search={{ name: "general-ledger", account: r.code, from: drill.from ?? "", to: drill.to ?? "", track: name === "profit-loss" ? search.track : undefined }} className="text-sky-700 hover:underline" title="Open the general ledger for this account">{r.label}</Link> : r.label}</td>
                {r.cols ? r.cols.map((c, j) => <td key={j} className="pl-4 text-right tabular-nums">{c === 0n && r.label.includes("balance") && j === 0 ? "" : name === "general-ledger" ? fmtExact(c) : fmt(c)}</td>) : <td className="pl-4 text-right">{r.amount !== undefined && <Money v={r.amount} tidy />}</td>}
              </tr>))}</tbody>
          </table></div>}
        </Card>
      </div>
    </div>
  );
}
