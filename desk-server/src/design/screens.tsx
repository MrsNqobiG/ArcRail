/**
 * Three key screens in the new style, built only from the design system and the app's own data shapes:
 * the dashboard, the Reconcile live tracker, and the pay page. Phase 2 swaps the sample props for live data.
 * Actions here are inert: they call `onAction`, which the preview turns into a toast. Nothing is sent.
 */
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  BadgeCheck,
  Banknote,
  FilePlus2,
  Landmark,
  Network,
  Receipt,
  RefreshCw,
  Scale,
  ShieldCheck,
  Wallet,
  Wallet2,
} from "lucide-react";
import QRCode from "qrcode";
import { useEffect, useState, type ReactNode } from "react";
import type { Settlement } from "@/lib/poc/books";
import { fmt, fmtExact } from "@/lib/poc/money";
import type { PipelineRow } from "@/lib/poc/pipeline";
import type { IntentView } from "@/lib/poc/payview";
import { BUCKETS, type dashboard } from "@/lib/poc/reports";
import { buttonClass, short } from "./tone";
import { Amount, Badge, Button, CheckField, CopyField, DataTable, KeyValues, LiveDot, Notice, PageHeader, Panel, SimBadge, StatCard, StatusPill, Stepper, TestnetBadge } from "./ui";

type Act = (label: string) => void;
type Dash = ReturnType<typeof dashboard>;

/* ── dashboard ─────────────────────────────────────── */

const MONTH = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleString("en-ZA", { month: "short", timeZone: "UTC" });

export function DashboardScreen({ d, org, rate, network, onAction }: { d: Dash; org: string; rate: string; network: { block: string; gasGwei: string; rpc: string } | null; onAction: Act }) {
  const maxCash = d.cash.reduce((m, c) => (c.cashIn > m ? c.cashIn : c.cashOut > m ? c.cashOut : m), 1n);
  const maxAge = d.invoicesOwed.ageing.reduce((m, x) => (x > m ? x : m), 1n);
  const live = d.wallets.find((w) => w.live);
  return (
    <>
      <PageHeader
        eyebrow={`${org} · Arc testnet`}
        title="Dashboard"
        sub="Amounts in USDC, with rand at the recorded rate. Every number ties to the books."
        actions={
          <>
            <Button kind="primary" icon={FilePlus2} onClick={() => onAction("New invoice")}>New invoice</Button>
            <Button icon={Receipt} onClick={() => onAction("New bill")}>New bill</Button>
            <Button icon={RefreshCw} onClick={() => onAction("Sync wallet")}>Sync wallet</Button>
          </>
        }
      />

      <div className="grid gap-4 md:grid-cols-3">
        {d.wallets.map((w) => (
          <StatCard
            key={w.code}
            icon={w.live ? Wallet : Wallet2}
            label={w.name.replace(" (Arc testnet)", "")}
            status={w.live ? <Badge tone="ok" icon={BadgeCheck}>Live</Badge> : w.code === "1010" ? <SimBadge title="Sample history from before the live wallet, not real activity.">Demo history</SimBadge> : undefined}
            value={<Amount wei={w.ledger} tidy rate={rate} size="lg" />}
            hint={(w.label.split(": ")[1] ?? w.label).replace(/^./, (c) => c.toUpperCase())}
            action={
              w.live && w.toReconcile > 0 ? (
                <a href="#screen-reconcile" className="inline-flex min-h-6 items-center font-semibold text-link underline-offset-2 hover:underline">Reconcile {w.toReconcile} items</a>
              ) : w.code === "1020" ? (
                <a href="#screen-dashboard" className="inline-flex min-h-6 items-center font-semibold text-link underline-offset-2 hover:underline">Pay bills</a>
              ) : undefined
            }
          />
        ))}
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Panel title="Invoices owed to you" action={<a href="#screen-dashboard" className="inline-flex min-h-6 items-center text-sm font-semibold text-link">View all</a>}>
          <KeyValues rows={[
            [`${d.invoicesOwed.draft.count} draft`, <Amount wei={d.invoicesOwed.draft.total} tidy size="sm" />],
            [`${d.invoicesOwed.awaiting.count} awaiting payment`, <Amount wei={d.invoicesOwed.awaiting.total} tidy size="sm" />],
            [<span className="inline-flex items-center gap-1.5 text-bad"><AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />{d.invoicesOwed.overdue.count} overdue</span>, <Amount wei={d.invoicesOwed.overdue.total} tidy size="sm" />],
          ]} />
          <h3 className="mb-2 mt-5 text-eyebrow font-semibold uppercase text-fg-subtle">Ageing</h3>
          <ul className="space-y-1.5">
            {d.invoicesOwed.ageing.map((v, i) => (
              <li key={i} className="grid grid-cols-[5.5rem_1fr_auto] items-center gap-2 text-xs">
                <span className="text-fg-muted">{BUCKETS[i]}</span>
                <span className="h-2 overflow-hidden rounded-full bg-neutral-soft" aria-hidden="true">
                  <span className={`ds-fill block h-full rounded-full ${i === 0 ? "bg-info" : "bg-bad"}`} style={{ transform: `scaleX(${Number((v * 1000n) / maxAge) / 1000})` }} />
                </span>
                <span className="tabular-nums">{fmt(v)}</span>
              </li>
            ))}
          </ul>
        </Panel>
        <Panel title="Bills to pay" action={<a href="#screen-dashboard" className="inline-flex min-h-6 items-center text-sm font-semibold text-link">View all</a>}>
          <KeyValues rows={[
            [`${d.billsToPay.draft.count} draft`, <Amount wei={d.billsToPay.draft.total} tidy size="sm" />],
            [`${d.billsToPay.awaiting.count} awaiting payment`, <Amount wei={d.billsToPay.awaiting.total} tidy size="sm" />],
            [`${d.billsToPay.overdue.count} overdue`, <Amount wei={d.billsToPay.overdue.total} tidy size="sm" />],
          ]} />
          <div className="mt-5 rounded-xl bg-sunken p-4">
            <p className="text-eyebrow font-semibold uppercase text-fg-subtle">Next 30 days</p>
            <div className="mt-2 grid grid-cols-2 gap-3 text-sm">
              <div><p className="flex items-center gap-1 text-xs text-fg-muted"><ArrowDownLeft className="h-3.5 w-3.5 text-ok" aria-hidden="true" />Expected in</p><Amount wei={d.forecast.incoming} tidy size="sm" /></div>
              <div><p className="flex items-center gap-1 text-xs text-fg-muted"><ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />Expected out</p><Amount wei={d.forecast.outgoing} tidy size="sm" /></div>
            </div>
          </div>
        </Panel>
        <Panel title="This month">
          <KeyValues rows={[
            ["Income", <Amount wei={d.performance.income} tidy size="sm" />],
            ["Expenses", <Amount wei={d.performance.expenses} tidy size="sm" />],
            ["Net profit", <Amount wei={d.performance.netProfit} tidy rate={rate} size="sm" className="font-semibold" />],
            ["Debtor days", `${d.performance.debtorDays} days`],
            ["VAT due", <Amount wei={d.vatDue} tidy size="sm" />],
          ]} />
        </Panel>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Panel title="Cash in and out" eyebrow="Last 6 months" className="lg:col-span-2" action={<span className="flex gap-4 text-xs text-fg-muted"><span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-ok" aria-hidden="true" />In</span><span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-fg-subtle" aria-hidden="true" />Out</span></span>}>
          <div className="flex h-44 items-end gap-2 sm:gap-4" aria-hidden="true">
            {d.cash.map((c) => (
              <div key={c.month} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1.5">
                <div className="flex h-full w-full items-end justify-center gap-1">
                  <div className="w-2/5 max-w-6 rounded-t-md bg-ok" style={{ height: `${Number((c.cashIn * 100n) / maxCash)}%` }} title={`In ${fmt(c.cashIn)} USDC`} />
                  <div className="w-2/5 max-w-6 rounded-t-md bg-fg-subtle/70" style={{ height: `${Number((c.cashOut * 100n) / maxCash)}%` }} title={`Out ${fmt(c.cashOut)} USDC`} />
                </div>
                <span className="text-xs text-fg-muted">{MONTH(c.month)}</span>
              </div>
            ))}
          </div>
          <table className="sr-only">
            <caption>Cash in and out by month, USDC</caption>
            <thead><tr><th scope="col">Month</th><th scope="col">In</th><th scope="col">Out</th></tr></thead>
            <tbody>{d.cash.map((c) => <tr key={c.month}><th scope="row">{MONTH(c.month)}</th><td>{fmt(c.cashIn)}</td><td>{fmt(c.cashOut)}</td></tr>)}</tbody>
          </table>
        </Panel>
        <Panel title="Needs attention">
          <ul className="space-y-2.5 text-sm">
            <Attn label="Risk holds to review" n={d.risk.held} href="#screen-reconcile" />
            <Attn label="Reconciliation exceptions" n={d.exceptions} href="#screen-reconcile" />
            <Attn label="Blocked receipts" n={d.risk.blocked} />
            <li className="flex items-center justify-between gap-3 border-t border-line pt-2.5">
              <span className="text-fg-muted">Last daily close</span>
              {d.lastClose ? (d.lastClose.ok ? <StatusPill s="matched" label="Balanced" /> : <StatusPill s="exception" label={`Off by ${fmtExact(d.lastClose.difference)}`} />) : <span>Not run yet</span>}
            </li>
          </ul>
          <div className="mt-4 flex items-center justify-between gap-3 rounded-xl bg-sunken px-3.5 py-3 text-xs">
            <span className="flex items-center gap-2 font-semibold"><Network className="h-4 w-4 text-link" aria-hidden="true" />Arc network</span>
            {network ? <LiveDot state="live" text={<span className="font-mono tabular-nums">block {network.block} · {network.gasGwei} gwei</span>} /> : <LiveDot state="connecting" text="Connecting…" />}
          </div>
        </Panel>
      </div>

      {live && (
        <Panel title="Account watchlist" className="mt-4">
          <DataTable
            caption="Account watchlist"
            rowKey={(r) => r.code}
            rows={d.watchlist}
            cols={[
              { label: "Account", primary: true, cell: (r) => <span><span className="mr-2 font-mono text-xs text-fg-subtle">{r.code}</span>{r.name}</span> },
              { label: "This month", num: true, cell: (r) => <Amount wei={r.month} tidy size="sm" /> },
              { label: "Year to date", num: true, cell: (r) => <Amount wei={r.ytd} tidy size="sm" /> },
            ]}
          />
        </Panel>
      )}
    </>
  );
}

function Attn({ label, n, href }: { label: string; n: number; href?: string }) {
  const num = <span className={`inline-flex min-w-7 justify-center rounded-full px-2 py-0.5 text-xs font-bold tabular-nums ${n > 0 ? "bg-warn-soft text-warn" : "bg-neutral-soft text-fg-muted"}`}>{n}</span>;
  return (
    <li className="flex items-center justify-between gap-3">
      {href && n > 0 ? <a href={href} className="inline-flex min-h-6 items-center text-link underline-offset-2 hover:underline">{label}</a> : <span className="text-fg-muted">{label}</span>}
      {num}
    </li>
  );
}

/* ── reconcile: the live tracker ───────────────────── */

const FLAG_TONE: Record<string, "warn" | "bad" | "info" | "ok" | "neutral"> = {
  exception: "bad", blocked: "bad", held: "warn", payout_queued: "warn", refund_due: "warn", no_payout: "warn",
  partly_paid: "info", payout_sending: "info", expired: "neutral", refunded_duplicate: "ok", resolved: "neutral",
};

/** One payment in the tracker: what it is, where it is, how long it has been there, and anything to look at. */
export function PaymentCard({ row, now, changed, txHref }: { row: PipelineRow; now: number; changed?: boolean; txHref?: (tx: string) => string }) {
  return (
    <li className={`ds-changed rounded-plate border p-4 sm:p-5 ${changed ? "border-focus bg-info-soft" : "border-line bg-sunken"}`}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <p className="font-semibold">{row.title}</p>
          <p className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-fg-muted">
            {row.kind === "request" ? "Payment request" : row.kind === "bill" ? "Bill payment" : "Transfer"}
            <span aria-hidden="true">·</span>
            {row.current === "done" ? <StatusPill s="settled" /> : <span className="font-medium text-fg">{row.status}</span>}
          </p>
        </div>
        <Amount wei={row.amount} tag={row.kind === "request"} size="md" className="text-right" />
      </div>
      <div className="mt-4">
        <Stepper stages={row.stages} current={row.current} since={row.since} now={now} txHref={txHref} label={`Steps for ${row.title}`} />
      </div>
      {row.flags.length > 0 && (
        <ul className="mt-4 space-y-2">
          {row.flags.map((f, i) => (
            <li key={i}><Notice tone={FLAG_TONE[f.kind] ?? "neutral"} title={f.kind.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase())}>{f.text}</Notice></li>
          ))}
        </ul>
      )}
    </li>
  );
}

export function ReconcileScreen({ wallet, rows, settlements, forOf, balance, lastClose, open, held, rate, now, live, changed, feeBp, onAction }: {
  /** The tracker poll: its state and words, and the rows that moved on the last poll. */
  live: { state: "live" | "paused" | "connecting"; text: string }; changed: Set<string>; feeBp: number;
  wallet: string; rows: PipelineRow[]; settlements: Settlement[]; forOf: (s: Settlement) => string; balance: bigint;
  lastClose: Dash["lastClose"]; open: number; held: number; rate: string; now: number; onAction: Act;
}) {
  const inProgress = rows.filter((r) => r.inProgress).length;
  const queued = settlements.filter((s) => s.status === "queued").length;
  return (
    <>
      <PageHeader
        eyebrow={<span>Collection wallet · <span className="font-mono normal-case tracking-normal" title={wallet}>{short(wallet, 6, 4)}</span></span>}
        title="Reconcile"
        sub="Every on-chain movement is matched, settled by a rule, held, or raised for you. Nothing moves on screen until the server reports it."
        actions={
          <>
            <Button icon={RefreshCw} onClick={() => onAction("Sync now")}>Sync now</Button>
            <Button kind="primary" icon={Scale} onClick={() => onAction("Run daily close")}>Run daily close</Button>
          </>
        }
      />
      <div className="grid gap-4 md:grid-cols-3">
        <StatCard icon={Landmark} label="Balance in ArcRail" value={<Amount wei={balance} rate={rate} size="lg" />} hint="Exact, to the last unit" />
        <StatCard
          icon={ShieldCheck}
          label="Last close"
          status={lastClose ? <StatusPill s={lastClose.ok ? "matched" : "exception"} label={lastClose.ok ? "Balanced" : "Off"} /> : undefined}
          value={lastClose ? <p className="text-lg font-semibold">{lastClose.ok ? "On chain and ledger agree" : `Difference ${fmtExact(lastClose.difference)} USDC`}</p> : <p className="text-sm text-fg-muted">Run the close to prove on-chain and ledger balances agree.</p>}
          hint={lastClose ? <span className="tabular-nums">On chain {fmtExact(lastClose.onChain)} · ledger {fmtExact(lastClose.ledger)}</span> : undefined}
        />
        <StatCard icon={AlertTriangle} label="To do" value={<p className="text-lg font-semibold"><span className="tabular-nums">{open}</span> exceptions · <span className="tabular-nums">{held}</span> risk hold{held === 1 ? "" : "s"}</p>} hint="Each needs a decision from you" />
      </div>

      <Panel className="mt-4" title={<span>Live payments <span className="font-normal text-fg-muted">· {inProgress} in progress</span></span>} action={<LiveDot state={live.state} text={live.text} />}>
        <ul className="space-y-3">
          {rows.map((r) => <PaymentCard key={r.id} row={r} now={now} changed={changed.has(r.id)} />)}
        </ul>
      </Panel>

      <Panel className="mt-4" title="Settlements" eyebrow="Payouts to the merchant" action={queued > 0 && <Button size="sm" kind="primary" icon={Banknote} onClick={() => onAction("Settle queued now")}>Settle queued now ({queued})</Button>}>
        <p className="mb-3 text-xs text-fg-muted">Each matched receipt is paid out straight away, net of a {(feeBp / 100).toFixed(2)}% fee (a demo rate, not a price). A cap refusal leaves the payout queued, with the reason.</p>
        <DataTable
          caption="Settlements"
          rowKey={(s) => s.id}
          rows={settlements}
          cols={[
            { label: "For", primary: true, cell: (s) => <span className="font-medium">{forOf(s)}</span> },
            { label: "Receipt", cell: (s) => <span className="font-mono text-xs" title={s.receiptTx}>{short(s.receiptTx)}</span> },
            { label: "Gross", num: true, cell: (s) => <Amount wei={s.gross} size="sm" /> },
            { label: "Fee", num: true, cell: (s) => <Amount wei={s.fee} sign="-" size="sm" /> },
            { label: "Net", num: true, cell: (s) => <Amount wei={s.net} size="sm" className="font-semibold" /> },
            { label: "Status", cell: (s) => <StatusPill s={s.status} /> },
            { label: "Payout", cell: (s) => (s.txHash ? <span className="font-mono text-xs" title={s.txHash}>{short(s.txHash)}</span> : <span className="block max-w-56 text-xs text-warn">{s.reason ?? "In flight: waiting for the chain"}</span>) },
          ]}
        />
      </Panel>
    </>
  );
}

/* ── the pay page ──────────────────────────────────── */

/** The page a QR code opens. Customer-facing: one amount, one way to pay, and the proof afterwards. */
export function PayScreen({ intent, rate, paidRow, now, onAction }: { intent: IntentView; rate: string; paidRow?: PipelineRow; now: number; onAction: Act }) {
  const [qr, setQr] = useState("");
  const [ack, setAck] = useState(false);
  const rest = BigInt(intent.due) - BigInt(intent.paid);
  const done = intent.status === "paid" || intent.status === "overpaid";
  const eip681 = `ethereum:${intent.wallet}@5042002?value=${rest}`;
  useEffect(() => {
    if (!done) void QRCode.toDataURL(eip681, { margin: 1, width: 280, color: { dark: "#0a1236", light: "#ffffff" } }).then(setQr);
  }, [eip681, done]);
  const minsLeft = Math.max(0, Math.round((Date.parse(intent.expiresAt) - now) / 60_000));
  return (
    <div className="ds-glass mx-auto w-full max-w-md overflow-hidden rounded-panel border border-line shadow-[var(--ds-shadow)]">
      <div className="h-1 bg-brand" aria-hidden="true" />
      <div className="p-5 sm:p-7">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-eyebrow font-semibold uppercase text-fg-subtle">Pay</p>
            <h2 className="font-display text-2xl font-semibold tracking-tight">{intent.merchant}</h2>
            <p className="mt-0.5 flex items-center gap-1 text-xs font-semibold text-ok"><BadgeCheck className="h-3.5 w-3.5" aria-hidden="true" />Verified ArcRail merchant</p>
          </div>
          <TestnetBadge compact />
        </div>

        <div className="mt-5 rounded-plate bg-sunken p-4 sm:p-5">
          <p className="text-sm text-fg-muted">{intent.invoiceNumber} · {intent.items.join(", ")}</p>
          <div className="mt-2"><Amount wei={done ? intent.due : rest} tag={!done} rate={rate} size="xl" /></div>
          {!done && <p className="mt-2 text-xs text-fg-muted">The dotted digits <b className="text-link">{String(intent.tag).padStart(4, "0")}</b> are your payment reference. Send exactly this amount.</p>}
          <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 border-t border-line pt-3 text-xs">
            <dt className="text-fg-subtle">Request</dt><dd className="text-right"><StatusPill s={intent.status} /></dd>
            {intent.invoiceStatus && <><dt className="text-fg-subtle">Invoice</dt><dd className="text-right"><StatusPill s={intent.invoiceStatus} /></dd></>}
            <dt className="text-fg-subtle">Paid so far</dt><dd className="text-right tabular-nums">{fmtExact(intent.paid)} USDC</dd>
            {!done && <><dt className="text-fg-subtle">Expires</dt><dd className="text-right">in {minsLeft} min</dd></>}
          </dl>
        </div>

        {done ? (
          <div className="mt-5 space-y-4">
            <div role="status" className="flex items-start gap-3 rounded-plate bg-ok-soft p-4 ring-1 ring-inset ring-ok/30">
              <BadgeCheck className="h-6 w-6 shrink-0 text-ok" aria-hidden="true" />
              <div>
                <p className="text-lg font-semibold text-ok">Paid. Thank you.</p>
                <p className="text-sm">Settled on Arc and reconciled automatically.</p>
              </div>
            </div>
            {intent.settlement && (
              <div className="grid grid-cols-3 gap-2 rounded-xl bg-sunken p-3 text-xs">
                <div><p className="text-fg-subtle">Gross</p><p className="font-semibold tabular-nums">{fmtExact(intent.settlement.gross)}</p></div>
                <div><p className="text-fg-subtle">Fee {(intent.settlement.feeBp / 100).toFixed(2)}%</p><p className="font-semibold tabular-nums">−{fmtExact(intent.settlement.fee)}</p></div>
                <div><p className="text-fg-subtle">To merchant</p><p className="font-semibold tabular-nums">{fmtExact(intent.settlement.net)}</p></div>
              </div>
            )}
            {paidRow && <Stepper stages={paidRow.stages} current={paidRow.current} now={now} label="What happened to this payment" vertical />}
            {intent.last && <p className="text-xs text-fg-muted">Transaction <span className="font-mono" title={intent.last.txHash}>{short(intent.last.txHash)}</span> · {intent.last.rule}</p>}
          </div>
        ) : (
          <>
            <div className="mt-5 flex flex-col items-center gap-4 sm:flex-row sm:items-start">
              {qr ? (
                <img src={qr} alt={`QR code: pay ${fmtExact(rest)} USDC to ${intent.wallet} on Arc testnet`} className="h-36 w-36 shrink-0 rounded-xl bg-white p-1.5 ring-1 ring-line" />
              ) : (
                <span className="ds-skeleton h-36 w-36 shrink-0 rounded-xl" aria-hidden="true" />
              )}
              <div className="w-full min-w-0 space-y-3">
                <a href={eip681} onClick={(e) => { e.preventDefault(); onAction("Open in wallet"); }} className={`${buttonClass("primary")} w-full`}>
                  <Wallet className="h-4 w-4" aria-hidden="true" /> Open in wallet
                </a>
                <CopyField label="Amount (USDC)" value={fmtExact(rest).replace(/,/g, "")} />
                <CopyField label="To address" value={intent.wallet} mono />
              </div>
            </div>
            <p className="mt-3 text-xs text-fg-muted">Native USDC on Arc testnet (chain 5042002). Send the exact amount so the payment matches by itself.</p>

            <div className="mt-5 rounded-plate border border-dashed border-sim/50 p-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-semibold">Try it without a wallet</p>
                <SimBadge />
              </div>
              <p className="mb-3 text-xs text-fg-muted">Pays from the desk's own test wallet through the eight-stage engine, not from a customer's wallet.</p>
              <CheckField label="I understand these are valueless Arc testnet tokens." checked={ack} onChange={(e) => setAck(e.target.checked)} />
              <div className="mt-3 flex flex-wrap gap-2">
                <Button kind="primary" size="sm" disabled={!ack} onClick={() => onAction("Simulated payment (exact)")}>Pay exact · {fmtExact(rest)}</Button>
                <Button size="sm" disabled={!ack} onClick={() => onAction("Simulated payment (half)")}>Pay half</Button>
                <Button size="sm" disabled={!ack} onClick={() => onAction("Simulated payment (no reference)")}>Pay without reference</Button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/** Frame for a screen inside the preview: a caption above, the screen below, at its real width. */
export function ScreenFrame({ id, title, note, children }: { id: string; title: string; note: ReactNode; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-h`} className="scroll-mt-20">
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
        <h2 id={`${id}-h`} className="font-display text-2xl font-semibold tracking-tight">{title}</h2>
        <p className="max-w-xl text-sm text-fg-muted">{note} <Badge tone="neutral">Sample data</Badge></p>
      </div>
      <div className="overflow-hidden rounded-panel border border-line-strong bg-canvas shadow-[var(--ds-shadow)]">{children}</div>
    </section>
  );
}
