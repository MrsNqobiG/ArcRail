import {
  Blocks,
  Check,
  CircleDashed,
  Copy,
  ExternalLink,
  Eye,
  Fingerprint,
  FlaskConical,
  KeyRound,
  Link2,
  Loader2,
  MonitorSmartphone,
  NotebookPen,
  ScrollText,
  Server,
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
  STAGE_FLOW,
  clock,
  elapsed,
  hostOf,
  short,
  type NodeId,
  type ProviderPulse,
  type Pulse,
  type Settlement,
  type StageId,
  type StageLevel,
  type StageView,
  type Status,
  type WireId,
} from "./model";

const STAGE_ICON: Record<StageId, LucideIcon> = {
  notice: ScrollText,
  screen: ShieldCheck,
  pin: Link2,
  funds: WalletIcon,
  simulate: FlaskConical,
  broadcast: Fingerprint,
  include: Blocks,
  corroborate: Eye,
};

const LEVEL_WORD: Record<StageLevel, string> = {
  wait: "Waiting",
  run: "Now",
  ok: "Passed",
  fail: "Stopped",
};

type CopyFn = (value: string, label: string) => void;

export function CopyButton({
  value,
  label,
  onCopy,
  className,
}: {
  value: string;
  label: string;
  onCopy: CopyFn;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={() => onCopy(value, `${label} copied`)}
      aria-label={`Copy ${label.toLowerCase()}`}
      className={cn(
        "inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-mist transition-colors hover:bg-twilight hover:text-ink",
        className,
      )}
    >
      <Copy className="h-4 w-4" aria-hidden="true" />
    </button>
  );
}

/** Four operators as four lights. Latency bars share one scale so they compare honestly. */
export function NetworkStrip({ pulse, status }: { pulse: Pulse | null; status: Status | null }) {
  const rows: ProviderPulse[] = pulse?.providers?.length
    ? pulse.providers
    : OPERATORS.map((provider) => ({ provider, ok: false, ms: 0, error: "reading" }));
  const slowest = Math.max(1, ...rows.filter((r) => r.ok).map((r) => r.ms));
  const chain = status?.chain;
  return (
    <section
      aria-label="Arc testnet operators"
      className="glass glass-void flex flex-wrap items-center gap-x-4 gap-y-2 rounded-plate px-4 py-2.5"
    >
      <ul className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {rows.map((row) => (
          <li
            key={row.provider}
            className="flex items-center gap-2"
            title={
              row.ok
                ? `${row.provider} · block ${row.block} · ${row.ms} ms`
                : `${row.provider} · ${row.error ?? "no answer"}`
            }
          >
            <span
              className={cn("h-2 w-2 rounded-full", row.ok ? "bg-ember desk-live" : "bg-alert")}
              aria-hidden="true"
            />
            <span className="text-xs font-medium capitalize text-ink">{row.provider}</span>
            <span className="h-1 w-10 overflow-hidden rounded-full bg-dusk" aria-hidden="true">
              <span
                className={cn("rail-bar block h-full w-full", row.ok ? "bg-brand" : "bg-alert/60")}
                style={{ transform: `scaleX(${row.ok ? Math.max(0.08, row.ms / slowest) : 0})` }}
              />
            </span>
            <span className="font-mono text-xs tabular-nums text-haze">
              {row.ok ? `${row.ms}ms` : "silent"}
            </span>
          </li>
        ))}
      </ul>
      <dl className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-xs text-haze">
        <Stat k="chain" v={chain ? String(chain.chainId) : "…"} good={chain?.chainIdOk} />
        <Stat k="block" v={chain ? `#${chain.blockNumber}` : "…"} />
        <Stat k="age" v={chain ? `${chain.ageSeconds}s` : "…"} />
        <Stat k="fee" v={chain?.baseFeeGwei ? `${chain.baseFeeGwei} gwei` : "…"} />
      </dl>
    </section>
  );
}

function Stat({ k, v, good }: { k: string; v: string; good?: boolean }) {
  return (
    <div className="flex items-baseline gap-1.5">
      <dt>{k}</dt>
      <dd className={cn("tabular-nums text-ink", good && "text-sky")}>{v}</dd>
    </div>
  );
}

export type FlowPhase = "idle" | "checking" | "signed" | "included" | "settled" | "refused";

const PHASE_TEXT: Record<FlowPhase, string> = {
  idle: "Ready",
  checking: "Checking · unsigned",
  signed: "Signed · on its way",
  included: "In a block · awaiting witness",
  settled: "Settled · two sources agree",
  refused: "Stopped",
};

/**
 * The corridor: sender, eight stations, receiver. A station lights only when the server
 * reports it, so the picture can never run ahead of the facts.
 */
export function Corridor({
  status,
  reverse,
  amount,
  phase,
  stages,
  focus,
  onFocus,
  facts,
  onCopy,
}: {
  status: Status | null;
  reverse: boolean;
  amount: string;
  phase: FlowPhase;
  stages: Record<StageId, StageView>;
  focus: StageId;
  onFocus: (id: StageId) => void;
  facts: Record<string, string>;
  onCopy: CopyFn;
}) {
  const passed = STAGES.filter((s) => stages[s.id].level === "ok").length;
  const first = STAGES.map((s) => stages[s.id].startedAt).find(Boolean);
  const view = stages[focus];
  const meta = STAGES.find((s) => s.id === focus)!;
  const FocusIcon = STAGE_ICON[focus];
  const sender = reverse ? status?.receiver : status?.desk;
  const recipient = reverse ? status?.desk : status?.receiver;
  return (
    <section aria-label="Transfer corridor" className="glass rounded-panel p-4 sm:p-6">
      <div className="grid items-center gap-4 lg:grid-cols-[13rem_minmax(0,1fr)_13rem]">
        <WalletCard
          role={reverse ? "Receiver" : "Desk"}
          tag="From"
          wallet={sender}
          onCopy={onCopy}
        />

        <div className="min-w-0">
          <div
            className="mb-3 flex flex-wrap items-baseline justify-center gap-x-3 gap-y-1 text-center"
            aria-live="polite"
          >
            <span className="font-display text-3xl font-semibold tabular-nums tracking-tight sm:text-4xl">
              {amount || "0"}
            </span>
            <span className="text-xs uppercase tracking-widest text-haze">testnet USDC</span>
            <span
              className={cn(
                "w-full text-sm font-medium",
                phase === "refused"
                  ? "text-alert"
                  : phase === "settled"
                    ? "text-ember"
                    : "text-sky",
              )}
            >
              {PHASE_TEXT[phase]}
            </span>
          </div>

          <div className="relative px-[1.125rem] sm:px-5">
            <div
              className="absolute inset-x-[1.125rem] top-[1.125rem] h-1 -translate-y-1/2 overflow-hidden rounded-full bg-dusk sm:inset-x-5 sm:top-5"
              aria-hidden="true"
            >
              <div
                className={"rail-bar bg-brand h-full w-full"}
                style={{ transform: `scaleX(${Math.max(0, passed - 1) / (STAGES.length - 1)})` }}
              />
            </div>
            <span
              className="absolute top-[1.125rem] z-10 -translate-x-1/2 -translate-y-[1.6rem] sm:top-5"
              style={{ left: `calc(1.125rem + (100% - 2.25rem) * ${4.5 / 7})` }}
              title="The signing key is first used after this point"
            >
              <KeyRound className="h-3.5 w-3.5 text-ember" aria-hidden="true" />
            </span>
            <ol className="relative -mx-[1.125rem] flex justify-between sm:-mx-5">
              {STAGES.map((stage, index) => {
                const level = stages[stage.id].level;
                const Icon = STAGE_ICON[stage.id];
                const chosen = focus === stage.id;
                return (
                  <li key={stage.id} className="flex w-9 flex-col items-center sm:w-10">
                    <button
                      type="button"
                      onClick={() => onFocus(stage.id)}
                      aria-pressed={chosen}
                      aria-label={`Stage ${index + 1}, ${stage.label}: ${LEVEL_WORD[level]}`}
                      className={cn(
                        "flex h-9 w-9 items-center justify-center rounded-full border transition-colors sm:h-10 sm:w-10",
                        level === "ok" && "station-lit border-ember bg-ember text-void",
                        level === "fail" && "border-alert bg-alert-bg text-alert",
                        level === "run" && "station-now border-sky bg-iris text-white",
                        level === "wait" && "border-border bg-night text-haze hover:text-ink",
                        chosen && "ring-2 ring-sky ring-offset-2 ring-offset-night",
                      )}
                    >
                      {level === "ok" ? (
                        <Check className="h-4 w-4" />
                      ) : level === "fail" ? (
                        <X className="h-4 w-4" />
                      ) : level === "run" ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Icon className="h-4 w-4" />
                      )}
                    </button>
                    <span
                      className={cn(
                        "mt-1.5 text-center text-[0.6875rem] leading-tight max-sm:hidden",
                        chosen ? "text-ink" : "text-haze",
                      )}
                    >
                      {STAGE_FLOW[stage.id].short}
                    </span>
                  </li>
                );
              })}
            </ol>
          </div>
        </div>

        <WalletCard
          role={reverse ? "Desk" : "Receiver"}
          tag="To"
          wallet={recipient}
          onCopy={onCopy}
          alignEnd
        />
      </div>

      <div
        className={cn(
          "mt-5 grid gap-3 rounded-plate border p-4 sm:grid-cols-[auto_minmax(0,1fr)_auto] sm:items-start",
          view.level === "fail" ? "border-alert/50 bg-alert-bg/60" : "border-border bg-void/50",
        )}
        aria-live="polite"
      >
        <span
          className={cn(
            "flex h-11 w-11 items-center justify-center rounded-full",
            view.level === "ok" && "bg-ember text-void",
            view.level === "fail" && "bg-alert text-void",
            view.level === "run" && "bg-iris text-white",
            view.level === "wait" && "bg-dusk text-mist",
          )}
        >
          <FocusIcon className="h-5 w-5" aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className="font-mono text-xs text-haze">
              {String(STAGES.findIndex((s) => s.id === focus) + 1).padStart(2, "0")}/
              {String(STAGES.length).padStart(2, "0")}
            </span>
            <h2 className="text-lg font-semibold tracking-tight">{meta.label}</h2>
            <span
              className={cn(
                "text-sm",
                view.level === "fail"
                  ? "text-alert"
                  : view.level === "ok"
                    ? "text-ember"
                    : view.level === "run"
                      ? "text-sky"
                      : "text-haze",
              )}
            >
              {LEVEL_WORD[view.level]}
            </span>
          </div>
          <p className="mt-0.5 break-words text-sm leading-relaxed text-mist">
            {view.level === "wait" ? (
              meta.blurb
            ) : (
              <>
                <span className="mr-1.5 rounded bg-dusk px-1.5 py-0.5 font-mono text-[0.6875rem] uppercase tracking-wider text-sky">
                  server
                </span>
                {view.detail}
              </>
            )}
          </p>
          <StageFacts id={focus} facts={facts} live={view.level !== "wait"} />
        </div>
        {view.updatedAt && (
          <span className="font-mono text-xs tabular-nums text-haze sm:text-right">
            {clock(view.updatedAt)}
            {first ? <span className="block">+{elapsed(first, view.updatedAt)}</span> : null}
          </span>
        )}
      </div>
    </section>
  );
}

function WalletCard({
  role,
  tag,
  wallet,
  onCopy,
  alignEnd,
}: {
  role: string;
  tag: string;
  wallet?: { address: string; balance: string };
  onCopy: CopyFn;
  alignEnd?: boolean;
}) {
  return (
    <div className={cn("glass glass-dusk rounded-plate p-4", alignEnd && "lg:text-right")}>
      <div className={cn("flex items-center gap-2", alignEnd && "lg:flex-row-reverse")}>
        <span className="flex h-8 w-8 items-center justify-center rounded-full bg-brand text-white">
          <WalletIcon className="h-4 w-4" aria-hidden="true" />
        </span>
        <span className="text-xs uppercase tracking-widest text-haze">{tag}</span>
        <span className="text-sm font-semibold">{role}</span>
      </div>
      <div className="mt-2 font-mono text-2xl font-semibold tabular-nums tracking-tight">
        {wallet?.balance ?? "—"}
      </div>
      <div className={cn("mt-1 flex items-center gap-1", alignEnd && "lg:justify-end")}>
        <span className="min-w-0 truncate font-mono text-xs text-haze" title={wallet?.address}>
          {wallet ? short(wallet.address, 8, 6) : "reading…"}
        </span>
        {wallet && <CopyButton value={wallet.address} label={`${role} address`} onCopy={onCopy} />}
      </div>
    </div>
  );
}

const FACTS_BY_STAGE: Partial<Record<StageId, { key: string; label: string }[]>> = {
  pin: [
    { key: "chainId", label: "eth_chainId" },
    { key: "rpc", label: "operator" },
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
    <dl className="mt-2 flex flex-wrap gap-1.5">
      {rows.map((row) => (
        <div
          key={row.key}
          className="flex max-w-full items-baseline gap-1.5 rounded-md border border-border bg-night px-2 py-1 font-mono text-xs"
        >
          <dt className="shrink-0 text-haze">{row.label}</dt>
          <dd className="min-w-0 break-all text-ink">
            {row.key === "rpc" || row.key === "witness" ? hostOf(facts[row.key]!) : facts[row.key]}
          </dd>
        </div>
      ))}
    </dl>
  );
}

const NODE_META: Record<NodeId, { label: string; sub: string; icon: LucideIcon }> = {
  browser: { label: "This screen", sub: "asks, never signs", icon: MonitorSmartphone },
  policy: { label: "Policy engine", sub: "rules and checks", icon: ShieldCheck },
  signer: { label: "Signer + key", sub: "key never leaves", icon: KeyRound },
  log: { label: "Settlement log", sub: "append-only", icon: NotebookPen },
  operator: { label: "Operator", sub: "broadcast node", icon: Server },
  witness: { label: "Second source", sub: "independent read", icon: Eye },
  chain: { label: "Arc testnet", sub: "chain 5042002", icon: Blocks },
};

/**
 * A map of the back end. The parts that act at the focused stage glow, and the wires between
 * them pulse, so the picture explains what the server is doing at that moment.
 */
export function BackendMap({
  focus,
  live,
  operator,
}: {
  focus: StageId;
  live: boolean;
  operator?: string;
}) {
  const flow = STAGE_FLOW[focus];
  const on = (id: NodeId) => flow.nodes.includes(id);
  const wire = (id: WireId) => flow.wires.includes(id);
  return (
    <section
      aria-label="How the back end handles this stage"
      className="glass rounded-panel p-4 sm:p-6"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-lg font-semibold tracking-tight">Behind the screen</h2>
        <span className="text-xs text-haze">
          {live ? "Following the server live" : "Tap a station above to explore"}
        </span>
      </div>

      <div className="mt-4 flex flex-col items-stretch gap-0 md:flex-row md:items-center">
        <Node id="browser" active={on("browser")} />
        <Wire active={wire("browser-server")} />
        <div className="rounded-plate border border-dashed border-sky/40 p-2.5 md:flex-[1.3]">
          <div className="mb-2 flex items-center gap-1.5 px-1 text-[0.6875rem] uppercase tracking-widest text-sky">
            <Server className="h-3.5 w-3.5" aria-hidden="true" /> Desk server
          </div>
          <div className="grid gap-2">
            <Node id="policy" active={on("policy")} compact />
            <Node id="signer" active={on("signer")} compact />
            <Node id="log" active={on("log")} compact />
          </div>
        </div>
        <Wire active={wire("server-operators")} />
        <div className="grid gap-2 md:flex-1">
          <Node id="operator" active={on("operator")} note={operator} />
          <Node id="witness" active={on("witness")} />
        </div>
        <Wire active={wire("operators-chain")} />
        <Node id="chain" active={on("chain")} />
      </div>

      <p
        className="mt-4 flex items-start gap-3 rounded-plate bg-void/50 p-3 text-sm leading-relaxed"
        aria-live="polite"
      >
        <span className="mt-0.5 shrink-0 rounded-full bg-brand px-2.5 py-0.5 text-xs font-semibold text-white">
          {flow.short}
        </span>
        <span className="text-mist">{flow.say}</span>
      </p>
    </section>
  );
}

function Node({
  id,
  active,
  compact,
  note,
}: {
  id: NodeId;
  active: boolean;
  compact?: boolean;
  note?: string;
}) {
  const meta = NODE_META[id];
  const Icon = meta.icon;
  return (
    <div
      className={cn(
        "flex items-center gap-2.5 rounded-plate border px-3 transition-colors md:flex-1",
        compact ? "py-2" : "py-3 md:flex-col md:items-start md:gap-2",
        active ? "node-active border-sky bg-iris/40" : "border-border bg-night/70 opacity-60",
      )}
    >
      <span
        className={cn(
          "flex h-8 w-8 shrink-0 items-center justify-center rounded-full",
          active ? "bg-brand text-white" : "bg-dusk text-haze",
        )}
      >
        <Icon className="h-4 w-4" aria-hidden="true" />
      </span>
      <span className="min-w-0">
        <span className="block text-sm font-semibold leading-tight">{meta.label}</span>
        <span className="block truncate text-xs text-haze">{note ? hostOf(note) : meta.sub}</span>
      </span>
    </div>
  );
}

function Wire({ active }: { active: boolean }) {
  return (
    <span
      aria-hidden="true"
      className="flex items-center justify-center py-0.5 md:w-8 md:shrink-0 md:px-0.5 lg:w-12"
    >
      <span
        className={cn(
          "block h-5 w-0.5 rounded-full md:h-0.5 md:w-full",
          active ? "desk-live bg-sky" : "bg-dusk",
        )}
      />
    </span>
  );
}

/** The outcome of the last run. The headline is decided by the server's record, not by the browser. */
export function Receipt({
  last,
  onCopy,
  onProve,
}: {
  last: Settlement;
  onCopy: CopyFn;
  onProve: (hash: string) => void;
}) {
  const settled = last.corroborated === true && last.status === "success";
  const bad = last.status === "reverted" || last.status === "dropped";
  const headline = settled
    ? "Settled on Arc testnet"
    : bad
      ? `Transaction ${last.status}`
      : last.status === "success"
        ? "Included, awaiting a second source"
        : "Broadcast, awaiting a block";
  return (
    <section
      aria-label="Receipt"
      className={cn(
        "glass rounded-panel p-4 sm:p-6",
        settled ? "glass-rail" : bad ? "glass-alert" : "glass-volt",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span
            className={cn(
              "flex h-11 w-11 items-center justify-center rounded-full",
              settled
                ? "station-lit bg-ember text-void"
                : bad
                  ? "bg-alert text-void"
                  : "bg-iris text-white",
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
            <h2 className="text-xl font-semibold tracking-tight">{headline}</h2>
            <p className="text-sm text-mist">
              {settled
                ? "Two independent sources returned the same receipt."
                : bad
                  ? "The ledger was not updated."
                  : "Run again to re-check this hash. Nothing new is signed."}
            </p>
          </div>
        </div>
        <a
          href={last.explorerUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="glass glass-cobalt inline-flex h-11 items-center gap-1.5 rounded-full px-4 text-sm font-semibold text-white"
        >
          Open on explorer <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
        </a>
      </div>
      <div className="mt-4 flex items-center gap-1 rounded-plate border border-border bg-void/60 px-3 py-2">
        <span className="shrink-0 text-xs text-haze">tx</span>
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
        className="mt-3 inline-flex min-h-10 items-center text-sm text-sky underline underline-offset-4"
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
    <div className="rounded-plate border border-border bg-void/50 px-3 py-2">
      <dt className="text-xs text-haze">{k}</dt>
      <dd
        title={title}
        className={cn("mt-0.5 break-words font-mono tabular-nums", small ? "text-xs" : "text-sm")}
      >
        {v}
      </dd>
    </div>
  );
}
