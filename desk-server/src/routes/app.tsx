import { createFileRoute, Link, Outlet } from "@tanstack/react-router";
import { BooksGate, BooksProvider, FOCUS } from "@/app/ui";
import { useBooks } from "@/app/client";
import { ConfirmProvider } from "@/app/Confirm";
import { TestnetNotice } from "@/app/Disclosure";

export const Route = createFileRoute("/app")({ component: Shell });

const NAV = [
  { to: "/app", label: "Dashboard", exact: true },
  { to: "/app/sales", label: "Sales" },
  { to: "/app/purchases", label: "Purchases" },
  { to: "/app/items", label: "Items" },
  { to: "/app/reconcile", label: "Reconcile" },
  { to: "/app/accounting", label: "Accounting" },
  { to: "/app/reports", label: "Reports" },
  { to: "/app/compliance", label: "Compliance" },
] as const;

/** Not built yet: shown greyed out, not as links. */
const SOON = ["Contacts", "Settings"] as const;

function Shell() {
  return (
    <BooksProvider><ConfirmProvider>
      <div className={`relative min-h-screen overflow-x-hidden bg-slate-100 font-sans text-slate-800 ${FOCUS}`}>
        <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-10 focus:rounded focus:bg-white focus:px-3 focus:py-2 focus:text-sky-700">Skip to content</a>
        <header className="bg-[#0b2a5b] text-white">
          <div className="mx-auto flex max-w-7xl items-center gap-x-6 gap-y-2 px-4 py-3 sm:px-6 max-md:flex-wrap">
            <Link to="/app" className="font-display text-lg font-semibold tracking-tight">ArcRail</Link>
            <nav aria-label="Merchant app" className="-mx-1 flex min-w-0 gap-1 overflow-x-auto text-sm [scrollbar-width:none] max-md:order-3 max-md:w-full">
              {NAV.map((n) => (
                <Link key={n.to} to={n.to} activeOptions={{ exact: "exact" in n }} className="whitespace-nowrap rounded px-3 py-1.5 text-white/80 hover:bg-white/10 hover:text-white" activeProps={{ className: "bg-white/15 text-white" }}>{n.label}</Link>
              ))}
              {SOON.map((label) => (
                <span key={label} aria-disabled="true" title="Coming soon" className="cursor-not-allowed whitespace-nowrap rounded px-3 py-1.5 text-white/60">{label} <span className="text-[10px] uppercase">soon</span></span>
              ))}
            </nav>
            <OrgBadge />
          </div>
        </header>
        <div className="mx-auto max-w-7xl px-4 pt-3 sm:px-6"><TestnetNotice compact /></div>
        <p role="note" className="bg-amber-50 px-4 py-1.5 text-center text-xs text-amber-900">Rand payments (instant EFT, card, bank transfer) and rand payouts are a <b>SIMULATION</b>: no real rand moves. USDC is Arc testnet, valueless.</p>
        <Status />
        <main id="main" className="mx-auto max-w-7xl px-4 py-6 sm:px-6"><BooksGate><Outlet /></BooksGate></main>
      </div>
    </ConfirmProvider></BooksProvider>
  );
}

function OrgBadge() {
  const { books } = useBooks();
  return <div className="ml-auto min-w-0 text-right text-xs text-white/70"><div className="font-medium text-white">{books?.org.name ?? "…"}</div><div>Arc testnet · USDC · ZAR reporting · rand simulated</div></div>;
}

function Status() {
  const { books, error, busy, toast, retry } = useBooks();
  if (!error && !busy && !toast) return null;
  if (error && !books) return null; // the page itself shows the error with a retry
  return (
    <div role={error ? "alert" : "status"} aria-live="polite" className={`flex flex-wrap items-center justify-center gap-3 px-4 py-2 text-center text-sm ${error ? "bg-rose-50 text-rose-700" : busy ? "bg-sky-50 text-sky-700" : "bg-emerald-50 text-emerald-700"}`}>
      <span className="min-w-0 break-words">{error ?? (busy ? `${busy}… (on-chain steps can take a few seconds)` : toast)}</span>
      {error && <button type="button" onClick={() => retry()} className="rounded border border-rose-300 bg-white px-2 py-0.5 text-xs font-medium">Try again</button>}
    </div>
  );
}
