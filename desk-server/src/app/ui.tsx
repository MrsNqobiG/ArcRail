/** Shared pieces for the Xero-style merchant app. Light, calm, table-first, like Xero. */
import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { Books } from "@/lib/poc/books";
import { fmt, fmtExact, toZarCents, fmtZar } from "@/lib/poc/money";
import { BooksCtx, get, useBooks } from "./client";
import { errorsAfter, shownError, type ErrorEvent, type Errors } from "./format";

/** Visible keyboard focus for everything inside the merchant app (and the pay pages). */
export const FOCUS = "[&_:focus-visible]:outline-2 [&_:focus-visible]:outline-offset-2 [&_:focus-visible]:outline-sky-600";

export function BooksProvider({ children }: { children: ReactNode }) {
  const [books, setBooks] = useState<Books | null>(null);
  const [errs, setErrs] = useState<Errors>({ load: null, action: null });
  const on = useCallback((e: ErrorEvent) => setErrs((s) => errorsAfter(s, e)), []);
  const error = shownError(errs);
  const [busy, setBusy] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const reload = useCallback(async () => {
    try { setBooks(await get<Books>("books")); on({ type: "loaded" }); } catch (e) { on({ type: "load-failed", text: (e as Error).message }); }
  }, [on]);
  /** "Try again": clears a refused action's message and reloads. */
  const retry = useCallback(async () => { on({ type: "dismissed" }); await reload(); }, [on, reload]);
  useEffect(() => { reload(); const t = setInterval(reload, 5000); return () => clearInterval(t); }, [reload]);
  const run = useCallback(async (label: string, fn: () => Promise<unknown>) => {
    setBusy(label); on({ type: "action-started" });
    try { const out = await fn(); await reload(); setToast(`${label}: done`); setTimeout(() => setToast(null), 3500); return out; }
    catch (e) { on({ type: "action-failed", text: `${label} failed. ${(e as Error).message}` }); }
    finally { setBusy(null); }
  }, [reload, on]);
  return <BooksCtx.Provider value={{ books, reload, retry, error, busy, run, toast }}>{children}</BooksCtx.Provider>;
}

/** Until the books arrive: a loading panel, or the error with a retry. Never a blank page. */
export function BooksGate({ children }: { children: ReactNode }) {
  const { books, error, reload } = useBooks();
  if (books) return <>{children}</>;
  if (error) return <ErrorPanel text={`The books could not be loaded. ${error}`} retry={reload} />;
  return <Loading text="Loading your books…" />;
}

export const Loading = ({ text = "Loading…" }: { text?: string }) => (
  <div role="status" aria-live="polite" className="flex items-center gap-3 rounded-lg border border-slate-200 bg-white p-6 text-sm text-slate-500">
    <span aria-hidden="true" className="h-4 w-4 animate-spin rounded-full border-2 border-slate-300 border-t-sky-600" />{text}
  </div>
);

export const ErrorPanel = ({ text, retry }: { text: string; retry?: () => unknown }) => (
  <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
    <span className="min-w-0 break-words">{text}</span>
    {retry && <button type="button" onClick={() => retry()} className="rounded-md border border-rose-300 bg-white px-3 py-1.5 font-medium text-rose-700 hover:bg-rose-100">Try again</button>}
  </div>
);

/** An empty list says what to do next. */
export const Empty = ({ text, action }: { text: string; action?: ReactNode }) => (
  <div className="flex flex-col items-center gap-2 py-6 text-center text-sm text-slate-500"><span>{text}</span>{action}</div>
);

/**
 * An amount in USDC. Exact by default: a single transaction is never rounded (its last digits are the payment reference).
 * `tidy` gives two places, for totals and summaries only.
 */
export function Money({ v, zar = true, tidy = false, className = "" }: { v: string | bigint; zar?: boolean; tidy?: boolean; className?: string }) {
  const { books } = useBooks();
  return (
    <span className={`tabular-nums whitespace-nowrap ${className}`} title={`${fmtExact(v)} USDC exact`}>
      {tidy ? fmt(v) : fmtExact(v)} <span className="text-xs text-slate-400">USDC</span>
      {zar && books && <span className="block text-[11px] text-slate-400">{fmtZar(toZarCents(BigInt(v), books.org.rate))}</span>}
    </span>
  );
}

const PILL: Record<string, string> = {
  draft: "bg-slate-100 text-slate-600", awaiting_approval: "bg-amber-50 text-amber-700", awaiting_payment: "bg-sky-50 text-sky-700",
  partly_paid: "bg-indigo-50 text-indigo-700", paid: "bg-emerald-50 text-emerald-700", overdue: "bg-rose-50 text-rose-700",
  void: "bg-slate-100 text-slate-500 line-through", matched: "bg-emerald-50 text-emerald-700", policy: "bg-indigo-50 text-indigo-700",
  exception: "bg-amber-50 text-amber-700", held: "bg-orange-50 text-orange-700", blocked: "bg-rose-50 text-rose-700", outbound: "bg-slate-100 text-slate-600",
  open: "bg-sky-50 text-sky-700", expired: "bg-slate-100 text-slate-500", overpaid: "bg-violet-50 text-violet-700", invoiced: "bg-emerald-50 text-emerald-700", billed: "bg-emerald-50 text-emerald-700",
  allow: "bg-emerald-50 text-emerald-700", review: "bg-orange-50 text-orange-700", block: "bg-rose-50 text-rose-700",
  queued: "bg-amber-50 text-amber-700", sending: "bg-sky-50 text-sky-700", settled: "bg-emerald-50 text-emerald-700",
  due: "bg-amber-50 text-amber-700", refunded: "bg-emerald-50 text-emerald-700",
};
/** Status as text (colour only reinforces it). */
export const Pill = ({ s }: { s: string }) => <span className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${PILL[s] ?? "bg-slate-100 text-slate-600"}`}>{s.replace(/_/g, " ")}</span>;

export const Card = ({ title, action, children, className = "" }: { title?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) => (
  <section className={`min-w-0 rounded-lg border border-slate-200 bg-white shadow-sm ${className}`}>
    {(title || action) && <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3"><h2 className="text-sm font-semibold text-slate-800">{title}</h2>{action}</header>}
    <div className="p-4">{children}</div>
  </section>
);

export function Btn({ children, onClick, kind = "secondary", disabled, small, label }: { children: ReactNode; onClick?: () => void; kind?: "primary" | "secondary" | "danger" | "ghost"; disabled?: boolean; small?: boolean; label?: string }) {
  const { busy } = useBooks();
  const k = { primary: "bg-sky-600 text-white hover:bg-sky-700", secondary: "bg-white border border-slate-300 text-slate-700 hover:bg-slate-50", danger: "bg-white border border-rose-300 text-rose-700 hover:bg-rose-50", ghost: "text-sky-700 hover:underline" }[kind];
  return <button type="button" aria-label={label} onClick={onClick} disabled={disabled || !!busy} className={`${k} ${small ? "px-2 py-1 text-xs" : "px-3 py-1.5 text-sm"} whitespace-nowrap rounded-md font-medium disabled:opacity-50`}>{children}</button>;
}

/**
 * A table that scrolls sideways inside its card on a phone. `num` lists the columns holding numbers: right-aligned,
 * tabular figures. `empty` says what to do next.
 */
export function Table({ head, rows, empty = "Nothing here yet.", num = [], caption }: { head: ReactNode[]; rows: ReactNode[][]; empty?: ReactNode; num?: number[]; caption?: string }) {
  const align = (j: number) => (num.includes(j) ? "text-right tabular-nums" : "text-left");
  return (
    <div className="relative -mx-4 overflow-x-auto px-4">
      <table className="w-full min-w-max text-sm">
        {caption && <caption className="sr-only">{caption}</caption>}
        <thead><tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">{head.map((h, i) => <th key={i} scope="col" className={`px-3 py-2 font-medium ${align(i)}`}>{h}</th>)}</tr></thead>
        <tbody>
          {rows.length === 0 && <tr><td colSpan={head.length} className="px-3">{typeof empty === "string" ? <Empty text={empty} /> : empty}</td></tr>}
          {rows.map((r, i) => <tr key={i} className="border-b border-slate-100 hover:bg-slate-50">{r.length === 1 ? <td colSpan={head.length} className="px-3 py-2">{r[0]}</td> : r.map((c, j) => <td key={j} className={`px-3 py-2 align-top ${align(j)}`}>{c}</td>)}</tr>)}
        </tbody>
      </table>
    </div>
  );
}

export function Tabs<T extends string>({ value, onChange, tabs }: { value: T; onChange: (v: T) => void; tabs: { id: T; label: string; count?: number }[] }) {
  return (
    <div role="tablist" className="relative -mx-4 mb-4 flex gap-1 overflow-x-auto border-b border-slate-200 px-4">
      {tabs.map((t) => (
        <button key={t.id} type="button" role="tab" aria-selected={value === t.id} onClick={() => onChange(t.id)} className={`-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm ${value === t.id ? "border-sky-600 font-semibold text-sky-700" : "border-transparent text-slate-500 hover:text-slate-800"}`}>
          {t.label}{t.count !== undefined && <span className="ml-1.5 rounded-full bg-slate-100 px-1.5 text-xs text-slate-500">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function PageTitle({ title, sub, actions }: { title: string; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0"><h1 className="text-xl font-semibold text-slate-900 sm:text-2xl">{title}</h1>{sub && <p className="mt-1 break-words text-sm text-slate-500">{sub}</p>}</div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

/** A labelled form field: the label is visible, or (`hidden`) read by screen readers only. */
export function Field({ label, hidden, children, className = "" }: { label: string; hidden?: boolean; children: ReactNode; className?: string }) {
  return <label className={`flex min-w-0 flex-col gap-1 text-xs text-slate-600 ${className}`}><span className={hidden ? "sr-only" : ""}>{label}</span>{children}</label>;
}
