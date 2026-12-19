/** Accounting → Tracking: up to two categories (e.g. Region, Product line) and their options. */
import { useState } from "react";
import { Btn, Empty } from "@/app/ui";
import { api, useBooks } from "@/app/client";
import { MAX_CATEGORIES } from "@/lib/poc/tracking";

export function TrackingSetup() {
  const { books, run } = useBooks();
  const [name, setName] = useState("");
  const [opt, setOpt] = useState<Record<string, string>>({});
  if (!books) return null;
  const cats = books.tracking ?? [];
  const input = "rounded border border-slate-300 px-2 py-1.5 text-sm";
  return (
    <div className="space-y-4">
      <p className="text-sm text-slate-600">Tag invoice, bill and journal lines by up to two categories, then filter or split the profit and loss and the general ledger by them in Reports.</p>
      {!cats.length && <Empty text="No tracking categories yet." />}
      {cats.map((c) => (
        <div key={c.id} className="rounded border border-slate-200 p-3">
          <h3 className="font-medium">{c.name}</h3>
          <ul className="mt-2 flex flex-wrap gap-2 text-sm">
            {c.options.map((o) => (
              <li key={o.id} className="flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5">{o.name}
                <button type="button" aria-label={`Delete ${o.name}`} className="px-1 text-slate-500 hover:text-rose-600" onClick={() => run(`Delete ${o.name}`, () => api("tracking.option.delete", { categoryId: c.id, id: o.id }))}>×</button>
              </li>
            ))}
          </ul>
          <div className="mt-2 flex gap-2">
            <input className={input} aria-label={`New option for ${c.name}`} placeholder="New option" value={opt[c.id] ?? ""} onChange={(e) => setOpt({ ...opt, [c.id]: e.target.value })} />
            <Btn small disabled={!opt[c.id]?.trim()} onClick={() => run(`Add ${opt[c.id]}`, () => api("tracking.option.create", { categoryId: c.id, name: opt[c.id] })).then(() => setOpt({ ...opt, [c.id]: "" }))}>Add option</Btn>
          </div>
        </div>
      ))}
      {cats.length < MAX_CATEGORIES && (
        <div className="flex gap-2">
          <input className={input} aria-label="New tracking category" placeholder="e.g. Region" value={name} onChange={(e) => setName(e.target.value)} />
          <Btn kind="primary" disabled={!name.trim()} onClick={() => run(`Add ${name}`, () => api("tracking.category.create", { name })).then(() => setName(""))}>Add category</Btn>
        </div>
      )}
    </div>
  );
}
