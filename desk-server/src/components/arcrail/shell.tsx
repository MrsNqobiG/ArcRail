"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Play } from "lucide-react";
import { Chip, Mono } from "./bits";
import { cn } from "@/lib/utils";
import { toast } from "sonner";

export type ViewId =
  | "overview"
  | "journey"
  | "settle"
  | "payments"
  | "ledger"
  | "recon"
  | "ops"
  | "lifecycle"
  | "gates"
  | "modules"
  | "verification"
  | "risks"
  | "facts";

const PRIMARY: { id: ViewId; label: string; hint: string }[] = [
  { id: "settle", label: "Desk", hint: "sign, broadcast, prove" },
  { id: "payments", label: "Payments", hint: "stage machine" },
  { id: "ledger", label: "Journal", hint: "debits equal credits" },
  { id: "recon", label: "Recon", hint: "three-way check" },
  { id: "ops", label: "Cases", hint: "decisions and audit" },
];

const LIBRARY: { id: ViewId; label: string }[] = [
  { id: "overview", label: "Brief" },
  { id: "journey", label: "Journeys" },
  { id: "lifecycle", label: "Lifecycle" },
  { id: "gates", label: "Gates" },
  { id: "modules", label: "Modules" },
  { id: "verification", label: "Checks" },
  { id: "risks", label: "Risks" },
  { id: "facts", label: "Arc facts" },
];

interface Meta {
  payments: number;
  settled: number;
  openCases: number;
  paused: boolean;
  pausedReason: string | null;
}
interface Pulse {
  ok: boolean;
  block?: string;
  spread?: string;
  providers: { provider: string; ok: boolean; block?: string; ms: number }[];
}

export function Shell({
  view,
  setView,
  onStartTour,
  children,
}: {
  view: ViewId;
  setView: (v: ViewId) => void;
  onStartTour: () => void;
  children: React.ReactNode;
}) {
  const [meta, setMeta] = useState<Meta | null>(null);
  const [pulse, setPulse] = useState<Pulse | null>(null);
  const [resetting, setResetting] = useState(false);
  const [library, setLibrary] = useState(LIBRARY.some((item) => item.id === view));

  const load = useCallback(async () => {
    try {
      const [metaRes, pulseRes] = await Promise.all([
        fetch("/api/meta"),
        fetch("/api/chain?pulse=1"),
      ]);
      if (metaRes.ok) setMeta(await metaRes.json());
      if (pulseRes.ok) setPulse(await pulseRes.json());
    } catch {
      /* server warming up */
    }
  }, []);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 5000);
    return () => clearInterval(t);
  }, [load]);

  useEffect(() => {
    if (LIBRARY.some((item) => item.id === view)) setLibrary(true);
  }, [view]);

  async function reset() {
    setResetting(true);
    try {
      const r = await fetch("/api/reset", { method: "POST" });
      if (r.ok) {
        toast.success("Rehearsal reset. Chain history was not touched.");
        await load();
      }
    } finally {
      setResetting(false);
    }
  }

  const live = pulse?.providers.filter((row) => row.ok).length ?? 0;

  return (
    <div className="flex min-h-screen w-full max-w-[100vw] flex-col overflow-x-clip bg-background text-foreground">
      <header className="sticky top-0 z-40 border-b border-border bg-background/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-[1240px] flex-wrap items-center gap-3 px-4 py-3">
          <button
            type="button"
            onClick={() => setView("settle")}
            className="flex items-center gap-3 text-left"
          >
            <span className="flex h-10 w-10 items-center justify-center rounded-lg border border-primary/40 bg-primary/10 text-primary">
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                aria-hidden="true"
              >
                <path d="M8 3v18M16 3v18" strokeLinecap="round" />
                <path d="M8 8h8M8 13h8M8 18h8" strokeLinecap="round" opacity="0.55" />
              </svg>
            </span>
            <span>
              <span className="block text-sm font-semibold leading-tight tracking-tight">
                ArcRail Desk
              </span>
              <Mono className="text-muted-foreground">Arc testnet · chain 5042002 · no value</Mono>
            </span>
          </button>

          <div className="ml-auto flex flex-wrap items-center gap-2">
            <span className="inline-flex min-h-11 items-center gap-2 rounded-full border border-border bg-card px-3 text-xs">
              <span className={cn("h-2 w-2 rounded-full bg-primary", pulse?.ok && "desk-live")} />
              <span className="font-mono">{pulse?.block ? `#${pulse.block}` : "reading"}</span>
              <span className="text-muted-foreground">{live}/4 nodes</span>
            </span>
            <Chip tone="rose">mainnet refused</Chip>
            {meta?.paused && <Chip tone="rose">rail paused</Chip>}
            {meta && meta.openCases > 0 && <Chip tone="amber">{meta.openCases} open</Chip>}
            <Button
              size="sm"
              onClick={onStartTour}
              className="h-11 gap-1.5 bg-primary px-3 text-xs font-semibold text-primary-foreground hover:opacity-90"
            >
              <Play className="h-3.5 w-3.5" /> Tour
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={reset}
              disabled={resetting}
              className="h-11 border-border text-xs"
            >
              {resetting ? "Resetting…" : "Reset rehearsal"}
            </Button>
          </div>
        </div>

        <div className="mx-auto flex max-w-[1240px] gap-1 overflow-x-auto px-4 pb-2">
          {PRIMARY.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setView(item.id)}
              className={cn(
                "min-h-11 shrink-0 rounded-lg px-3 text-left transition-colors",
                view === item.id
                  ? "bg-primary/15 text-primary ring-1 ring-primary/40"
                  : "text-muted-foreground hover:bg-secondary hover:text-foreground",
              )}
            >
              <span className="block text-sm font-medium">{item.label}</span>
              <span className="hidden text-xs text-muted-foreground sm:block">
                {view === item.id ? item.hint : ""}
              </span>
            </button>
          ))}
          <button
            type="button"
            onClick={() => setLibrary((open) => !open)}
            className={cn(
              "min-h-11 shrink-0 rounded-lg px-3 text-sm font-medium",
              library ? "bg-secondary text-foreground" : "text-muted-foreground hover:bg-secondary",
            )}
          >
            Library
          </button>
        </div>
        {library && (
          <div className="mx-auto flex max-w-[1240px] gap-1.5 overflow-x-auto px-4 pb-3">
            {LIBRARY.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setView(item.id)}
                className={cn(
                  "min-h-11 shrink-0 rounded-full border px-3 text-xs font-medium",
                  view === item.id
                    ? "border-primary/50 bg-primary/15 text-primary"
                    : "border-border text-muted-foreground",
                )}
              >
                {item.label}
              </button>
            ))}
          </div>
        )}
      </header>

      <main className="mx-auto w-full max-w-[1240px] flex-1 px-4 py-6">
        {view !== "settle" && (
          <p className="mb-4 rounded-lg border border-warning/40 bg-warning/10 px-3 py-3 text-sm leading-relaxed">
            Library and tour are a local rehearsal of a settlement design. They do not call a
            custodian, do not sign, and do not submit anything to Arc. Only Desk can broadcast, and
            only a capped testnet transfer between this desk’s own two wallets.
          </p>
        )}
        {children}
      </main>

      <footer className="mt-auto border-t border-border">
        <div className="mx-auto flex max-w-[1240px] flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3">
          <Mono className="text-muted-foreground">
            Own wallets only. A transfer is settled when two independent sources return the same
            receipt.
          </Mono>
          <Mono className="text-muted-foreground">
            Testnet USDC is not money, not legal tender, and not an NPS Act payment (SARB and FSCA,
            28 May 2026). Not an FSP. Not legal advice.
          </Mono>
        </div>
      </footer>
    </div>
  );
}
