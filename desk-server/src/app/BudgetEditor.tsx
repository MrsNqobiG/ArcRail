/** Accounting → Budgets: a monthly amount per income or expense account, filled across months, and the year's grid. */
import { useState } from "react";
import { Btn, Table } from "@/app/ui";
import { api, useBooks } from "@/app/client";
import { budgetFor } from "@/lib/poc/budgets";
import { fmt } from "@/lib/poc/money";
import { addMonths } from "@/lib/poc/reports";

export function BudgetEditor() {
  const { books, run } = useBooks();
  const thisMonth = new Date().toISOString().slice(0, 7);
  const [account, setAccount] = useState("4000");
  const [month, setMonth] = useState(thisMonth);
  const [months, setMonths] = useState("12");
  const [amount, setAmount] = useState("");
  if (!books) return null;
  const accts = books.accounts.filter((a) => a.type === "income" || a.type === "expense");
  const year = Array.from({ length: 12 }, (_, i) => addMonths(thisMonth + "-01", i).slice(0, 7));
  const used = accts.filter((a) => year.some((m) => budgetFor(books, a.code, m) > 0n));
  const input = "rounded border border-slate-300 px-2 py-1.5 text-sm";
  return (
    <div className="space-y-4">
      <p className="text-sm text-slate-600">Set a monthly budget per account. Reports → Budget vs actual compares it with the ledger.</p>
      <div className="flex flex-wrap items-end gap-2 text-xs text-slate-500">
        <label>Account<select className={`${input} mt-1 block`} value={account} onChange={(e) => setAccount(e.target.value)}>{accts.map((a) => <option key={a.code} value={a.code}>{a.code} {a.name}</option>)}</select></label>
        <label>From<input type="month" className={`${input} mt-1 block`} value={month} onChange={(e) => setMonth(e.target.value)} /></label>
        <label>Months<input className={`${input} mt-1 block w-16`} inputMode="numeric" value={months} onChange={(e) => setMonths(e.target.value)} /></label>
        <label>USDC a month<input className={`${input} mt-1 block w-28 text-right`} inputMode="decimal" placeholder="0.00" value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
        <Btn kind="primary" disabled={!month || !months} onClick={() => run("Set budget", () => api("budget.set", { account, month, months: Number(months), amount }))}>Set budget</Btn>
      </div>
      <Table caption="Budgets for the next 12 months" head={["Account", ...year.map((m) => m.slice(2)), "Total"]} num={year.map((_, i) => i + 1).concat(13)} empty="No budgets set for the next 12 months."
        rows={used.map((a) => { const v = year.map((m) => budgetFor(books, a.code, m)); return [`${a.code} ${a.name}`, ...v.map((x) => (x ? fmt(x) : "")), fmt(v.reduce((s, x) => s + x, 0n))]; })} />
    </div>
  );
}
