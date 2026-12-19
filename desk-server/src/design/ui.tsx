/**
 * ArcRail design system components. Props in, markup out: no data fetching and no `useBooks()`, so every page
 * (merchant app, pay page, desk) can use them. Tokens come from `tokens.css` and only apply inside `.ds`.
 */
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy as CopyIcon,
  FlaskConical,
  Inbox,
  Info,
  Menu,
  MonitorPlay,
  RotateCw,
  X,
  type LucideIcon,
} from "lucide-react";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
} from "react";
import { fmt, fmtExact, fmtZar, toZarCents } from "@/lib/poc/money";
import type { Stage, StageKey } from "@/lib/poc/pipeline";
import { ago, buttonClass, short, statusOf, TONE, type ButtonKind, type ButtonSize, type Tone } from "./tone";

const cx = (...xs: (string | false | null | undefined)[]) => xs.filter(Boolean).join(" ");

/* ── shell ─────────────────────────────────────────── */

export interface NavItem {
  label: string;
  href?: string;
  current?: boolean;
  /** Not built yet: shown, never a link. */
  soon?: boolean;
}

/** The two rails of the RAAYL mark, in the brand gradient. Decorative. */
export function Mark({ className = "h-6 w-6" }: { className?: string }) {
  const id = useId();
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <defs>
        <linearGradient id={id} x1="0" x2="1">
          <stop offset="0" style={{ stopColor: "var(--color-rail)" }} />
          <stop offset=".55" style={{ stopColor: "var(--color-cobalt)" }} />
          <stop offset="1" style={{ stopColor: "var(--color-volt)" }} />
        </linearGradient>
      </defs>
      <path d="M2 21 8.5 3h3L5 21zM11 21l6.5-18h3L14 21z" fill={`url(#${id})`} />
    </svg>
  );
}

/**
 * The app's top bar: brand, sections, the business, and the network it runs on. Sticky and frosted on a page;
 * `sticky={false}` when it is drawn inside a preview frame. Below `md` the sections fold into a Menu button.
 */
export function AppBar({ nav, org, badges, sticky = true, label = "Merchant app" }: { nav: NavItem[]; org: ReactNode; badges?: ReactNode; sticky?: boolean; label?: string }) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const items = (vertical: boolean) =>
    nav.map((n) =>
      n.soon ? (
        <li key={n.label}>
          <span aria-disabled="true" className={cx("flex items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 py-2 text-sm text-fg-subtle", vertical && "py-3")}>
            {n.label} <span className="rounded-full bg-neutral-soft px-1.5 text-eyebrow font-semibold uppercase">soon</span>
          </span>
        </li>
      ) : !n.href ? (
        <li key={n.label}>
          <span className={cx("flex items-center whitespace-nowrap rounded-full px-3.5 py-2 text-sm text-fg-muted", vertical && "py-3")}>{n.label}</span>
        </li>
      ) : (
        <li key={n.label}>
          <a
            href={n.href}
            aria-current={n.current ? "page" : undefined}
            className={cx(
              "flex items-center whitespace-nowrap rounded-full px-3.5 py-2 text-sm transition-colors duration-150 motion-reduce:transition-none",
              vertical && "py-3",
              n.current ? "bg-action text-action-fg font-semibold" : "text-fg-muted hover:bg-neutral-soft hover:text-fg",
            )}
          >
            {n.label}
          </a>
        </li>
      ),
    );
  return (
    <header className={cx("ds-glass z-30 border-b border-line", sticky && "sticky top-0")}>
      <div className="h-0.5 bg-brand" aria-hidden="true" />
      <div className="mx-auto flex max-w-7xl items-center gap-2 px-3 py-2.5 sm:gap-3 sm:px-6">
        <a href={nav.find((n) => !n.soon)?.href ?? "#"} className="flex shrink-0 items-center gap-2 rounded-full pr-1 font-display text-lg font-semibold tracking-tight">
          <Mark /> <span className="max-[359px]:sr-only">ArcRail</span>
        </a>
        <nav aria-label={label} className="hidden min-w-0 md:block">
          <ul className="flex gap-1 overflow-x-auto [scrollbar-width:none]">{items(false)}</ul>
        </nav>
        <div className="ml-auto flex min-w-0 items-center gap-1.5 sm:gap-2">
          <div className="hidden min-w-0 text-right text-xs leading-tight sm:block">{org}</div>
          {badges}
          <button
            type="button"
            className={cx(buttonClass("secondary", "sm"), "md:hidden")}
            aria-expanded={open}
            aria-controls={menuId}
            onClick={() => setOpen(!open)}
          >
            {open ? <X className="h-4 w-4" aria-hidden="true" /> : <Menu className="h-4 w-4" aria-hidden="true" />} Menu
          </button>
        </div>
      </div>
      <nav id={menuId} aria-label={label} hidden={!open} className="border-t border-line px-4 pb-3 pt-2 md:hidden">
        <div className="pb-2 text-xs sm:hidden">{org}</div>
        <ul className="flex flex-col" onClick={(e) => { if ((e.target as HTMLElement).closest("a")) setOpen(false); }}>{items(true)}</ul>
      </nav>
    </header>
  );
}

/** Page title block: an eyebrow (where you are), the title, one line of context, and the page's actions. */
export function PageHeader({ eyebrow, title, sub, actions }: { eyebrow?: ReactNode; title: ReactNode; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
      <div className="min-w-0">
        {eyebrow && <p className="mb-1.5 text-eyebrow font-semibold uppercase text-link">{eyebrow}</p>}
        <h1 className="font-display text-title font-semibold">{title}</h1>
        {sub && <p className="mt-1.5 max-w-prose break-words text-sm text-fg-muted">{sub}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

/** A section of a page. Solid, so tables and numbers stay crisp; `glass` only for hero panels. */
export function Panel({ title, eyebrow, action, children, className, glass, id }: { title?: ReactNode; eyebrow?: ReactNode; action?: ReactNode; children: ReactNode; className?: string; glass?: boolean; id?: string }) {
  const hid = useId();
  return (
    <section id={id} aria-labelledby={title ? hid : undefined} className={cx("min-w-0 rounded-plate", glass ? "ds-glass border border-line" : "ds-card", className)}>
      {(title || action) && (
        <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-5 pb-1 pt-4">
          <div className="min-w-0">
            {eyebrow && <p className="text-eyebrow font-semibold uppercase text-fg-subtle">{eyebrow}</p>}
            {title && <h2 id={hid} className="text-base font-semibold tracking-tight">{title}</h2>}
          </div>
          {action}
        </header>
      )}
      <div className="px-5 pb-5 pt-3">{children}</div>
    </section>
  );
}

/* ── numbers ───────────────────────────────────────── */

/**
 * An amount in USDC. Exact by default: a single transaction is never rounded (its last digits are the payment
 * reference). `tidy` gives two places, for totals only. `tag` marks the four reference digits. `rate` adds rand.
 */
export function Amount({ wei, tidy, tag, rate, size = "md", sign, className }: { wei: string | bigint; tidy?: boolean; tag?: boolean; rate?: string; size?: "sm" | "md" | "lg" | "xl"; sign?: "-" | "+"; className?: string }) {
  const exact = fmtExact(wei);
  const text = tidy ? fmt(wei) : exact;
  const m = tag && !tidy ? /^(.*\.\d{2})(\d{4})$/.exec(exact) : null;
  const sz = { sm: "text-sm", md: "text-base", lg: "text-2xl font-semibold tracking-tight", xl: "font-display text-[2rem] leading-tight font-semibold tracking-tight sm:text-5xl" }[size];
  return (
    <span className={cx("inline-flex flex-col tabular-nums", className)} title={`${exact} USDC exact${rate ? ` · rate R${rate} per USDC` : ""}`}>
      <span className={cx(size === "xl" ? "flex flex-wrap items-baseline whitespace-nowrap" : "whitespace-nowrap", sz)}>
        {sign}
        {m ? (
          <>
            {m[1]}
            <span className="rounded-sm text-link underline decoration-dotted decoration-2 underline-offset-4">{m[2]}</span>
            <span className="sr-only"> (reference digits {m[2]})</span>
          </>
        ) : (
          text
        )}
        <span className={cx("ml-1 font-sans font-medium text-fg-subtle", size === "xl" ? "text-lg" : "text-xs")}>USDC</span>
      </span>
      {rate && <span className="text-xs text-fg-subtle">≈ {fmtZar(toZarCents(sign === "-" ? -BigInt(wei) : BigInt(wei), rate))}</span>}
    </span>
  );
}

/** A headline number with its label, an optional status and a next step. */
export function StatCard({ label, value, hint, status, action, icon: Icon }: { label: ReactNode; value: ReactNode; hint?: ReactNode; status?: ReactNode; action?: ReactNode; icon?: LucideIcon }) {
  return (
    <div className="ds-card flex min-w-0 flex-col gap-3 rounded-plate p-5">
      <div className="flex items-start justify-between gap-3">
        <p className="flex items-center gap-2 text-eyebrow font-semibold uppercase text-fg-subtle">
          {Icon && <Icon className="h-3.5 w-3.5" aria-hidden="true" />}
          {label}
        </p>
        {status}
      </div>
      <div className="min-w-0">{value}</div>
      {(hint || action) && (
        <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3 text-xs text-fg-muted">
          <span className="min-w-0">{hint}</span>
          {action}
        </div>
      )}
    </div>
  );
}

/** Label and value rows. */
export function KeyValues({ rows }: { rows: [ReactNode, ReactNode][] }) {
  return (
    <dl className="divide-y divide-line text-sm">
      {rows.map(([k, v], i) => (
        <div key={i} className="flex items-baseline justify-between gap-4 py-2 first:pt-0 last:pb-0">
          <dt className="text-fg-muted">{k}</dt>
          <dd className="text-right font-medium">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/* ── status ────────────────────────────────────────── */

/** Status as words, with an icon; colour only reinforces it. */
export function StatusPill({ s, label }: { s: string; label?: string }) {
  const st = statusOf(s);
  const Icon = st.icon;
  return (
    <span className={cx("inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-semibold", TONE[st.tone])}>
      <Icon className={cx("h-3.5 w-3.5", s === "sending" && "animate-spin motion-reduce:animate-none")} aria-hidden="true" />
      {label ?? st.label}
    </span>
  );
}

/** Small labelled chip for any tone. */
export function Badge({ tone = "neutral", icon: Icon, children, title }: { tone?: Tone; icon?: LucideIcon; children: ReactNode; title?: string }) {
  return (
    <span title={title} className={cx("inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ring-inset ring-current/25", TONE[tone])}>
      {Icon && <Icon className="h-3.5 w-3.5" aria-hidden="true" />}
      {children}
    </span>
  );
}

/** Always visible while the app runs on Arc testnet: the tokens have no value. */
export const TestnetBadge = ({ compact }: { compact?: boolean }) => (
  <Badge tone="test" icon={FlaskConical} title="Arc testnet (chain 5042002). Test tokens have no value.">
    {compact ? "Testnet" : "Arc testnet · no value"}
  </Badge>
);

/** Marks anything the desk did on the customer's behalf, so a demo is never mistaken for a real customer. */
export const SimBadge = ({ children = "Simulated", title = "Paid from the desk's own test wallet, not by a real customer." }: { children?: ReactNode; title?: string }) => (
  <Badge tone="sim" icon={MonitorPlay} title={title}>
    {children}
  </Badge>
);

/** "Live · updated 4s ago", or why it is not. Announced politely. */
export function LiveDot({ state, text }: { state: "live" | "paused" | "connecting"; text: ReactNode }) {
  return (
    <span role="status" aria-live="polite" className="inline-flex items-center gap-2 text-xs font-medium text-fg-muted">
      <span aria-hidden="true" className={cx("h-2 w-2 rounded-full", state === "live" ? "ds-live bg-ok" : state === "paused" ? "bg-bad" : "bg-fg-subtle")} />
      {text}
    </span>
  );
}

/* ── tables ────────────────────────────────────────── */

export interface Column<T> {
  label: ReactNode;
  /** Numbers: right-aligned, tabular figures. */
  num?: boolean;
  cell: (row: T) => ReactNode;
  /** The row's name on a phone card. */
  primary?: boolean;
}

/**
 * A table that never squeezes amounts. From `sm` it is a table that scrolls sideways inside its panel (and can be
 * scrolled by keyboard); on a phone each row becomes a small card of label and value.
 */
export function DataTable<T>({ caption, cols, rows, rowKey, empty }: { caption: string; cols: Column<T>[]; rows: T[]; rowKey: (r: T) => string; empty?: ReactNode }) {
  if (rows.length === 0) return <>{empty ?? <EmptyState title="Nothing here yet" />}</>;
  const primary = cols.find((c) => c.primary) ?? cols[0]!;
  return (
    <>
      <div role="region" aria-label={caption} tabIndex={0} className="relative -mx-5 hidden overflow-x-auto px-5 sm:block">
        <table className="w-full min-w-max border-separate border-spacing-0 text-sm">
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr>
              {cols.map((c, i) => (
                <th key={i} scope="col" className={cx("border-b border-line px-3 py-2.5 text-eyebrow font-semibold uppercase text-fg-subtle first:pl-0 last:pr-0", c.num ? "text-right" : "text-left")}>
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={rowKey(r)} className="transition-colors duration-150 hover:bg-neutral-soft motion-reduce:transition-none">
                {cols.map((c, i) => (
                  <td key={i} className={cx("border-b border-line px-3 py-3 align-top first:pl-0 last:pr-0", c.num && "text-right tabular-nums")}>
                    {c.cell(r)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul aria-label={caption} className="space-y-2 sm:hidden">
        {rows.map((r) => (
          <li key={rowKey(r)} className="rounded-xl border border-line bg-sunken p-3">
            <div className="mb-2 font-medium">{primary.cell(r)}</div>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-sm">
              {cols.filter((c) => c !== primary).map((c, i) => (
                <div key={i} className="contents">
                  <dt className="text-xs text-fg-subtle">{c.label}</dt>
                  <dd className="min-w-0 break-words text-right">{c.cell(r)}</dd>
                </div>
              ))}
            </dl>
          </li>
        ))}
      </ul>
    </>
  );
}

/* ── the live payment tracker ──────────────────────── */

/**
 * A payment's steps, only as the server reported them: done, the one it is waiting on, and those not reached.
 * Across on wide screens, down on narrow ones. `txHref` turns a step's transaction into a link (left out for samples).
 */
export function Stepper({ stages, current, since, now, txHref, label, vertical }: { stages: Stage[]; current: StageKey | "done"; since?: string; now: number; txHref?: (tx: string) => string; label: string; /** Always down, for narrow containers such as the pay page. */ vertical?: boolean }) {
  const done = stages.filter((s) => s.done).length;
  return (
    <div>
      <div className="mb-3 flex items-center gap-3 text-xs text-fg-muted">
        <span className="whitespace-nowrap font-semibold tabular-nums text-fg">
          {done} of {stages.length} steps
        </span>
        <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-neutral-soft" aria-hidden="true">
          <span className="ds-fill block h-full rounded-full bg-brand" style={{ transform: `scaleX(${done / stages.length})` }} />
        </span>
      </div>
      <ol aria-label={label} className={cx("flex flex-col", !vertical && "lg:flex-row")}>
        {stages.map((s, i) => {
          const isNow = current === s.key;
          const last = i === stages.length - 1;
          return (
            <li key={s.key} aria-current={isNow ? "step" : undefined} className={cx("relative flex min-w-0 gap-3 pb-4 last:pb-0", !vertical && "lg:flex-1 lg:flex-col lg:gap-2 lg:pb-0 lg:pr-3")}>
              {!last && (
                <span
                  aria-hidden="true"
                  className={cx(
                    "absolute left-[11px] top-7 bottom-0.5 w-0.5 rounded-full",
                    !vertical && "lg:left-8 lg:right-1 lg:top-[11px] lg:bottom-auto lg:h-0.5 lg:w-auto",
                    s.done ? "bg-ok" : "bg-line-strong",
                  )}
                />
              )}
              <span
                aria-hidden="true"
                className={cx(
                  "relative z-10 flex h-6 w-6 shrink-0 items-center justify-center rounded-full",
                  s.done ? "bg-ok text-canvas" : isNow ? "ds-now bg-surface ring-2 ring-focus" : "bg-surface ring-2 ring-inset ring-line-strong",
                )}
              >
                {s.done ? <Check className="h-3.5 w-3.5" strokeWidth={3} /> : isNow ? <span className="h-2 w-2 rounded-full bg-focus" /> : null}
              </span>
              <span className="min-w-0 text-sm leading-snug">
                <span className={cx("block font-semibold", !s.done && !isNow && "text-fg-subtle")}>{s.label}</span>
                <span className="block text-xs text-fg-muted">
                  {s.done ? "Done" : isNow ? <>Now{since ? ` · ${ago(since, now)} in this step` : ""}</> : "Not yet"}
                  {s.note && <> · {s.note}</>}
                </span>
                {s.tx &&
                  (txHref ? (
                    <a href={txHref(s.tx)} target="_blank" rel="noopener noreferrer" className="font-mono text-xs text-link underline underline-offset-2" title={s.tx}>
                      {short(s.tx)}
                    </a>
                  ) : (
                    <span className="font-mono text-xs text-fg-subtle" title={s.tx}>
                      {short(s.tx)}
                    </span>
                  ))}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/* ── forms ─────────────────────────────────────────── */

const FIELD = "min-h-11 w-full min-w-0 rounded-xl border border-field bg-sunken px-3.5 text-sm text-fg placeholder:text-fg-subtle transition-colors duration-150 hover:border-fg-subtle aria-invalid:border-bad motion-reduce:transition-none";

function FieldFrame({ id, label, hint, error, children }: { id: string; label: string; hint?: ReactNode; error?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className="text-xs font-semibold text-fg-muted">
        {label}
      </label>
      {children}
      {error ? (
        <p id={`${id}-msg`} className="flex items-start gap-1.5 text-xs font-medium text-bad">
          <AlertCircle className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          {error}
        </p>
      ) : (
        hint && (
          <p id={`${id}-msg`} className="text-xs text-fg-subtle">
            {hint}
          </p>
        )
      )}
    </div>
  );
}

export function TextField({ label, hint, error, className, ...rest }: InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: ReactNode; error?: ReactNode }) {
  const id = useId();
  return (
    <FieldFrame id={id} label={label} hint={hint} error={error}>
      <input id={id} aria-invalid={error ? true : undefined} aria-describedby={hint || error ? `${id}-msg` : undefined} className={cx(FIELD, className)} {...rest} />
    </FieldFrame>
  );
}

export function SelectField({ label, hint, error, options, className, ...rest }: SelectHTMLAttributes<HTMLSelectElement> & { label: string; hint?: ReactNode; error?: ReactNode; options: { value: string; label: string }[] }) {
  const id = useId();
  return (
    <FieldFrame id={id} label={label} hint={hint} error={error}>
      <select id={id} aria-invalid={error ? true : undefined} aria-describedby={hint || error ? `${id}-msg` : undefined} className={cx(FIELD, "pr-8", className)} {...rest}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </FieldFrame>
  );
}

export function CheckField({ label, hint, ...rest }: InputHTMLAttributes<HTMLInputElement> & { label: ReactNode; hint?: ReactNode }) {
  const id = useId();
  return (
    <div className="flex items-start gap-3">
      <input id={id} type="checkbox" className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--ds-action)]" aria-describedby={hint ? `${id}-msg` : undefined} {...rest} />
      <div className="min-w-0 text-sm">
        <label htmlFor={id} className="font-medium">
          {label}
        </label>
        {hint && (
          <p id={`${id}-msg`} className="text-xs text-fg-subtle">
            {hint}
          </p>
        )}
      </div>
    </div>
  );
}

/** A value to copy into a wallet: label, the value in full, and a Copy button that says when it worked. */
export function CopyField({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  const [done, setDone] = useState(false);
  const copy = () =>
    navigator.clipboard?.writeText(value).then(
      () => {
        setDone(true);
        setTimeout(() => setDone(false), 1600);
      },
      () => undefined,
    );
  return (
    <div className="min-w-0">
      <p className="mb-1 text-xs font-semibold text-fg-muted">{label}</p>
      <div className="flex min-w-0 items-center gap-2 rounded-xl border border-line bg-sunken py-1 pl-3 pr-1">
        <code className={cx("min-w-0 flex-1 break-all text-sm", mono ? "font-mono" : "tabular-nums")}>{value}</code>
        <button type="button" onClick={copy} aria-label={`Copy ${label.toLowerCase()}`} className={buttonClass("ghost", "sm")}>
          {done ? <Check className="h-4 w-4" aria-hidden="true" /> : <CopyIcon className="h-4 w-4" aria-hidden="true" />}
          {done ? "Copied" : "Copy"}
        </button>
        <span className="sr-only" aria-live="polite">
          {done ? `${label} copied` : ""}
        </span>
      </div>
    </div>
  );
}

/* ── buttons ───────────────────────────────────────── */

export function Button({ kind = "secondary", size = "md", icon: Icon, busy, children, className, disabled, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { kind?: ButtonKind; size?: ButtonSize; icon?: LucideIcon; busy?: boolean }) {
  return (
    <button type="button" disabled={disabled || busy} aria-busy={busy || undefined} className={cx(buttonClass(kind, size), className)} {...rest}>
      {busy ? <RotateCw className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : Icon && <Icon className="h-4 w-4" aria-hidden="true" />}
      {children}
    </button>
  );
}

/* ── states ────────────────────────────────────────── */

/** Nothing yet: says why, and what to do next. */
export function EmptyState({ title, text, action, icon: Icon = Inbox }: { title: string; text?: ReactNode; action?: ReactNode; icon?: LucideIcon }) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-line-strong px-4 py-8 text-center">
      <span className="flex h-10 w-10 items-center justify-center rounded-full bg-neutral-soft text-fg-muted">
        <Icon className="h-5 w-5" aria-hidden="true" />
      </span>
      <p className="font-semibold">{title}</p>
      {text && <p className="max-w-sm text-sm text-fg-muted">{text}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

/** Loading: the shape of what is coming, plus words for screen readers and anyone who reads the text. */
export function LoadingState({ text = "Loading…", lines = 3 }: { text?: string; lines?: number }) {
  return (
    <div role="status" aria-live="polite" className="space-y-3">
      <p className="flex items-center gap-2 text-sm text-fg-muted">
        <RotateCw className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
        {text}
      </p>
      {Array.from({ length: lines }, (_, i) => (
        <span key={i} aria-hidden="true" className="ds-skeleton block h-4 rounded-full" style={{ width: `${92 - i * 18}%` }} />
      ))}
    </div>
  );
}

/** What went wrong, in plain words, with a way to try again. */
export function ErrorState({ title, text, retry }: { title: string; text?: ReactNode; retry?: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-start gap-3 rounded-xl bg-bad-soft p-4 text-sm ring-1 ring-inset ring-bad/30">
      <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-bad" aria-hidden="true" />
      <div className="min-w-0 flex-1 basis-48">
        <p className="font-semibold text-bad">{title}</p>
        {text && <p className="mt-0.5 break-words text-fg">{text}</p>}
      </div>
      {retry && (
        <Button size="sm" icon={RotateCw} onClick={retry}>
          Try again
        </Button>
      )}
    </div>
  );
}

/** A callout in the flow of a page: a cap warning, a testnet note. */
export function Notice({ tone = "info", title, children }: { tone?: Tone; title: ReactNode; children?: ReactNode }) {
  const Icon = tone === "ok" ? CheckCircle2 : tone === "info" || tone === "neutral" ? Info : AlertTriangle;
  return (
    <div className={cx("flex items-start gap-3 rounded-xl p-4 text-sm ring-1 ring-inset ring-current/20", TONE[tone])}>
      <Icon className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
      <div className="min-w-0">
        <p className="font-semibold">{title}</p>
        {children && <div className="mt-0.5 text-fg">{children}</div>}
      </div>
    </div>
  );
}

/* ── toasts and dialogs ────────────────────────────── */

export interface Toast {
  id: number;
  tone: "ok" | "info" | "bad";
  text: string;
}

/** Short confirmations, bottom right, read out politely. They never carry the only copy of an error. */
export function Toasts({ items, onDismiss }: { items: Toast[]; onDismiss: (id: number) => void }) {
  return (
    <div role="status" aria-live="polite" className="pointer-events-none fixed inset-x-4 bottom-4 z-50 flex flex-col items-end gap-2 sm:left-auto sm:w-96">
      {items.map((t) => {
        const Icon = t.tone === "ok" ? CheckCircle2 : t.tone === "bad" ? AlertTriangle : Info;
        return (
          <div key={t.id} className="ds-rise ds-card pointer-events-auto flex w-full items-start gap-3 rounded-2xl p-3.5 text-sm">
            <Icon className={cx("mt-0.5 h-5 w-5 shrink-0", t.tone === "ok" ? "text-ok" : t.tone === "bad" ? "text-bad" : "text-info")} aria-hidden="true" />
            <p className="min-w-0 flex-1 break-words">{t.text}</p>
            <button type="button" onClick={() => onDismiss(t.id)} aria-label="Dismiss" className="-m-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-fg-muted hover:bg-neutral-soft">
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        );
      })}
    </div>
  );
}

/**
 * Ask before anything that cannot be undone. A native modal dialog: focus moves in and is trapped, Esc cancels,
 * focus returns to the button that opened it. Cancel is focused first, so Enter never confirms by accident.
 */
export function ConfirmDialog({ open, title, body, confirmLabel, danger, onConfirm, onCancel }: { open: boolean; title: string; body: ReactNode; confirmLabel: string; danger?: boolean; onConfirm: () => void; onCancel: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const back = useRef<HTMLElement | null>(null);
  const tid = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      back.current = document.activeElement as HTMLElement | null;
      d.showModal();
    } else if (!open && d.open) {
      d.close();
      back.current?.focus();
    }
  }, [open]);
  return (
    <dialog
      ref={ref}
      aria-labelledby={tid}
      onCancel={(e) => {
        e.preventDefault();
        onCancel();
      }}
      className="ds-card m-auto w-[min(28rem,calc(100vw-2rem))] rounded-panel p-0 text-fg backdrop:bg-void/70 backdrop:backdrop-blur-sm"
    >
      <div className="p-6">
        <h2 id={tid} className="font-display text-xl font-semibold tracking-tight">
          {title}
        </h2>
        <div className="mt-2 text-sm text-fg-muted">{body}</div>
        <div className="mt-6 flex flex-wrap justify-end gap-2">
          <Button autoFocus onClick={onCancel}>
            Cancel
          </Button>
          <Button kind={danger ? "danger" : "primary"} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </div>
      </div>
    </dialog>
  );
}
