/** Approval steps and the history panel for one invoice or bill: submit, approve, return to draft, notes. */
import { useState } from "react";
import { Btn } from "@/app/ui";
import { api, useBooks, useConfirm } from "@/app/client";
import { confirmText } from "@/app/format";
import { docHistory } from "@/lib/poc/approvals";
import type { PurchaseDoc, SalesDoc } from "@/lib/poc/books";
import { fmtExact } from "@/lib/poc/money";

const KEY = "arcrail.who";
/** The name recorded on approvals and notes. There is no sign-in yet, so it is the name typed here (kept in this browser). */
const savedWho = () => { try { return localStorage.getItem(KEY) || "Merchant"; } catch { return "Merchant"; } };

export function DocApproval({ side, doc }: { side: "sales" | "purchase"; doc: SalesDoc | PurchaseDoc }) {
  const { books, run } = useBooks();
  const confirm = useConfirm();
  const [note, setNote] = useState("");
  const [by, setBy] = useState(savedWho);
  const remember = (v: string) => { setBy(v); try { localStorage.setItem(KEY, v); } catch { /* private window: keep it for this page only */ } };
  const act = (type: string, label: string, extra: Record<string, unknown> = {}) => run(`${label} ${doc.number}`, () => api(`${side}.${type}`, { id: doc.id, by, ...extra }));
  const history = books ? docHistory(books, doc.id) : [];
  const input = "rounded border border-slate-300 px-2 py-1 text-xs";
  return (
    <>
      {doc.status === "draft" && <Btn small onClick={() => act("submit", "Submit")}>Submit for approval</Btn>}
      {(doc.status === "draft" || doc.status === "awaiting_approval") && <Btn small kind="primary" onClick={async () => { if (await confirm(confirmText({ action: "approve", doc }), "Approve")) await act("approve", "Approve"); }}>Approve</Btn>}
      {doc.status === "awaiting_approval" && <Btn small kind="ghost" onClick={async () => { const why = window.prompt(`Why is ${doc.number} going back to draft?`) ?? ""; if (why.trim()) await act("returnToDraft", "Return to draft", { note: why }); }}>Return to draft</Btn>}
      {/* Opens in place (not a popover): the table scrolls sideways, which would clip anything floating. */}
      <details className="open:basis-full">
        <summary className="cursor-pointer list-none px-1 text-right text-xs text-sky-700 hover:underline">History ({history.length})</summary>
        <div className="ml-auto mt-1 w-80 max-w-full rounded border border-slate-200 bg-white p-3 text-left text-xs">
          <ol className="max-h-60 space-y-1 overflow-y-auto">
            {history.length === 0 && <li className="text-slate-500">Nothing recorded yet.</li>}
            {history.map((h, i) => (
              <li key={i}><span className="text-slate-500">{h.at.replace("T", " ").slice(0, 16)}</span> · <span className="font-medium">{h.action}</span>{h.by && ` by ${h.by}`}{h.amount !== undefined && ` · ${fmtExact(h.amount)} USDC`}{h.note && <span className="block text-slate-600">“{h.note}”</span>}</li>
            ))}
          </ol>
          <label className="mt-2 block text-slate-500">Your name <input className={`${input} w-full`} value={by} onChange={(e) => remember(e.target.value)} /></label>
          <div className="mt-2 flex gap-1">
            <input className={`${input} min-w-0 flex-1`} aria-label={`Note on ${doc.number}`} placeholder="Add a note" value={note} onChange={(e) => setNote(e.target.value)} />
            <Btn small disabled={!note.trim()} onClick={() => run(`Note on ${doc.number}`, () => api("doc.note", { id: doc.id, by, text: note })).then(() => setNote(""))}>Add</Btn>
          </div>
        </div>
      </details>
    </>
  );
}
