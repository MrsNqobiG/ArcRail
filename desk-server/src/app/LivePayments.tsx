/** Live payments: every payment's stage and status, refreshed every few seconds while the page is visible. */
import { useCallback, useEffect, useRef, useState } from "react";
import { Card, Empty } from "./ui";
import { api, get, useBooks } from "./client";
import { EXPLORER, short } from "./format";
import { fmtZar } from "@/lib/poc/fiat/fx";
import { fmtExact } from "@/lib/poc/money";
import type { PipelineRow, Stage } from "@/lib/poc/pipeline";

const FAST_MS = 3000, SLOW_MS = 15000, IDLE_MS = 2 * 60 * 1000;

function ago(iso: string | undefined, now: number): string {
  if (!iso) return "";
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} h` : `${Math.round(h / 24)} d`;
}

/** Poll the tracker only while the tab is visible; slow down after two quiet minutes; reload the books on any change. */
function usePipeline() {
  const { reload } = useBooks();
  const [rows, setRows] = useState<PipelineRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [at, setAt] = useState<number | null>(null);
  const [changed, setChanged] = useState<Set<string>>(new Set());
  const sig = useRef(new Map<string, string>());
  const lastChange = useRef(Date.now());

  const tick = useCallback(async () => {
    try {
      const r = await get<{ rows: PipelineRow[] }>("pipeline");
      const next = new Map(r.rows.map((x) => [x.id, `${x.current}|${x.status}|${x.flags.map((f) => f.kind).join(",")}`]));
      const moved = new Set([...next].filter(([id, s]) => sig.current.size > 0 && sig.current.get(id) !== s).map(([id]) => id));
      sig.current = next;
      setRows(r.rows); setError(null); setAt(Date.now());
      if (moved.size) { lastChange.current = Date.now(); setChanged(moved); void reload(); setTimeout(() => setChanged(new Set()), 2500); }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load live payments");
    }
  }, [reload]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const loop = async () => {
      if (stopped) return;
      if (document.visibilityState === "visible") await tick();
      const quiet = Date.now() - lastChange.current > IDLE_MS;
      timer = setTimeout(loop, quiet ? SLOW_MS : FAST_MS);
    };
    const onVis = () => { if (document.visibilityState === "visible") { clearTimeout(timer); lastChange.current = Date.now(); void loop(); } };
    void loop();
    document.addEventListener("visibilitychange", onVis);
    return () => { stopped = true; clearTimeout(timer); document.removeEventListener("visibilitychange", onVis); };
  }, [tick]);

  return { rows, error, at, changed, retry: tick };
}

function Step({ s, current }: { s: Stage; current: boolean }) {
  const mark = s.done ? "✓" : current ? "●" : "○";
  const tone = s.done ? "border-emerald-600 bg-emerald-50 text-emerald-800" : current ? "border-sky-600 bg-sky-50 text-sky-800" : "border-slate-200 text-slate-400";
  return (
    <li className={`flex min-w-0 items-start gap-1.5 rounded border px-2 py-1 text-xs ${tone}`} aria-current={current ? "step" : undefined}>
      <span aria-hidden="true" className="font-semibold">{mark}</span>
      <span className="min-w-0">
        <span className="font-medium">{s.label}</span>
        <span className="sr-only">{s.done ? " (done)" : current ? " (current step)" : " (not yet)"}</span>
        {s.note && <span className="block break-words text-[11px] opacity-80">{s.note}</span>}
        {s.tx && <a className="block font-mono text-[11px] text-sky-700 underline" href={`${EXPLORER}/tx/${s.tx}`} target="_blank" rel="noopener noreferrer">{short(s.tx)}</a>}
      </span>
    </li>
  );
}

const FLAG_TONE: Record<string, string> = {
  exception: "text-rose-800", blocked: "text-rose-800", held: "text-amber-800", payout_queued: "text-amber-800", refund_due: "text-amber-800",
  partly_paid: "text-sky-800", rand_payout: "text-sky-800", no_payout: "text-amber-800", payout_sending: "text-sky-800", expired: "text-slate-500", refunded_duplicate: "text-emerald-800", resolved: "text-slate-500",
};

export function LivePayments() {
  const { rows, error, at, changed, retry } = usePipeline();
  const { run, busy } = useBooks();
  const [now, setNow] = useState(Date.now());
  const [all, setAll] = useState(false);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);

  const live = <span className="flex items-center gap-1.5 text-xs text-slate-600" role="status" aria-live="polite">
    <span aria-hidden="true" className={`inline-block h-2 w-2 rounded-full ${error ? "bg-rose-500" : "bg-emerald-500 motion-safe:animate-pulse"}`} />
    {error ? "Live updates paused" : at ? `Live · updated ${ago(new Date(at).toISOString(), now)} ago` : "Connecting…"}
  </span>;

  if (!rows) return <Card title="Live payments" action={live}>{error
    ? <p className="text-sm text-rose-800">{error} <button className="ml-2 underline" onClick={() => void retry()}>Try again</button></p>
    : <p className="text-sm text-slate-500">Loading live payments…</p>}</Card>;

  const inProgress = rows.filter((r) => r.inProgress);
  const shown = all ? rows : [...inProgress, ...rows.filter((r) => !r.inProgress).slice(0, Math.max(0, 6 - inProgress.length))];
  return (
    <Card title={<span>Live payments <span className="font-normal text-slate-500">· {inProgress.length} in progress</span></span>} action={live}>
      {error && <p className="mb-2 text-xs text-rose-800">{error} <button className="underline" onClick={() => void retry()}>Try again</button></p>}
      {shown.length === 0 ? <Empty text="No payments yet. Send a pay link from Sales; each payment shows here as it moves through the steps." /> : (
        <ul className="space-y-3">
          {shown.map((r) => (
            <li key={r.id} className={`rounded-lg border p-3 transition-colors ${changed.has(r.id) ? "border-sky-400 bg-sky-50 motion-reduce:transition-none" : "border-slate-200"}`}>
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <div className="min-w-0">
                  <span className="font-medium text-slate-900">{r.title}</span>
                  <span className="ml-2 text-xs text-slate-500">{r.kind === "request" ? "payment request" : r.kind === "bill" ? "bill payment" : r.kind === "rand" ? "rand payment · SIMULATION, no real rand moves" : "transfer"}</span>
                </div>
                <span className="tabular-nums text-sm text-slate-800">{r.kind === "rand" && r.amountZarCents ? `${fmtZar(r.amountZarCents)} (simulated)` : `${fmtExact(r.amount)} USDC`}</span>
              </div>
              <p className="mt-1 text-sm">
                <span className="font-medium text-slate-900">{r.status}</span>
                {r.current !== "done" && r.since && <span className="text-slate-500"> · {ago(r.since, now)} in this step</span>}
              </p>
              <ol className="mt-2 grid grid-cols-1 gap-1.5 sm:grid-cols-3 lg:grid-cols-6" aria-label={`Steps for ${r.title}`}>
                {r.stages.map((s) => <Step key={s.key} s={s} current={r.current === s.key} />)}
              </ol>
              {r.flags.length > 0 && <ul className="mt-2 space-y-0.5">{r.flags.map((f, n) => (
                <li key={n} className={`text-xs ${FLAG_TONE[f.kind] ?? "text-slate-600"}`}>
                  <span className="font-medium">{f.kind.replace(/_/g, " ")}:</span> {f.text}
                  {f.tx && <a className="ml-1 font-mono text-sky-700 underline" href={`${EXPLORER}/tx/${f.tx}`} target="_blank" rel="noopener noreferrer">{short(f.tx)}</a>}
                  {f.kind === "no_payout" && f.tx && <button type="button" disabled={!!busy} className="ml-2 rounded border border-slate-300 bg-white px-1.5 py-0.5 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50" onClick={() => void run("Queue missed payout", () => api("settle.backfill", { receiptTx: f.tx })).then(() => retry())}>Queue missed payout</button>}
                </li>
              ))}</ul>}
            </li>
          ))}
        </ul>
      )}
      {rows.length > shown.length || all ? <button className="mt-3 text-xs text-sky-700 underline" onClick={() => setAll(!all)}>{all ? "Show in-progress and latest only" : `Show all ${rows.length} payments`}</button> : null}
    </Card>
  );
}
