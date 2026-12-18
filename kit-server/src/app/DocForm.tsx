import { useState } from "react";
import { Btn, Card } from "@/app/ui";
import { useBooks } from "@/app/client";
import { lineNet, outstanding, parseQty, totals, type Line } from "@/lib/poc/books";
import { fmtExact, usdc } from "@/lib/poc/money";
import { fmtZar, usdcToZarCents, zarCents, zarCentsToUsdc } from "@/lib/poc/fiat/fx";
import { lineFromItem } from "@/lib/poc/xero";

interface LineIn { description: string; qty: string; unit: string; vatBp: string; account: string; tracking?: Record<string, string> }
const blank = (account: string): LineIn => ({ description: "", qty: "1", unit: "", vatBp: "1500", account, tracking: {} });

/** Xero-style document editor: contact, dates, line items, VAT, live totals. */
export function DocForm({ side, kinds, onSave, onCancel }: { side: "customer" | "supplier"; kinds: { id: string; label: string }[]; onSave: (d: Record<string, unknown>) => Promise<unknown>; onCancel: () => void }) {
  const { books } = useBooks();
  const defAcct = side === "customer" ? "4000" : "6000";
  const [kind, setKind] = useState(kinds[0]!.id);
  const [contactId, setContactId] = useState("");
  const [dueDate, setDue] = useState(new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10));
  const [reference, setRef] = useState("");
  const [repeating, setRepeating] = useState(false);
  const [appliesTo, setAppliesTo] = useState("");
  const [lines, setLines] = useState<LineIn[]>([blank(defAcct)]);
  /** Rand invoices and settlement currency (SIMULATION: no real rand moves). */
  const [currency, setCurrency] = useState<"USDC" | "ZAR">("USDC");
  const [settleIn, setSettleIn] = useState<"" | "USDC" | "ZAR">("");
  const rate = books?.org.rate ?? "18.10";
  const accounts = books?.accounts.filter((a) => (side === "customer" ? a.type === "income" : a.type === "expense")) ?? [];
  let t = { subtotal: 0n, vat: 0n, total: 0n }, bad = false;
  /** The line as the books will hold it; throws on a bad price or quantity. */
  const zar = currency === "ZAR" && kind === "invoice";
  const asLine = (l: LineIn): Line => ({ description: l.description, qty4: String(parseQty(l.qty)), unit: (zar ? zarCentsToUsdc(zarCents(l.unit), rate) : usdc(l.unit)).toString(), vatBp: Number(l.vatBp), account: l.account });
  const qtyOk = (q: string) => { try { parseQty(q); return true; } catch { return false; } };
  try { t = totals(lines.filter((l) => l.unit && qtyOk(l.qty)).map(asLine)); } catch { bad = true; }
  const qtyBad = lines.some((l) => l.unit && !qtyOk(l.qty));
  const isCn = kind === "credit_note";
  const owing = (books?.sales ?? []).filter((d) => d.kind === "invoice" && d.contactId === contactId && ["awaiting_payment", "partly_paid", "overdue"].includes(d.status) && outstanding(d) > 0n);
  const set = (i: number, k: keyof LineIn, v: string) => setLines(lines.map((l, j) => (j === i ? { ...l, [k]: v } : l)));
  const items = (books?.items ?? []).filter((it) => it.side === (side === "customer" ? "sales" : "purchases"));
  const pick = (i: number, id: string) => { const it = items.find((x) => x.id === id); if (it) setLines(lines.map((l, j) => (j === i ? { ...lineFromItem(it, qtyOk(l.qty) ? l.qty : "1"), tracking: l.tracking } : l))); };
  const input = "rounded border border-slate-300 px-2 py-1.5 text-sm";
  const cats = books?.tracking?.filter((c) => c.options.length) ?? [];
  const setTrack = (i: number, cat: string, opt: string) => setLines(lines.map((l, j) => (j === i ? { ...l, tracking: { ...l.tracking, [cat]: opt } } : l)));
  return (
    <Card title={`New ${kinds.find((k) => k.id === kind)?.label.toLowerCase()}`} className="mb-5">
      <div className="grid gap-3 md:grid-cols-5">
        <label className="text-xs text-slate-500">Type<select className={`${input} mt-1 w-full`} value={kind} onChange={(e) => setKind(e.target.value)}>{kinds.map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}</select></label>
        <label className="text-xs text-slate-500 md:col-span-2">{side === "customer" ? "Customer" : "Supplier"}<select className={`${input} mt-1 w-full`} value={contactId} onChange={(e) => { setContactId(e.target.value); setAppliesTo(""); }}><option value="">Choose…</option>{books?.contacts.filter((c) => c.kind === side && !c.archived).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        <label className="text-xs text-slate-500">Due date<input type="date" className={`${input} mt-1 w-full`} value={dueDate} onChange={(e) => setDue(e.target.value)} /></label>
        <label className="text-xs text-slate-500">Reference<input className={`${input} mt-1 w-full`} value={reference} onChange={(e) => setRef(e.target.value)} /></label>
        {side === "customer" && kind === "invoice" && books?.fiat && <>
          <label className="text-xs text-slate-500">Currency<select className={`${input} mt-1 w-full`} value={currency} onChange={(e) => setCurrency(e.target.value as "USDC" | "ZAR")}><option value="USDC">USDC</option><option value="ZAR">Rand (ZAR, simulated)</option></select></label>
          <label className="text-xs text-slate-500">Settle the merchant in<select className={`${input} mt-1 w-full`} value={settleIn} onChange={(e) => setSettleIn(e.target.value as "" | "USDC" | "ZAR")}><option value="">Default ({books.fiat.settleIn === "ZAR" ? "rand, T+1" : "USDC"})</option><option value="USDC">USDC</option><option value="ZAR">Rand, T+1 (simulated)</option></select></label>
        </>}
        {isCn && <label className="text-xs text-slate-500 md:col-span-2">Applies to invoice<select className={`${input} mt-1 w-full`} value={appliesTo} onChange={(e) => setAppliesTo(e.target.value)}><option value="">{contactId ? (owing.length ? "Choose…" : "No approved invoice owing for this customer") : "Choose the customer first"}</option>{owing.map((d) => <option key={d.id} value={d.id}>{d.number} · owes {fmtExact(outstanding(d))}</option>)}</select></label>}
      </div>
      <div className="relative -mx-4 mt-4 overflow-x-auto px-4"><table className="w-full min-w-max text-sm">
        <thead><tr className="text-left text-xs text-slate-500">{items.length > 0 && <th scope="col" className="py-1">Item</th>}<th scope="col" className="py-1">Description</th><th scope="col">Qty</th><th scope="col">Unit price (USDC)</th><th scope="col">Account</th>{cats.map((c) => <th key={c.id} scope="col">{c.name}</th>)}<th scope="col">VAT</th><th scope="col" className="text-right">Amount</th><th scope="col"><span className="sr-only">Remove</span></th></tr></thead>
        <tbody>{lines.map((l, i) => (
          <tr key={i}>
            {items.length > 0 && <td className="py-1 pr-2"><select className={input} aria-label={`Line ${i + 1} item`} value="" onChange={(e) => pick(i, e.target.value)}><option value="">Choose…</option>{items.map((it) => <option key={it.id} value={it.id}>{it.code} · {it.name}</option>)}</select></td>}
            <td className="py-1 pr-2"><input className={`${input} w-full`} aria-label={`Line ${i + 1} description`} value={l.description} onChange={(e) => set(i, "description", e.target.value)} /></td>
            <td className="pr-2"><input className={`${input} w-20 text-right tabular-nums`} aria-label={`Line ${i + 1} quantity`} inputMode="decimal" value={l.qty} onChange={(e) => set(i, "qty", e.target.value)} /></td>
            <td className="pr-2"><input className={`${input} w-32 text-right tabular-nums`} aria-label={`Line ${i + 1} unit price ${zar ? "rand" : "USDC"}`} inputMode="decimal" placeholder="0.00" value={l.unit} onChange={(e) => set(i, "unit", e.target.value)} /></td>
            <td className="pr-2"><select className={input} aria-label={`Line ${i + 1} account`} value={l.account} onChange={(e) => set(i, "account", e.target.value)}>{accounts.map((a) => <option key={a.code} value={a.code}>{a.code} {a.name}</option>)}</select></td>
            {cats.map((c) => <td key={c.id} className="pr-2"><select className={input} aria-label={`Line ${i + 1} ${c.name}`} value={l.tracking?.[c.id] ?? ""} onChange={(e) => setTrack(i, c.id, e.target.value)}><option value="">None</option>{c.options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></td>)}
            <td className="pr-2"><select className={input} aria-label={`Line ${i + 1} VAT`} value={l.vatBp} onChange={(e) => set(i, "vatBp", e.target.value)}><option value="1500">15% VAT</option><option value="0">Zero-rated</option></select></td>
            <td className="text-right tabular-nums">{(() => { try { return fmtExact(lineNet(asLine({ ...l, unit: l.unit || "0" }))); } catch { return "—"; } })()}</td>
            <td><button type="button" aria-label={`Remove line ${i + 1}`} className="px-2 text-slate-500 hover:text-rose-600" onClick={() => setLines(lines.filter((_, j) => j !== i))}>×</button></td>
          </tr>))}</tbody>
      </table></div>
      <div className="mt-2 flex items-start justify-between">
        <div className="flex flex-wrap items-center gap-4"><Btn small onClick={() => setLines([...lines, blank(defAcct)])}>Add a line</Btn>{side === "customer" && <label className="text-sm text-slate-600"><input type="checkbox" checked={repeating} onChange={(e) => setRepeating(e.target.checked)} className="mr-1" />Repeat monthly</label>}</div>
        <dl className="w-64 space-y-1 text-sm">
          <div className="flex justify-between"><dt className="text-slate-500">Subtotal</dt><dd className="tabular-nums">{fmtExact(t.subtotal)}</dd></div>
          <div className="flex justify-between"><dt className="text-slate-500">VAT 15%</dt><dd className="tabular-nums">{fmtExact(t.vat)}</dd></div>
          <div className="flex justify-between border-t border-slate-200 pt-1 font-semibold"><dt>Total USDC</dt><dd className="tabular-nums">{fmtExact(t.total)}</dd></div>
          {zar && <div className="flex justify-between font-semibold"><dt>Total rand</dt><dd className="tabular-nums">{fmtZar(usdcToZarCents(t.total, rate))}</dd></div>}
          {zar && <p className="text-xs text-amber-800">Rand at the demo rate R{rate}/USD, frozen on this invoice when it is saved. SIMULATION: no real rand moves.</p>}
        </dl>
      </div>
      {qtyBad && <p className="mt-2 text-sm text-rose-600">Each quantity must be a number more than 0, with at most 4 decimal places (e.g. 1.5).</p>}
      {bad && !qtyBad && <p className="mt-2 text-sm text-rose-600">Amounts must be numbers with at most 6 decimal places.</p>}
      <div className="mt-4 flex justify-end gap-2">
        <Btn onClick={onCancel}>Cancel</Btn>
        <Btn kind="primary" disabled={!contactId || bad || qtyBad || t.total <= 0n || (isCn && !appliesTo)} onClick={() => onSave({ kind, contactId, dueDate, reference, repeating: !isCn && repeating, appliesTo: isCn ? appliesTo : undefined, ...(zar ? { currency: "ZAR" } : {}), ...(settleIn && kind === "invoice" ? { settleIn } : {}), lines: lines.filter((l) => l.unit) }).then((r) => { if (r !== undefined) onCancel(); })}>Save as draft</Btn>
      </div>
    </Card>
  );
}
