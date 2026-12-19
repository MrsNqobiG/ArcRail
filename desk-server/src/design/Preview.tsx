/**
 * The design system preview at /app/design: foundations, every component, and three key screens with sample data.
 * Nothing here reads or changes the books, and every action is inert (it only shows a toast saying so).
 */
import { Monitor, Moon, Sun, Trash2, Inbox, Plus, Send } from "lucide-react";
import { useCallback, useState, type ReactNode } from "react";
import { usdc } from "@/lib/poc/money";
import { DASHBOARD, FOR, INTENT_OPEN, INTENT_PAID, NETWORK, NOW, ORG, PAID_ROW, PIPELINE, SETTLEMENTS } from "./sample";
import { DashboardScreen, PayScreen, ReconcileScreen, ScreenFrame } from "./screens";
import { STATUS } from "./tone";
import {
  AppBar,
  Amount,
  Badge,
  Button,
  CheckField,
  ConfirmDialog,
  CopyField,
  DataTable,
  EmptyState,
  ErrorState,
  KeyValues,
  LiveDot,
  LoadingState,
  Notice,
  PageHeader,
  Panel,
  SelectField,
  SimBadge,
  StatCard,
  StatusPill,
  Stepper,
  TestnetBadge,
  TextField,
  Toasts,
  type NavItem,
  type Toast,
} from "./ui";

export type Theme = "system" | "light" | "dark";

const SECTIONS: NavItem[] = [
  { label: "Foundations", href: "#foundations" },
  { label: "Components", href: "#components" },
  { label: "Dashboard", href: "#screen-dashboard" },
  { label: "Reconcile", href: "#screen-reconcile" },
  { label: "Pay page", href: "#screen-pay" },
];

const appNav = (current: string): NavItem[] => [
  ...["Dashboard", "Sales", "Purchases", "Items", "Reconcile", "Accounting", "Reports"].map((label) => ({ label, href: label === "Dashboard" ? "#screen-dashboard" : label === "Reconcile" ? "#screen-reconcile" : undefined, current: label === current })),
  { label: "Contacts", soon: true },
];

const Org = () => (
  <>
    <span className="block font-semibold">{ORG.name}</span>
    <span className="text-fg-subtle">USDC · ZAR reporting</span>
  </>
);

export function DesignPreview({ initialTheme = "dark" }: { initialTheme?: Theme }) {
  const [theme, setTheme] = useState<Theme>(initialTheme);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [confirm, setConfirm] = useState(false);
  const toast = useCallback((text: string, tone: Toast["tone"] = "info") => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-2), { id, tone, text }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 5000);
  }, []);
  const inert = useCallback((label: string) => toast(`Preview only: “${label}” does nothing here. Nothing was sent.`), [toast]);

  return (
    <div className="ds min-h-screen overflow-x-clip" data-theme={theme === "system" ? undefined : theme}>
      <a href="#main" className="sr-only z-50 rounded-full bg-action px-4 py-2 font-semibold text-action-fg focus:not-sr-only focus:fixed focus:left-3 focus:top-3">Skip to content</a>
      <AppBar
        label="Design preview"
        nav={SECTIONS}
        org={<><span className="block font-semibold">Design system</span><span className="text-fg-subtle">Phase 1 proposal</span></>}
        badges={<ThemeSwitch theme={theme} onChange={setTheme} />}
      />

      <main id="main" tabIndex={-1} className="mx-auto max-w-7xl space-y-16 px-4 pb-24 pt-8 sm:px-6">
        <Intro />
        <Foundations />
        <Components toast={toast} openConfirm={() => setConfirm(true)} />

        <ScreenFrame id="screen-dashboard" title="Dashboard" note="The merchant's first screen: what's in each wallet, what's owed, and what needs a decision.">
          <AppBar sticky={false} nav={appNav("Dashboard")} org={<Org />} badges={<TestnetBadge compact />} />
          <div className="p-4 sm:p-6">
            <DashboardScreen d={DASHBOARD} org={ORG.name} rate={ORG.rate} network={NETWORK} onAction={inert} />
          </div>
        </ScreenFrame>

        <ScreenFrame id="screen-reconcile" title="Reconcile: live tracker" note="Each payment's steps exactly as the server reported them, with time in step and anything that needs a look.">
          <AppBar sticky={false} nav={appNav("Reconcile")} org={<Org />} badges={<TestnetBadge compact />} />
          <div className="p-4 sm:p-6">
            <ReconcileScreen
              wallet={ORG.collectionWallet}
              rows={PIPELINE}
              settlements={SETTLEMENTS}
              forOf={(s) => FOR[s.intentId ?? ""] ?? s.id}
              balance={usdc("0.412870")}
              lastClose={DASHBOARD.lastClose}
              open={DASHBOARD.exceptions}
              held={DASHBOARD.risk.held}
              rate={ORG.rate}
              now={NOW}
              live={{ state: "live", text: "Live · updated 2s ago" }}
              changed={new Set([PIPELINE[0]!.id])}
              feeBp={150}
              onAction={inert}
            />
          </div>
        </ScreenFrame>

        <ScreenFrame id="screen-pay" title="Pay page" note="What a customer sees after scanning the QR code: before paying, and after, with the proof.">
          <div className="grid gap-6 p-3 sm:p-8 lg:grid-cols-2 [&>div]:min-w-0">
            <div>
              <p className="mb-3 text-center text-eyebrow font-semibold uppercase text-fg-subtle">Awaiting payment</p>
              <PayScreen intent={INTENT_OPEN} rate={ORG.rate} now={NOW} onAction={inert} />
            </div>
            <div>
              <p className="mb-3 text-center text-eyebrow font-semibold uppercase text-fg-subtle">Paid</p>
              <PayScreen intent={INTENT_PAID} rate={ORG.rate} paidRow={PAID_ROW} now={NOW} onAction={inert} />
            </div>
          </div>
        </ScreenFrame>
      </main>

      <Toasts items={toasts} onDismiss={(id) => setToasts((t) => t.filter((x) => x.id !== id))} />
      <ConfirmDialog
        open={confirm}
        danger
        title="Delete this bank rule?"
        body={<>Receipts from <span className="font-mono">0x91c2…7d10</span> will go to suspense (2150) again. Receipts already coded stay as they are.</>}
        confirmLabel="Delete rule"
        onCancel={() => setConfirm(false)}
        onConfirm={() => { setConfirm(false); toast("Preview only: the rule was not deleted.", "ok"); }}
      />
    </div>
  );
}

function ThemeSwitch({ theme, onChange }: { theme: Theme; onChange: (t: Theme) => void }) {
  const opts: [Theme, string, typeof Sun][] = [["system", "System", Monitor], ["light", "Light", Sun], ["dark", "Dark", Moon]];
  return (
    <div role="group" aria-label="Colour theme" className="flex rounded-full border border-line-strong bg-sunken p-0.5">
      {opts.map(([t, label, Icon]) => (
        <button key={t} type="button" aria-pressed={theme === t} onClick={() => onChange(t)} title={label} className={`flex h-8 min-w-8 items-center justify-center gap-1.5 rounded-full px-2 text-xs font-semibold ${theme === t ? "bg-action text-action-fg" : "text-fg-muted hover:text-fg"}`}>
          <Icon className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="sr-only lg:not-sr-only">{label}</span>
        </button>
      ))}
    </div>
  );
}

function Intro() {
  return (
    <section aria-labelledby="intro-h" className="ds-glass relative overflow-hidden rounded-panel border border-line p-6 sm:p-10">
      <p className="text-eyebrow font-semibold uppercase text-link">ArcRail design system · proposal</p>
      <h1 id="intro-h" className="mt-3 max-w-3xl font-display text-display font-semibold">
        Pay and settle in rand or USDC. <span className="text-fg-muted">Books that reconcile themselves.</span>
      </h1>
      <p className="mt-4 max-w-2xl text-fg-muted">
        The desk's night-sky palette and server-driven motion, with the RAAYL site's type, pills and spacing. Dark by default, light on request, AA contrast in both. Every
        amount exact, every status in words, nothing animated unless the server reported it.
      </p>
      <div className="mt-6 flex flex-wrap gap-2">
        <TestnetBadge />
        <SimBadge>Simulated payments marked</SimBadge>
        <Badge tone="neutral">Sample data · nothing here is live</Badge>
      </div>
    </section>
  );
}

/* ── foundations ───────────────────────────────────── */

function Foundations() {
  const swatches: [string, string, string][] = [
    ["canvas", "bg-canvas", "Page"], ["surface", "bg-surface", "Panels, tables"], ["raised", "bg-raised", "Hover, chips"], ["sunken", "bg-sunken", "Inputs, insets"],
    ["fg", "bg-fg", "Text"], ["fg-muted", "bg-fg-muted", "Secondary text"], ["fg-subtle", "bg-fg-subtle", "Labels"], ["action", "bg-action", "Primary action"],
    ["link", "bg-link", "Links, reference digits"], ["focus", "bg-focus", "Focus ring, now"], ["ok", "bg-ok", "Done, settled"], ["warn", "bg-warn", "Needs a decision"],
    ["bad", "bg-bad", "Failed, overdue"], ["info", "bg-info", "In progress"], ["sim", "bg-sim", "Simulated"], ["test", "bg-test", "Testnet"],
  ];
  const type: [string, string, string][] = [
    ["Display", "font-display text-display font-semibold", "Funnel Display 600 · 32–52 px · −0.03em"],
    ["Title", "font-display text-title font-semibold", "Funnel Display 600 · 24–32 px · −0.02em"],
    ["Heading", "text-base font-semibold tracking-tight", "Schibsted Grotesk 600 · 16 px"],
    ["Body", "text-[0.9375rem]", "Schibsted Grotesk 400 · 15 px / 1.5"],
    ["Small", "text-sm text-fg-muted", "Schibsted Grotesk 400 · 14 px"],
    ["Eyebrow", "text-eyebrow font-semibold uppercase text-link", "Schibsted Grotesk 600 · 11 px · +0.16em caps"],
    ["Mono", "font-mono text-sm", "IBM Plex Mono · hashes and addresses"],
  ];
  return (
    <section id="foundations" aria-labelledby="f-h" className="scroll-mt-20 space-y-6">
      <SectionHead id="f-h" eyebrow="1 · Foundations" title="Colour, type, space and motion" />
      <Panel title="Colour roles" eyebrow="Switch the theme above: every role has a light and a dark value">
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-8">
          {swatches.map(([name, bg, use]) => (
            <li key={name} className="min-w-0">
              <span className={`block h-12 rounded-xl ring-1 ring-inset ring-line ${bg}`} aria-hidden="true" />
              <p className="mt-1.5 font-mono text-xs">{name}</p>
              <p className="text-xs text-fg-subtle">{use}</p>
            </li>
          ))}
        </ul>
        <p className="mt-4 text-xs text-fg-muted">Every text colour on every surface is at least 4.5 : 1 in both themes, and focus rings and field borders at least 3 : 1. Status tints are checked with the text on top.</p>
      </Panel>
      <div className="grid gap-4 lg:grid-cols-3">
        <Panel title="Type scale" className="lg:col-span-2">
          <ul className="divide-y divide-line">
            {type.map(([name, cls, spec]) => (
              <li key={name} className="flex flex-col gap-1 py-3 first:pt-0 sm:flex-row sm:items-baseline sm:justify-between sm:gap-6">
                <span className={`${cls} min-w-0 truncate`}>{name === "Mono" ? "0x7a3f0c…c21e" : name === "Eyebrow" ? "Collection wallet" : name}</span>
                <span className="shrink-0 text-xs text-fg-subtle">{spec}</span>
              </li>
            ))}
          </ul>
        </Panel>
        <Panel title="Space, shape and motion">
          <div className="space-y-4 text-sm">
            <div>
              <p className="mb-2 text-xs font-semibold text-fg-muted">Spacing: 4 px steps</p>
              <div className="flex items-end gap-1.5" aria-hidden="true">{[1, 2, 3, 4, 6, 8, 12].map((n) => <span key={n} className="block bg-action/70" style={{ width: n * 4, height: n * 4 }} />)}</div>
            </div>
            <div>
              <p className="mb-2 text-xs font-semibold text-fg-muted">Radii: pill · 12 · 20 · 28 px</p>
              <div className="flex gap-2" aria-hidden="true">
                <span className="h-10 w-16 rounded-full bg-raised ring-1 ring-line" /><span className="h-10 w-10 rounded-xl bg-raised ring-1 ring-line" /><span className="h-10 w-10 rounded-plate bg-raised ring-1 ring-line" /><span className="h-10 w-10 rounded-panel bg-raised ring-1 ring-line" />
              </div>
            </div>
            <KeyValues rows={[["Micro (hover, press)", "150 ms"], ["UI (enter, fill)", "300–420 ms"], ["Drift (row changed)", "700 ms"], ["Easing", <span className="font-mono text-xs">cubic-bezier(.16,1,.3,1)</span>], ["Reduced motion", "All off"]]} />
          </div>
        </Panel>
      </div>
    </section>
  );
}

/* ── components ────────────────────────────────────── */

function Components({ toast, openConfirm }: { toast: (t: string, tone?: Toast["tone"]) => void; openConfirm: () => void }) {
  const [state, setState] = useState<"loading" | "empty" | "error">("loading");
  const statuses = Object.keys(STATUS);
  return (
    <section id="components" aria-labelledby="c-h" className="scroll-mt-20 space-y-6">
      <SectionHead id="c-h" eyebrow="2 · Components" title="The parts every page is built from" />

      <Panel title="Page header">
        <PageHeader eyebrow="Thandi's Kitchen · Arc testnet" title="Sales" sub="Quotes, invoices and pay links." actions={<><Button kind="primary" icon={Plus} onClick={() => toast("Preview only: no invoice was created.")}>New invoice</Button><Button onClick={() => toast("Preview only.")}>Export</Button></>} />
      </Panel>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Collection wallet" status={<Badge tone="ok">Live</Badge>} value={<Amount wei={usdc("0.412870")} tidy rate={ORG.rate} size="lg" />} hint="Customers pay in here" />
        <StatCard label="Owed to you" value={<Amount wei={usdc("0.912437")} tidy size="lg" />} hint="3 invoices" action={<a href="#components" className="inline-flex min-h-6 items-center font-semibold text-link">View</a>} />
        <StatCard label="Exact amount" value={<Amount wei={usdc("0.120437")} tag size="lg" />} hint="Reference digits dotted" />
        <StatCard label="Net to merchant" value={<Amount wei={usdc("0.118631")} rate={ORG.rate} size="lg" />} hint="After the 1.50% demo fee" />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Status pills" eyebrow="Words and an icon; colour only reinforces">
          <ul className="flex flex-wrap gap-2">{statuses.map((s) => <li key={s}><StatusPill s={s} /></li>)}</ul>
          <div className="mt-4 flex flex-wrap gap-2 border-t border-line pt-4">
            <TestnetBadge /><TestnetBadge compact /><SimBadge /><LiveDot state="live" text="Live · updated 4s ago" /><LiveDot state="paused" text="Live updates paused" />
          </div>
        </Panel>
        <Panel title="Buttons" eyebrow="Pills, 44 px tall (36 px small)">
          <div className="flex flex-wrap gap-2">
            <Button kind="primary" icon={Send} onClick={() => toast("Preview only: nothing was sent.")}>Send pay link</Button>
            <Button onClick={() => toast("Preview only.")}>Secondary</Button>
            <Button kind="ghost" onClick={() => toast("Preview only.")}>Ghost</Button>
            <Button kind="danger" icon={Trash2} onClick={openConfirm}>Delete rule…</Button>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button kind="primary" size="sm">Small</Button>
            <Button kind="primary" busy>Running close</Button>
            <Button disabled>Disabled</Button>
          </div>
        </Panel>
      </div>

      <Panel title="Data table" eyebrow="Exact amounts, right-aligned · a card per row on phones">
        <DataTable
          caption="Wallet transactions (sample)"
          rowKey={(r) => r.tx}
          rows={[
            { tx: "0xbb605b11cd76", when: "09:27", dir: "Received", amt: "0.093147", out: "matched", rule: "memo pi_00112; exact match" },
            { tx: "0x0115fb0990d89", when: "09:05", dir: "Spent", amt: "0.093147", out: "exception", rule: "duplicate payout of stl_00121" },
            { tx: "0xe949d7445abd", when: "08:57", dir: "Received", amt: "0.010000", out: "held", rule: "new sender over R 150: review" },
          ]}
          cols={[
            { label: "Transaction", primary: true, cell: (r) => <span className="font-mono text-xs">{r.tx.slice(0, 8)}…{r.tx.slice(-4)}</span> },
            { label: "Time", cell: (r) => r.when },
            { label: "Direction", cell: (r) => r.dir },
            { label: "Amount", num: true, cell: (r) => <Amount wei={usdc(r.amt)} size="sm" /> },
            { label: "Result", cell: (r) => <StatusPill s={r.out} /> },
            { label: "Rule applied", cell: (r) => <span className="text-xs text-fg-muted">{r.rule}</span> },
          ]}
        />
      </Panel>

      <Panel title="Stepper: the live payment tracker" eyebrow="Only steps the server reported light up">
        <Stepper stages={PIPELINE[0]!.stages} current={PIPELINE[0]!.current} since={PIPELINE[0]!.since} now={NOW} label="Steps for INV-0042 (sample)" />
      </Panel>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Form fields" eyebrow="Visible labels, hints and errors tied to the field">
          <form className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); toast("Preview only: the rule was not saved."); }}>
            <TextField label="Rule name" placeholder="e.g. Market stall takings" defaultValue="Market stall takings" />
            <SelectField label="Code to account" options={[{ value: "4100", label: "4100 Other income" }, { value: "4000", label: "4000 Sales" }]} />
            <TextField label="Min USDC" inputMode="decimal" defaultValue="0.01" hint="Up to 6 decimal places" className="text-right tabular-nums" />
            <TextField label="From wallet" defaultValue="0x91c2" error="That is not a full wallet address (0x and 40 characters)." className="font-mono" />
            <div className="sm:col-span-2"><CheckField label="Apply to receipts already in suspense" hint="2 receipts would move to 4100." defaultChecked /></div>
            <div className="sm:col-span-2"><CopyField label="Collection wallet" value={ORG.collectionWallet} mono /></div>
            <div className="flex justify-end sm:col-span-2"><Button kind="primary" type="submit">Save rule</Button></div>
          </form>
        </Panel>
        <Panel title="Empty, loading and error" action={
          <div role="group" aria-label="Show state" className="flex rounded-full border border-line-strong p-0.5">
            {(["loading", "empty", "error"] as const).map((s) => <button key={s} type="button" aria-pressed={state === s} onClick={() => setState(s)} className={`h-8 rounded-full px-3 text-xs font-semibold capitalize ${state === s ? "bg-action text-action-fg" : "text-fg-muted hover:text-fg"}`}>{s}</button>)}
          </div>
        }>
          <div className="min-h-48">
            {state === "loading" && <LoadingState text="Loading live payments…" />}
            {state === "empty" && <EmptyState icon={Inbox} title="No payments yet" text="Send a pay link from Sales. Each payment shows here as it moves through the steps." action={<Button kind="primary" size="sm" onClick={() => toast("Preview only.")}>Go to Sales</Button>} />}
            {state === "error" && <ErrorState title="The books could not be loaded" text="The server did not answer within 10 seconds. Nothing was changed." retry={() => setState("loading")} />}
          </div>
          <div className="mt-4 space-y-2 border-t border-line pt-4">
            <Notice tone="warn" title="Over the 1 USDC per-transfer cap">Pay in 3 parts, each ending in the same reference. The last part is exactly what is left.</Notice>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={() => toast("Daily close ran: balanced to the last unit.", "ok")}>Show success toast</Button>
              <Button size="sm" onClick={() => toast("Sync failed: the Arc RPC did not answer. Try again in a moment.", "bad")}>Show error toast</Button>
              <Button size="sm" kind="danger" onClick={openConfirm}>Open confirm dialog</Button>
            </div>
          </div>
        </Panel>
      </div>
    </section>
  );
}

const SectionHead = ({ id, eyebrow, title }: { id: string; eyebrow: string; title: ReactNode }) => (
  <div>
    <p className="text-eyebrow font-semibold uppercase text-link">{eyebrow}</p>
    <h2 id={id} className="mt-1 font-display text-title font-semibold">{title}</h2>
  </div>
);
