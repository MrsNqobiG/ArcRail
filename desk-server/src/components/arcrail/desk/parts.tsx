import {
  ArrowRight,
  Check,
  CircleDashed,
  Copy,
  ExternalLink,
  Fingerprint,
  FlaskConical,
  Layers,
  Link2,
  Loader2,
  PackageCheck,
  ScrollText,
  ShieldCheck,
  Wallet as WalletIcon,
  X,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import {
  OPERATORS,
  STAGES,
  clock,
  elapsed,
  hostOf,
  short,
  type ProviderPulse,
  type Pulse,
  type Settlement,
  type StageId,
  type StageLevel,
  type StageView,
  type Status,
} from "./model";

const STAGE_ICON: Record<StageId, LucideIcon> = {
  notice: ScrollText,
  screen: ShieldCheck,
  pin: Link2,
  funds: WalletIcon,
  simulate: FlaskConical,
  broadcast: Fingerprint,
  include: Layers,
  corroborate: PackageCheck,
};

const LEVEL_WORD: Record<StageLevel, string> = {
  wait: "Waiting",
  run: "In progress",
  ok: "Passed",
  fail: "Stopped",
};

export function CopyButton({
  value,
  label,
  onCopy,
  className,
}: {
  value: string;
  label: string;
  onCopy: (v: string, l: string) => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={() => onCopy(value, `${label} copied`)}
      aria-label={`Copy ${label.toLowerCase()}`}
      className={cn(
        "inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground",
        className,
      )}
    >
      <Copy className="h-4 w-4" aria-hidden="true" />
    </button>
  );
}

/** Four operators, each drawn from its own answer. Latency bars share one scale so they compare honestly. */
export function NetworkStrip({ pulse, status }: { pulse: Pulse | null; status: Status | null }) {
  const rows: ProviderPulse[] = pulse?.providers?.length
    ? pulse.providers
    : OPERATORS.map((provider) => ({ provider, ok: false, ms: 0, error: "reading" }));
  const slowest = Math.max(1, ...rows.filter((r) => r.ok).map((r) => r.ms));
  const live = rows.filter((r) => r.ok).length;
  const chain = status?.chain;
  return (
    <section
      aria-label="Arc testnet operators"
      className="rounded-2xl border border-border bg-card"
    >
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-b border-border px-4 py-3">
        <div className="flex items-center gap-2">
          <span
            className={cn(
              "h-2.5 w-2.5 rounded-full",
              live >= 2 ? "bg-primary desk-live" : "bg-destructive",
            )}
            aria-hidden="true"
          />
          <span className="text-sm font-medium">
            {pulse ? `${live} of ${rows.length} operators answering` : "Asking the operators"}
          </span>
        </div>
        <dl className="ml-auto flex flex-wrap items-center gap-x-5 gap-y-1 font-mono text-xs text-muted-foreground">
          <Stat k="chain" v={chain ? String(chain.chainId) : "…"} good={chain?.chainIdOk} />
          <Stat k="head" v={chain ? `#${chain.blockNumber}` : "…"} />
          <Stat k="age" v={chain ? `${chain.ageSeconds}s` : "…"} />
          <Stat k="base fee" v={chain?.baseFeeGwei ? `${chain.baseFeeGwei} gwei` : "…"} />
          <Stat k="spread" v={pulse?.spread !== undefined ? `${pulse.spread} blk` : "…"} />
        </dl>
      </div>
      <ul className="grid grid-cols-2 divide-border max-lg:[&>li:nth-child(-n+2)]:border-b max-lg:[&>li:nth-child(odd)]:border-r lg:grid-cols-4 lg:divide-x">
        {rows.map((row) => (
          <li key={row.provider} className="px-4 py-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">
                {row.provider}
              </span>
              <span
                className={cn(
                  "font-mono text-xs tabular-nums",
                  row.ok ? "text-primary" : "text-destructive",
                )}
              >
                {row.ok ? `${row.ms} ms` : "silent"}
              </span>
            </div>
            <div className="mt-1 font-mono text-sm tabular-nums">
              {row.ok && row.block ? `#${row.block}` : (row.error ?? "no answer").slice(0, 28)}
            </div>
            <div className="mt-2 h-1 overflow-hidden rounded-full bg-secondary" aria-hidden="true">
              <div
                className={cn(
                  "rail-bar h-full w-full",
                  row.ok ? "bg-primary/70" : "bg-destructive/50",
                )}
                style={{ transform: `scaleX(${row.ok ? Math.max(0.06, row.ms / slowest) : 0})` }}
              />
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Stat({ k, v, good }: { k: string; v: string; good?: boolean }) {
  return (
    <div className="flex items-baseline gap-1.5">
      <dt>{k}</dt>
      <dd className={cn("tabular-nums text-foreground", good && "text-primary")}>{v}</dd>
    </div>
  );
}

export type FlowPhase = "idle" | "checking" | "signed" | "included" | "settled" | "refused";

const PHASE_TEXT: Record<FlowPhase, string> = {
  idle: "Nothing sent",
  checking: "Running checks — unsigned",
  signed: "Signed and broadcast",
  included: "In a block — awaiting second source",
  settled: "Settled — two sources agree",
  refused: "Stopped — see the pipeline",
};

/** The two wallets and what is moving between them. Balances are chain reads; the amount is the server's own fact once a run starts. */
export function FlowStage({
  status,
  reverse,
  amount,
  phase,
  onCopy,
}: {
  status: Status | null;
  reverse: boolean;
  amount: string;
  phase: FlowPhase;
  onCopy: (v: string, l: string) => void;
}) {
  const moving = phase === "checking" || phase === "signed" || phase === "included";
  const tone =
    phase === "refused"
      ? "text-destructive"
      : phase === "idle"
        ? "text-muted-foreground"
        : "text-primary";
  return (
    <section
      aria-label="Transfer between the desk's two wallets"
      className="rounded-2xl border border-border bg-card p-4 sm:p-5"
    >
      <div className="grid items-stretch gap-3 md:grid-cols-[1fr_minmax(9rem,14rem)_1fr]">
        <WalletCard
          role="Desk wallet"
          tag={reverse ? "receives" : "sends"}
          wallet={status?.desk}
          emphasised={!reverse}
          onCopy={onCopy}
        />
        <div className="flex flex-col items-center justify-center gap-2 py-1" aria-live="polite">
          <span className="font-mono text-lg font-semibold tabular-nums">{amount || "0"}</span>
          <span className="text-xs uppercase tracking-widest text-muted-foreground">
            testnet USDC
          </span>
          <div
            className={cn("relative h-6 w-full max-md:hidden", reverse && "-scale-x-100")}
            aria-hidden="true"
          >
            <span
              className={cn(
                "absolute inset-x-0 top-1/2 h-px -translate-y-1/2",
                phase === "settled"
                  ? "bg-primary"
                  : phase === "refused"
                    ? "bg-destructive/60"
                    : "bg-border",
              )}
            />
            {moving && (
              <span className="flow-token absolute top-1/2 h-2.5 w-2.5 -translate-y-1/2 rounded-full bg-primary" />
            )}
            <ArrowRight
              className={cn("absolute right-0 top-1/2 h-4 w-4 -translate-y-1/2 bg-card", tone)}
            />
          </div>
          <span className={cn("text-center text-xs font-medium", tone)}>{PHASE_TEXT[phase]}</span>
        </div>
        <WalletCard
          role="Receiver wallet"
          tag={reverse ? "sends" : "receives"}
          wallet={status?.receiver}
          emphasised={reverse}
          onCopy={onCopy}
        />
      </div>
      <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
        Both wallets belong to this desk. Balances are read from Arc testnet, 18 decimals on chain,
        shown to 6. Testnet USDC has no value and cannot be redeemed.
      </p>
    </section>
  );
}

function WalletCard({
  role,
  tag,
  wallet,
  emphasised,
  onCopy,
}: {
  role: string;
  tag: string;
  wallet?: { address: string; balance: string };
  emphasised: boolean;
  onCopy: (v: string, l: string) => void;
}) {
  return (
    <div
      className={cn(
        "rounded-xl border bg-background p-4",
        emphasised ? "border-primary/40" : "border-border",
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">
          {role}
        </span>
        <span
          className={cn(
            "rounded-full px-2 py-0.5 text-xs",
            emphasised ? "bg-primary/15 text-primary" : "bg-secondary text-muted-foreground",
          )}
        >
          {tag}
        </span>
      </div>
      <div className="mt-2 font-mono text-2xl font-semibold tabular-nums tracking-tight sm:text-3xl">
        {wallet?.balance ?? "—"}
      </div>
      <div className="mt-2 flex items-center gap-1">
        <span
          className="min-w-0 truncate font-mono text-xs text-muted-foreground"
          title={wallet?.address}
        >
          {wallet ? short(wallet.address, 10, 8) : "reading…"}
        </span>
        {wallet && <CopyButton value={wallet.address} label={role} onCopy={onCopy} />}
      </div>
    </div>
  );
}

/** The eight server stages as a timeline. A row changes only when the server reports that stage. */
export function Pipeline({
  stages,
  busy,
  facts,
}: {
  stages: Record<StageId, StageView>;
  busy: boolean;
  facts: Record<string, string>;
}) {
  const passed = STAGES.filter((s) => stages[s.id].level === "ok").length;
  const failed = STAGES.some((s) => stages[s.id].level === "fail");
  const first = STAGES.map((s) => stages[s.id].startedAt).find(Boolean);
  const lastStamp = STAGES.map((s) => stages[s.id].updatedAt)
    .filter(Boolean)
    .at(-1);
  return (
    <section aria-label="Settlement pipeline" className="rounded-2xl border border-border bg-card">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3 sm:px-5">
        <div>
          <h2 className="text-base font-semibold tracking-tight">Pipeline</h2>
          <p className="text-xs text-muted-foreground">
            Written by the server, step by step. Nothing here is animated ahead of the facts.
          </p>
        </div>
        <div
          className="flex items-center gap-3 font-mono text-xs tabular-nums text-muted-foreground"
          aria-live="polite"
        >
          {first && lastStamp && <span>{elapsed(first, lastStamp)}</span>}
          <span
            className={cn(
              "rounded-full border px-2.5 py-1",
              failed
                ? "border-destructive/50 text-destructive"
                : passed === STAGES.length
                  ? "border-primary/50 text-primary"
                  : "border-border",
            )}
          >
            {busy ? "running" : failed ? "stopped" : passed === STAGES.length ? "complete" : "idle"}{" "}
            · {passed}/{STAGES.length}
          </span>
        </div>
      </header>
      <div className="h-0.5 bg-secondary" aria-hidden="true">
        <div
          className={cn("rail-bar h-full w-full", failed ? "bg-destructive" : "bg-primary")}
          style={{ transform: `scaleX(${passed / STAGES.length})` }}
        />
      </div>
      <ol className="px-4 py-2 sm:px-5">
        {STAGES.map((stage, index) => {
          const view = stages[stage.id];
          const Icon = STAGE_ICON[stage.id];
          const prev = index > 0 ? STAGES[index - 1] : undefined;
          const boundary = stage.signed && prev && !prev.signed;
          return (
            <li key={stage.id}>
              {boundary && (
                <div className="my-1 flex items-center gap-3 pl-12 text-xs uppercase tracking-widest text-warning">
                  <span className="h-px flex-1 bg-warning/40" />
                  key is used below this line
                  <span className="h-px flex-1 bg-warning/40" />
                </div>
              )}
              <div
                className={cn(
                  "stage-row grid grid-cols-[2.25rem_1fr] gap-3 rounded-xl px-1 py-2.5",
                  view.level === "run" && "bg-primary/5",
                )}
              >
                <div className="relative flex justify-center">
                  {index < STAGES.length - 1 && (
                    <span
                      className={cn(
                        "absolute top-9 -bottom-5 w-px",
                        view.level === "ok" ? "bg-primary/50" : "bg-border",
                      )}
                      aria-hidden="true"
                    />
                  )}
                  <span
                    className={cn(
                      "relative z-10 flex h-9 w-9 items-center justify-center rounded-full border bg-card",
                      view.level === "ok" && "border-primary/60 bg-primary/15 text-primary",
                      view.level === "fail" &&
                        "border-destructive/60 bg-destructive/15 text-destructive",
                      view.level === "run" && "border-primary text-primary",
                      view.level === "wait" && "border-border text-muted-foreground",
                    )}
                  >
                    {view.level === "ok" ? (
                      <Check className="h-4 w-4" />
                    ) : view.level === "fail" ? (
                      <X className="h-4 w-4" />
                    ) : view.level === "run" ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Icon className="h-4 w-4" />
                    )}
                  </span>
                </div>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                    <span className="font-mono text-xs text-muted-foreground">
                      {String(index + 1).padStart(2, "0")}
                    </span>
                    <h3
                      className={cn(
                        "text-sm font-semibold",
                        view.level === "wait" && "text-muted-foreground",
                      )}
                    >
                      {stage.label}
                    </h3>
                    <span
                      className={cn(
                        "text-xs",
                        view.level === "fail"
                          ? "text-destructive"
                          : view.level === "wait"
                            ? "text-muted-foreground"
                            : "text-primary",
                      )}
                    >
                      {LEVEL_WORD[view.level]}
                    </span>
                    {view.updatedAt && (
                      <span className="ml-auto font-mono text-xs tabular-nums text-muted-foreground">
                        {clock(view.updatedAt)}
                        {first ? ` · +${elapsed(first, view.updatedAt)}` : ""}
                      </span>
                    )}
                  </div>
                  <p
                    className={cn(
                      "mt-0.5 break-words text-sm leading-relaxed",
                      view.level === "wait"
                        ? "text-muted-foreground/80"
                        : view.level === "fail"
                          ? "text-foreground"
                          : "text-muted-foreground",
                    )}
                  >
                    {view.level !== "wait" && view.title !== stage.label && (
                      <span className="font-medium text-foreground">{view.title}. </span>
                    )}
                    {view.detail}
                  </p>
                  <StageFacts id={stage.id} facts={facts} live={view.level !== "wait"} />
                </div>
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

const FACTS_BY_STAGE: Partial<Record<StageId, { key: string; label: string }[]>> = {
  pin: [
    { key: "chainId", label: "eth_chainId" },
    { key: "rpc", label: "rpc" },
  ],
  funds: [{ key: "balance", label: "balance" }],
  simulate: [
    { key: "gas", label: "gas limit" },
    { key: "maxFee", label: "max fee (wei)" },
  ],
  broadcast: [{ key: "hash", label: "tx hash" }],
  include: [
    { key: "block", label: "block" },
    { key: "status", label: "receipt" },
    { key: "gasUsed", label: "gas used" },
  ],
  corroborate: [{ key: "witness", label: "second source" }],
};

function StageFacts({
  id,
  facts,
  live,
}: {
  id: StageId;
  facts: Record<string, string>;
  live: boolean;
}) {
  const rows = (FACTS_BY_STAGE[id] ?? []).filter((row) => live && facts[row.key]);
  if (rows.length === 0) return null;
  return (
    <dl className="mt-1.5 flex flex-wrap gap-1.5">
      {rows.map((row) => (
        <div
          key={row.key}
          className="flex max-w-full items-baseline gap-1.5 rounded-md border border-border bg-background px-2 py-1 font-mono text-xs"
        >
          <dt className="shrink-0 text-muted-foreground">{row.label}</dt>
          <dd className="min-w-0 break-all">
            {row.key === "rpc" || row.key === "witness" ? hostOf(facts[row.key]!) : facts[row.key]}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** The outcome of the last run. The headline is decided by the server's record, not by the browser. */
export function Receipt({
  last,
  onCopy,
  onProve,
}: {
  last: Settlement;
  onCopy: (v: string, l: string) => void;
  onProve: (hash: string) => void;
}) {
  const settled = last.corroborated === true && last.status === "success";
  const bad = last.status === "reverted" || last.status === "dropped";
  const headline = settled
    ? "Settled on Arc testnet"
    : bad
      ? `Transaction ${last.status}`
      : last.status === "success"
        ? "Included, not yet corroborated"
        : "Broadcast, awaiting inclusion";
  const sub = settled
    ? "Two independent sources returned the same receipt."
    : bad
      ? "The ledger was not updated."
      : "One source is not settlement. Run again to re-check the same hash — nothing new will be signed.";
  return (
    <section
      aria-label="Receipt"
      className={cn(
        "rounded-2xl border p-4 sm:p-5",
        settled
          ? "border-primary/50 bg-primary/10"
          : bad
            ? "border-destructive/50 bg-destructive/10"
            : "border-warning/50 bg-warning/10",
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span
            className={cn(
              "mt-0.5 flex h-9 w-9 items-center justify-center rounded-full",
              settled
                ? "bg-primary text-primary-foreground"
                : bad
                  ? "bg-destructive text-white"
                  : "bg-warning text-warning-foreground",
            )}
          >
            {settled ? (
              <Check className="h-5 w-5" />
            ) : bad ? (
              <X className="h-5 w-5" />
            ) : (
              <CircleDashed className="h-5 w-5" />
            )}
          </span>
          <div>
            <h2 className="text-lg font-semibold tracking-tight">{headline}</h2>
            <p className="text-sm text-muted-foreground">{sub}</p>
          </div>
        </div>
        <a
          href={last.explorerUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-border bg-card px-3 text-sm font-medium hover:bg-secondary"
        >
          View on explorer <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
        </a>
      </div>
      <div className="mt-4 flex items-center gap-1 rounded-lg border border-border bg-card px-3 py-2">
        <span className="shrink-0 text-xs text-muted-foreground">tx</span>
        <span className="min-w-0 break-all font-mono text-xs">{last.txHash}</span>
        <CopyButton value={last.txHash} label="Hash" onCopy={onCopy} className="ml-auto" />
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Cell k="Amount" v={`${last.amount} USDC`} />
        <Cell k="Block" v={last.blockNumber ?? "not included"} />
        <Cell k="Gas paid" v={last.gasUsdc ? `${last.gasUsdc} USDC` : "—"} />
        <Cell k="Sources" v={(last.providers ?? []).map(hostOf).join(", ") || "—"} small />
        <Cell k="From" v={short(last.from, 8, 6)} title={last.from} />
        <Cell k="To" v={short(last.to, 8, 6)} title={last.to} />
        <Cell k="Recorded" v={clock(last.at)} />
        <Cell k="Request id" v={short(last.id, 8, 4)} title={last.id} />
      </dl>
      <button
        type="button"
        className="mt-3 inline-flex min-h-10 items-center text-sm underline underline-offset-4"
        onClick={() => onProve(last.txHash)}
      >
        Re-read this hash from all five sources
      </button>
    </section>
  );
}

function Cell({
  k,
  v,
  title,
  small,
}: {
  k: string;
  v: ReactNode;
  title?: string;
  small?: boolean;
}) {
  return (
    <div className="rounded-lg border border-border bg-card px-3 py-2">
      <dt className="text-xs text-muted-foreground">{k}</dt>
      <dd
        title={title}
        className={cn("mt-0.5 break-words font-mono tabular-nums", small ? "text-xs" : "text-sm")}
      >
        {v}
      </dd>
    </div>
  );
}
