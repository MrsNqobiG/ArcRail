import type { ReactNode } from "react";
import { FOCUS } from "@/app/ui";

/** A plain, print-friendly legal page: a draft banner for counsel, then titled sections. */
export function LegalPage({ title, status, sections, footer }: { title: string; status: string; sections: readonly { title: string; body: string }[]; footer?: ReactNode }) {
  return (
    <div className={`min-h-screen overflow-x-hidden bg-slate-100 px-4 py-10 font-sans text-slate-800 print:bg-white print:p-0 ${FOCUS}`}>
      <main className="mx-auto max-w-3xl rounded-xl border border-slate-200 bg-white p-4 shadow sm:p-8 print:border-0 print:shadow-none">
        <p className="text-xs uppercase tracking-wide text-slate-400">ArcRail · Arc testnet</p>
        <h1 className="mt-1 text-2xl font-semibold text-slate-900">{title}</h1>
        <p role="note" className="mt-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">{status}</p>
        {sections.map((s) => (
          <section key={s.title} className="mt-6">
            <h2 className="text-base font-semibold text-slate-900">{s.title}</h2>
            <p className="mt-1 text-sm leading-relaxed text-slate-700">{s.body}</p>
          </section>
        ))}
        <nav aria-label="Legal" className="mt-8 flex flex-wrap gap-4 border-t border-slate-200 pt-4 text-sm print:hidden">
          <a href="/legal/privacy" className="text-sky-700 hover:underline">Privacy notice</a>
          <a href="/legal/terms" className="text-sky-700 hover:underline">Terms (draft)</a>
          <a href="/app" className="text-sky-700 hover:underline">Merchant app</a>
        </nav>
        {footer}
      </main>
    </div>
  );
}
