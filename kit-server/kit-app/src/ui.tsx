/** Small shared pieces for the screens. Brand tokens only; no raw colours. */
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";

const TABS = [
  { to: "/", label: "Home" },
  { to: "/get-paid", label: "Get paid" },
  { to: "/pay-out", label: "Pay out" },
  { to: "/swap", label: "Swap" },
  { to: "/fx", label: "FX" },
  { to: "/shared", label: "Shared balance" },
  { to: "/bridge", label: "Bridge" },
  { to: "/top-up", label: "Top up" },
  { to: "/earn", label: "Earn" },
  { to: "/borrow", label: "Borrow" },
  { to: "/books", label: "Books" },
  { to: "/reports", label: "Reports" },
  { to: "/more", label: "More" },
  { to: "/arc", label: "More on Arc" },
  { to: "/network", label: "Network" },
] as const;

export function Shell({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-screen bg-void text-ink">
      <header className="border-b border-border">
        <div className="mx-auto flex max-w-3xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-4">
          <span className="font-display text-xl font-semibold">ArcRail</span>
          <nav className="order-last flex w-full flex-wrap gap-1 sm:order-none sm:w-auto" aria-label="Main">
            {TABS.map((t) => (
              <Link
                key={t.to}
                to={t.to}
                activeOptions={{ exact: true }}
                className="rounded-full px-4 py-2 text-sm text-mist hover:text-ink focus-visible:outline-2 focus-visible:outline-rail"
                activeProps={{ className: "bg-dusk text-ink" }}
              >
                {t.label}
              </Link>
            ))}
          </nav>
          <span className="ml-auto rounded-full bg-volt-deep px-3 py-1 text-xs text-lilac">Testnet · no real money</span>
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-4 py-8">{children}</main>
    </div>
  );
}

export function Card({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section className="rounded-plate border border-border bg-night p-5">
      {title && <h2 className="mb-3 text-sm font-medium text-mist">{title}</h2>}
      {children}
    </section>
  );
}

export function Button(props: React.ButtonHTMLAttributes<HTMLButtonElement> & { quiet?: boolean }) {
  const { quiet, className = "", ...rest } = props;
  return (
    <button
      {...rest}
      className={`min-h-11 rounded-full px-5 py-2.5 text-sm font-semibold transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rail disabled:cursor-not-allowed disabled:opacity-50 ${
        quiet ? "border border-border text-ink hover:bg-dusk" : "bg-cobalt text-white hover:bg-iris"
      } ${className}`}
    />
  );
}

export function Field(props: React.InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: string }) {
  const { label, hint, id, ...rest } = props;
  return (
    <label htmlFor={id} className="block">
      <span className="mb-1.5 block text-sm text-mist">{label}</span>
      <input
        id={id}
        {...rest}
        className="w-full rounded-xl border border-input bg-void px-4 py-3 text-base text-ink placeholder:text-haze focus-visible:outline-2 focus-visible:outline-rail"
      />
      {hint && <span className="mt-1.5 block text-xs text-haze">{hint}</span>}
    </label>
  );
}

export function Notice({ tone, children }: { tone: "bad" | "warn" | "good"; children: ReactNode }) {
  const style =
    tone === "bad" ? "bg-alert-bg text-alert" : tone === "warn" ? "bg-dusk text-ember" : "bg-rail-deep text-sky";
  return (
    <p role={tone === "bad" ? "alert" : "status"} className={`rounded-xl px-4 py-3 text-sm ${style}`}>
      {children}
    </p>
  );
}

export function Select(props: React.SelectHTMLAttributes<HTMLSelectElement> & { label: string }) {
  const { label, id, children, ...rest } = props;
  return (
    <label htmlFor={id} className="block">
      <span className="mb-1.5 block text-sm text-mist">{label}</span>
      <select
        id={id}
        {...rest}
        className="w-full rounded-xl border border-input bg-void px-4 py-3 text-base text-ink focus-visible:outline-2 focus-visible:outline-rail"
      >
        {children}
      </select>
    </label>
  );
}

/** Two or three big choices in a row, one picked. */
export function Choice<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: readonly (readonly [T, string])[]; onChange: (v: T) => void }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex gap-1 rounded-full border border-border bg-void p-1">
      {options.map(([v, text]) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={v === value}
          onClick={() => onChange(v)}
          className={`min-h-11 flex-1 rounded-full px-4 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-rail ${v === value ? "bg-dusk text-ink" : "text-mist hover:text-ink"}`}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

/** The screening result on a check card. When a second look is asked for, the person must tick the box to go on. */
export function SecondLook({ screen, ticked, onTick }: { screen?: { decision: string; reasons: string[] } | null; ticked: boolean; onTick: (v: boolean) => void }) {
  if (!screen || screen.decision !== "review") return null;
  return (
    <div className="mt-4 rounded-xl bg-dusk px-4 py-3 text-sm text-ember">
      <p className="font-semibold">Take a second look</p>
      <ul className="mt-1 list-disc pl-5">
        {screen.reasons.map((r) => (
          <li key={r}>{r}</li>
        ))}
      </ul>
      <label className="mt-3 flex items-center gap-3 text-ink">
        <input type="checkbox" className="h-5 w-5" checked={ticked} onChange={(e) => onTick(e.target.checked)} />
        I have checked who this is going to and the amount.
      </label>
    </div>
  );
}

/** Label and value rows for a check-before-you-confirm card. */
export function Rows({ rows }: { rows: readonly (readonly [string, ReactNode])[] }) {
  return (
    <dl className="space-y-3 text-sm">
      {rows.map(([k, v]) => (
        <div key={k} className="flex justify-between gap-4">
          <dt className="text-haze">{k}</dt>
          <dd className="text-right">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

const DOT: Record<string, string> = { waiting: "bg-dusk", doing: "bg-ember animate-pulse", done: "bg-sky", failed: "bg-alert" };
/** Live steps of a money action, top to bottom. */
export function Steps({ steps }: { steps: readonly { key: string; label: string; state: string }[] }) {
  if (steps.length === 0) return null;
  return (
    <ol className="space-y-2" aria-live="polite">
      {steps.map((s) => (
        <li key={s.key} className={`flex items-center gap-3 text-sm ${s.state === "waiting" ? "text-haze" : "text-ink"}`}>
          <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${DOT[s.state] ?? DOT.waiting}`} aria-hidden />
          <span>{s.label}</span>
          <span className="sr-only">{s.state}</span>
        </li>
      ))}
    </ol>
  );
}

const PILL: Record<string, string> = {
  done: "bg-rail-deep text-sky",
  running: "bg-dusk text-mist",
  paid: "bg-rail-deep text-sky",
  sent: "bg-rail-deep text-sky",
  open: "bg-dusk text-mist",
  sending: "bg-dusk text-mist",
  checking: "bg-dusk text-ember",
  "wrong-amount": "bg-dusk text-ember",
  failed: "bg-alert-bg text-alert",
};
const WORDS: Record<string, string> = {
  done: "Done",
  running: "Working",
  open: "Waiting",
  paid: "Paid",
  "wrong-amount": "Wrong amount",
  sending: "Sending",
  sent: "Sent",
  failed: "Failed",
  checking: "Checking",
};
export function Pill({ status, label }: { status: string; label?: string }) {
  return <span className={`rounded-full px-2.5 py-1 text-xs ${PILL[status] ?? PILL.open}`}>{label ?? WORDS[status] ?? status}</span>;
}
