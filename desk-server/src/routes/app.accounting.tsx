import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { Btn, Card, Empty, Field, Money, PageTitle, Table, Tabs } from "@/app/ui";
import { api, useBooks } from "@/app/client";
import { TreasuryPanel } from "@/app/TreasuryPanel";
import { balance, MANUAL_BLOCKED } from "@/lib/poc/books";
import { WALLET_LABEL } from "@/lib/poc/reports";
import { Recode } from "@/app/Recode";
import { TrackingSetup } from "@/app/TrackingSetup";
import { BudgetEditor } from "@/app/BudgetEditor";
import { MoveToCollection } from "@/app/MoveToCollection";
import { FreshBooks } from "@/app/FreshBooks";
import { fmtExact, usdc } from "@/lib/poc/money";

export const Route = createFileRoute("/app/accounting")({ component: Accounting });

function Accounting() {
  const { books, run } = useBooks();
  const [tab, setTab] = useState<"chart" | "journals" | "recode" | "tax" | "tracking" | "budgets" | "treasury">("chart");
  const [narration, setNarration] = useState("");
  const [jl, setJl] = useState<{ account: string; debit: string; credit: string; tracking?: Record<string, string> }[]>([{ account: "6000", debit: "", credit: "" }, { account: "1010", debit: "", credit: "" }]);
  if (!books) return null;
  const sum = (k: "debit" | "credit") => jl.reduce((s, l) => { try { return s + (l[k] ? usdc(l[k]) : 0n); } catch { return s; } }, 0n);
  const balanced = sum("debit") === sum("credit") && sum("debit") > 0n;
  const journals = [...new Set(books.entries.filter((e) => e.ref === "manual").map((e) => e.txn))];
  const input = "w-full min-w-0 rounded border border-slate-300 px-2 py-1.5 text-sm text-slate-800";
  return (
    <div>
      <PageTitle title="Accounting" sub="Chart of accounts, manual journals, tax rates and treasury" actions={<Link to="/app/archive" className="text-sm text-sky-700 hover:underline">Archived books</Link>} />
      <div className="mb-4"><FreshBooks /></div>
      <div className="mb-4"><MoveToCollection /></div>
      <Card>
        <Tabs value={tab} onChange={setTab} tabs={[{ id: "chart", label: "Chart of accounts" }, { id: "journals", label: "Manual journals" }, { id: "recode", label: "Find and recode" }, { id: "tax", label: "Tax rates" }, { id: "tracking", label: "Tracking" }, { id: "budgets", label: "Budgets" }, { id: "treasury", label: "Treasury (Arc App Kits)" }]} />
        {tab === "chart" && <Table caption="Chart of accounts" head={["Code", "Name", "Type", "Balance"]} num={[3]} rows={books.accounts.map((a) => [a.code, <span>{a.name}{WALLET_LABEL[a.code] && <span className="block text-xs text-slate-500">{WALLET_LABEL[a.code]}</span>}{a.live && <span className="ml-2 rounded bg-emerald-50 px-1.5 text-xs text-emerald-700">live on Arc</span>}</span>, a.type, <Money v={balance(books, a.code)} zar={false} />])} />}
        {tab === "journals" && <div className="space-y-4">
          <div className="rounded border border-slate-200 p-3">
            <Field label="Narration" className="mb-2"><input className={input} placeholder="e.g. Accrue October audit fee" value={narration} onChange={(e) => setNarration(e.target.value)} /></Field>
            {jl.map((l, i) => <div key={i} className="mb-1 grid grid-cols-2 gap-2 sm:grid-cols-[1fr_8rem_8rem]">
              <Field label={`Line ${i + 1} account`} hidden className="col-span-2 sm:col-span-1"><select className={input} value={l.account} onChange={(e) => setJl(jl.map((x, j) => (j === i ? { ...x, account: e.target.value } : x)))}>{books.accounts.filter((a) => !MANUAL_BLOCKED.has(a.code)).map((a) => <option key={a.code} value={a.code}>{a.code} {a.name}</option>)}</select></Field>
              <Field label={`Line ${i + 1} debit`} hidden><input className={`${input} text-right tabular-nums`} inputMode="decimal" placeholder="Debit" value={l.debit} onChange={(e) => setJl(jl.map((x, j) => (j === i ? { ...x, debit: e.target.value } : x)))} /></Field>
              <Field label={`Line ${i + 1} credit`} hidden><input className={`${input} text-right tabular-nums`} inputMode="decimal" placeholder="Credit" value={l.credit} onChange={(e) => setJl(jl.map((x, j) => (j === i ? { ...x, credit: e.target.value } : x)))} /></Field>
              {["income", "expense"].includes(books.accounts.find((a) => a.code === l.account)?.type ?? "") && (books.tracking ?? []).filter((c) => c.options.length).map((c) => (
                <Field key={c.id} label={`Line ${i + 1} ${c.name}`} hidden><select className={input} value={l.tracking?.[c.id] ?? ""} onChange={(e) => setJl(jl.map((x, j) => (j === i ? { ...x, tracking: { ...x.tracking, [c.id]: e.target.value } } : x)))}><option value="">{c.name}: none</option>{c.options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></Field>
              ))}
            </div>)}
            <div className="mt-2 flex flex-wrap items-center gap-3"><Btn small onClick={() => setJl([...jl, { account: "6000", debit: "", credit: "" }])}>Add line</Btn>
              <span className={`text-sm ${balanced ? "text-emerald-700" : "text-slate-500"}`}>Debits {fmtExact(sum("debit"))} · Credits {fmtExact(sum("credit"))}{!balanced && " · must balance"}</span>
              <Btn small kind="primary" disabled={!balanced} onClick={() => run("Post journal", () => api("journal.create", { narration, lines: jl })).then(() => { setNarration(""); setJl([{ account: "6000", debit: "", credit: "" }, { account: "1010", debit: "", credit: "" }]); })}>Post</Btn></div>
          </div>
          <Table caption="Manual journals" head={["Journal", "Date", "Narration", "Lines"]} empty={<Empty text="No manual journals yet. Fill in the lines above; Post unlocks once debits equal credits." />} rows={journals.map((t) => { const es = books.entries.filter((e) => e.txn === t); return [t, es[0]!.date, es[0]!.memo, <div className="text-xs">{es.map((e) => <div key={e.id} className="tabular-nums">{e.account}: {fmtExact(e.amount)}</div>)}</div>]; })} />
        </div>}
        {tab === "recode" && <Recode />}
        {tab === "tax" && <Table caption="Tax rates" head={["Name", "Rate", "Used for"]} num={[1]} rows={[["Standard VAT", "15%", "Most sales and purchases"], ["Zero-rated", "0%", "Exports and basic foods"], ["Exempt", "—", "Financial services, residential rent"]]} />}
        {tab === "tracking" && <TrackingSetup />}
        {tab === "budgets" && <BudgetEditor />}
        {tab === "treasury" && <TreasuryPanel />}
      </Card>
    </div>
  );
}
