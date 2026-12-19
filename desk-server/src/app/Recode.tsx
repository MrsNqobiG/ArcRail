import { useState } from "react";
import { Btn, Table } from "@/app/ui";
import { api, useBooks, useConfirm } from "@/app/client";
import { confirmText } from "@/app/format";
import { fmtExact, usdc } from "@/lib/poc/money";
import { cannotRecode, findEntries, RECODE_BLOCKED, type EntryQuery } from "@/lib/poc/xero";

/** Xero's "Find and recode": search posted lines, tick some, move them to another account by journal. */
export function Recode() {
  const { books, run } = useBooks();
  const confirm = useConfirm();
  const [q, setQ] = useState({ account: "6000", from: "", to: "", memo: "", min: "", max: "" });
  const [picked, setPicked] = useState<string[]>([]);
  const [to, setTo] = useState("6200");
  if (!books) return null;
  let query: EntryQuery = {}, bad = false;
  try { query = { account: q.account || undefined, from: q.from || undefined, to: q.to || undefined, memo: q.memo || undefined, min: q.min ? usdc(q.min).toString() : undefined, max: q.max ? usdc(q.max).toString() : undefined }; } catch { bad = true; }
  const hits = bad ? [] : findEntries(books, query).slice().reverse();
  const recodable = (code: string) => !RECODE_BLOCKED.has(code);
  const input = "rounded border border-slate-300 px-2 py-1.5 text-sm";
  const set = (k: keyof typeof q, v: string) => { setQ({ ...q, [k]: v }); setPicked([]); };
  const toggle = (id: string) => setPicked(picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id]);
  return (
    <div className="space-y-3">
      <p className="text-xs text-slate-500">Search posted lines, tick the ones to move, and choose the new account. Each line gets a reversing and reposting journal on its original date; nothing already posted is edited. Wallet, receivable, payable, VAT and suspense lines follow their documents and cannot be recoded here.</p>
      <div className="grid gap-2 md:grid-cols-6">
        <select className={input} aria-label="Account" value={q.account} onChange={(e) => set("account", e.target.value)}><option value="">Any account</option>{books.accounts.map((a) => <option key={a.code} value={a.code}>{a.code} {a.name}</option>)}</select>
        <input type="date" className={input} value={q.from} onChange={(e) => set("from", e.target.value)} aria-label="From date" />
        <input type="date" className={input} value={q.to} onChange={(e) => set("to", e.target.value)} aria-label="To date" />
        <input className={input} aria-label="Memo contains" placeholder="Memo contains" value={q.memo} onChange={(e) => set("memo", e.target.value)} />
        <input className={input} aria-label="Minimum USDC" inputMode="decimal" placeholder="Min USDC" value={q.min} onChange={(e) => set("min", e.target.value)} />
        <input className={input} aria-label="Maximum USDC" inputMode="decimal" placeholder="Max USDC" value={q.max} onChange={(e) => set("max", e.target.value)} />
      </div>
      {bad && <p className="text-sm text-rose-600">Amounts must be numbers with at most 6 decimal places.</p>}
      <Table head={["", "Date", "Account", "Memo", "Amount"]} empty="No posted lines match." rows={hits.slice(0, 200).map((e) => [
        <input type="checkbox" aria-label={`Select ${e.id}`} title={cannotRecode(books, e) ?? undefined} disabled={!!cannotRecode(books, e)} checked={picked.includes(e.id)} onChange={() => toggle(e.id)} />,
        e.date, e.account, <span className="text-xs">{e.memo}</span>, <span className="tabular-nums">{fmtExact(e.amount)}</span>,
      ])} />
      <div className="flex flex-wrap items-center justify-end gap-2 text-sm">
        <span className="text-slate-500">{picked.length} selected · move to</span>
        <select className={input} aria-label="Move to account" value={to} onChange={(e) => setTo(e.target.value)}>{books.accounts.filter((a) => recodable(a.code)).map((a) => <option key={a.code} value={a.code}>{a.code} {a.name}</option>)}</select>
        <Btn kind="primary" small disabled={!picked.length} onClick={async () => { const name = books.accounts.find((a) => a.code === to)?.name ?? ""; if (!(await confirm(confirmText({ action: "recode", count: picked.length, to: `${to} ${name}` }), "Recode"))) return; const r = await run(`Recode ${picked.length} line(s)`, () => api("entries.recode", { ids: picked, account: to })); if (r) setPicked([]); }}>Recode</Btn>
      </div>
    </div>
  );
}
