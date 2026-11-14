import { Check, Download, ExternalLink, Minus, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { short, type Check as ProofCheck } from "./stages";
import { Copy } from "./bits";

const OPERATORS = ["circle", "drpc", "blockdaemon", "quicknode"] as const;

interface Props {
  title: string;
  /** "settled" | "reverted" | "unproven" | "pending" */
  state: "settled" | "reverted" | "unproven" | "pending";
  hash: string;
  amount: string;
  block: string | null;
  final: boolean;
  checks: ProofCheck[];
  operators: string[];
  explorerUrl: string;
  note?: string;
}

const WORD = {
  settled: "Settled",
  reverted: "Reverted",
  unproven: "Not proven",
  pending: "Not in a block yet",
} as const;

/** The proof, as the desk recomputed it. Every tile is one check with its own result. */
export function Proof(p: Props) {
  return (
    <section aria-label={p.title} className="glass rounded-panel p-5 sm:p-7">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-sky">{p.title}</p>
          <h2
            className={cn(
              "mt-1 text-4xl font-semibold tracking-tight sm:text-5xl",
              p.state === "settled"
                ? "text-brand"
                : p.state === "pending"
                  ? "text-ink"
                  : "text-alert",
            )}
          >
            {WORD[p.state]}
            {p.state === "settled" && p.final && <span className="text-ember"> · final</span>}
          </h2>
          <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-sm text-mist">
            <span className="text-ink">{p.amount} USDC</span>
            {p.block && <span>block {p.block}</span>}
            <span className="inline-flex items-center gap-1">
              {short(p.hash, 10, 8)} <Copy value={p.hash} label="Transaction hash" />
            </span>
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <a
            href={p.explorerUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="glass glass-dusk inline-flex h-11 items-center gap-2 rounded-full px-4 text-sm font-medium"
          >
            Explorer <ExternalLink className="h-4 w-4" aria-hidden="true" />
          </a>
          {p.checks.length > 0 && (
            <a
              href={`/api/evidence/${p.hash}`}
              download
              className="glass glass-cobalt inline-flex h-11 items-center gap-2 rounded-full px-4 text-sm font-semibold text-white"
            >
              Evidence file <Download className="h-4 w-4" aria-hidden="true" />
            </a>
          )}
        </div>
      </div>

      {p.note && <p className="mt-4 text-sm leading-relaxed text-mist">{p.note}</p>}

      {p.checks.length > 0 && (
        <>
          <ul className="mt-5 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {p.checks.map((c) => {
              const soft = c.id === "final" && !c.ok;
              const Icon = c.ok ? Check : soft ? Minus : X;
              return (
                <li key={c.id} className="rounded-plate border border-border bg-void/40 p-3.5">
                  <div className="flex items-center gap-2.5">
                    <span
                      className={cn(
                        "flex h-7 w-7 shrink-0 items-center justify-center rounded-full",
                        c.ok
                          ? "bg-ember text-void"
                          : soft
                            ? "bg-twilight text-mist"
                            : "bg-alert text-void",
                      )}
                    >
                      <Icon className="h-4 w-4" strokeWidth={3} aria-hidden="true" />
                    </span>
                    <span className="font-semibold">{c.label}</span>
                    <span className="sr-only">
                      {c.ok ? "passed" : soft ? "not reported" : "failed"}
                    </span>
                  </div>
                  <p className="mt-2 text-[0.8125rem] leading-snug text-mist">{c.detail}</p>
                </li>
              );
            })}
          </ul>
          <div className="mt-4 flex flex-wrap items-center gap-2 text-xs text-haze">
            <span>Same block, according to</span>
            {OPERATORS.map((name) => {
              const yes = p.operators.includes(name);
              return (
                <span
                  key={name}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono",
                    yes ? "border-ember/60 text-ink" : "border-border text-haze line-through",
                  )}
                >
                  <span
                    className={cn("h-1.5 w-1.5 rounded-full", yes ? "bg-ember" : "bg-twilight")}
                  />
                  {name}
                </span>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}
