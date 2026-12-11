/**
 * The design system's plain data: status words, tone classes and small formatters. No React here, so the
 * components file exports components only.
 */
import {
  AlertTriangle,
  ArrowUpRight,
  Ban,
  Check,
  CheckCircle2,
  Circle,
  CircleDashed,
  Clock,
  FileText,
  Hourglass,
  Loader2,
  PauseCircle,
  ShieldCheck,
  TimerOff,
  Undo2,
  type LucideIcon,
} from "lucide-react";

export type Tone = "ok" | "warn" | "bad" | "info" | "sim" | "test" | "neutral";

/** Soft fill, readable text and a faint rim, per tone. Every pair passes AA in both themes. */
export const TONE: Record<Tone, string> = {
  ok: "bg-ok-soft text-ok",
  warn: "bg-warn-soft text-warn",
  bad: "bg-bad-soft text-bad",
  info: "bg-info-soft text-info",
  sim: "bg-sim-soft text-sim",
  test: "bg-test-soft text-test",
  neutral: "bg-neutral-soft text-fg-muted",
};

/** Every status the books use, as words a merchant reads, with a tone and an icon. Colour never carries it alone. */
export const STATUS: Record<string, { label: string; tone: Tone; icon: LucideIcon }> = {
  draft: { label: "Draft", tone: "neutral", icon: FileText },
  awaiting_approval: { label: "Awaiting approval", tone: "warn", icon: Hourglass },
  awaiting_payment: { label: "Awaiting payment", tone: "info", icon: Clock },
  partly_paid: { label: "Part paid", tone: "info", icon: CircleDashed },
  paid: { label: "Paid", tone: "ok", icon: CheckCircle2 },
  overdue: { label: "Overdue", tone: "bad", icon: AlertTriangle },
  void: { label: "Void", tone: "neutral", icon: Ban },
  matched: { label: "Matched", tone: "ok", icon: Check },
  policy: { label: "Matched by rule", tone: "ok", icon: ShieldCheck },
  exception: { label: "Needs a decision", tone: "warn", icon: AlertTriangle },
  held: { label: "Held for review", tone: "warn", icon: PauseCircle },
  blocked: { label: "Blocked", tone: "bad", icon: Ban },
  outbound: { label: "Sent out", tone: "neutral", icon: ArrowUpRight },
  open: { label: "Open", tone: "info", icon: Circle },
  pending: { label: "Pending", tone: "neutral", icon: Clock },
  expired: { label: "Expired", tone: "neutral", icon: TimerOff },
  overpaid: { label: "Overpaid", tone: "info", icon: CheckCircle2 },
  invoiced: { label: "Invoiced", tone: "ok", icon: Check },
  billed: { label: "Billed", tone: "ok", icon: Check },
  allow: { label: "Allowed", tone: "ok", icon: Check },
  review: { label: "Review", tone: "warn", icon: PauseCircle },
  block: { label: "Blocked", tone: "bad", icon: Ban },
  queued: { label: "Queued", tone: "warn", icon: Clock },
  sending: { label: "Sending", tone: "info", icon: Loader2 },
  settled: { label: "Settled", tone: "ok", icon: CheckCircle2 },
  due: { label: "Refund due", tone: "warn", icon: Undo2 },
  refunded: { label: "Refunded", tone: "ok", icon: Check },
};

/** A status the map does not know still reads as its own words. */
export const statusOf = (s: string) =>
  STATUS[s] ?? { label: s.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()), tone: "neutral" as Tone, icon: Circle };

export type ButtonKind = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "md" | "sm";

const KIND: Record<ButtonKind, string> = {
  primary: "bg-action text-action-fg hover:bg-action-hover shadow-[0_8px_24px_-12px_var(--ds-action)]",
  secondary: "border border-line-strong bg-surface text-fg hover:bg-raised",
  ghost: "text-link hover:bg-neutral-soft",
  danger: "border border-bad/60 bg-surface text-bad hover:bg-bad-soft",
};
const SIZE: Record<ButtonSize, string> = {
  md: "min-h-11 px-5 text-sm",
  sm: "min-h-9 px-3.5 text-[0.8125rem]",
};

/** Button look, shared by <button> and links that act as buttons. Pills, as on the RAAYL site. */
export const buttonClass = (kind: ButtonKind = "secondary", size: ButtonSize = "md") =>
  `inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-full font-semibold transition-[background-color,scale] duration-150 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none motion-reduce:active:scale-100 ${KIND[kind]} ${SIZE[size]}`;

/** "0x7a3f…c21e": enough to recognise, with the full value in a title. */
export const short = (h: string, head = 6, tail = 4) => (h.length > head + tail + 1 ? `${h.slice(0, head)}…${h.slice(-tail)}` : h);

/** Time since an ISO moment, in the fewest honest words: "42s", "3 min", "2 h", "4 d". */
export function ago(iso: string | undefined, now: number): string {
  if (!iso) return "";
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} h` : `${Math.round(h / 24)} d`;
}
