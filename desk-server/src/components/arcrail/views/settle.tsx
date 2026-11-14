import { ChevronDown, ExternalLink, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { Chip, Panel } from "../bits";
import {
  applyStep,
  clock,
  emptyStages,
  foldFacts,
  readNdjson,
  short,
  stepKey,
  type Preview,
  type Proof,
  type Pulse,
  type Settlement,
  type StageId,
  type StageView,
  type Status,
  type TraceStep,
} from "../desk/model";
import {
  CopyButton,
  FlowStage,
  NetworkStrip,
  Pipeline,
  Receipt,
  type FlowPhase,
} from "../desk/parts";

const ACK_KEY = "arcrail-testnet-ack";
const PRESETS = ["0.000001", "0.001", "0.01", "0.1"] as const;
const POLL_MS = 4000;

const JSON_HEADERS = { "content-type": "application/json" } as const;

export function SettleView({ paymentId }: { paymentId?: string | null }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [pulse, setPulse] = useState<Pulse | null>(null);
  const [offline, setOffline] = useState(false);
  const [amount, setAmount] = useState("0.001");
  const [payId, setPayId] = useState(paymentId ?? "");
  const [busy, setBusy] = useState(false);
  const [reverse, setReverse] = useState(false);
  const [trace, setTrace] = useState<TraceStep[]>([]);
  const [stages, setStages] = useState<Record<StageId, StageView>>(emptyStages);
  const [last, setLast] = useState<Settlement | null>(null);
  const [outcome, setOutcome] = useState<{ ok: boolean; text: string } | null>(null);
  const [proof, setProof] = useState<Proof | null>(null);
  const [proving, setProving] = useState(false);
  const [lookup, setLookup] = useState("");
  const [ack, setAck] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const requestRef = useRef("");
  const intentRef = useRef("");
  const seenRef = useRef(new Set<string>());
  const fundedRef = useRef(false);
  const busyRef = useRef(false);

  const load = useCallback(async (fresh = false) => {
    try {
      const [treasury, chain] = await Promise.all([
        fetch(fresh ? "/api/treasury?fresh=1" : "/api/treasury"),
        fetch("/api/chain?pulse=1"),
      ]);
      if (!treasury.ok) throw new Error(`treasury ${treasury.status}`);
      setStatus((await treasury.json()) as Status);
      if (chain.ok) setPulse((await chain.json()) as Pulse);
      setOffline(false);
    } catch {
      setOffline(true);
    }
  }, []);

  const prove = useCallback(async (hash: string, ours: boolean) => {
    const clean = hash.trim();
    if (!clean) return;
    setProving(true);
    setLookup(clean);
    try {
      const r = await fetch(`/api/chain?tx=${encodeURIComponent(clean)}`);
      const j = (await r.json()) as { tx?: Proof; error?: string };
      if (!j.tx) {
        toast.error(j.error ?? "The chain probe failed");
        return;
      }
      setProof({ ...j.tx, ours });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Probe failed");
    } finally {
      setProving(false);
    }
  }, []);

  useEffect(() => {
    setAck(window.sessionStorage.getItem(ACK_KEY) === "yes");
    void load(true);
    // While a transfer is running the stream is the source of truth; do not compete with it for the RPCs.
    const timer = setInterval(() => {
      if (!busyRef.current && document.visibilityState === "visible") void load(!fundedRef.current);
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [load]);

  const receiver = status?.receiver.address;
  const deskBalance = status?.desk.balance;
  useEffect(() => {
    if (!receiver || !amount.trim()) {
      setPreview(null);
      return;
    }
    const ctl = new AbortController();
    const handle = setTimeout(() => {
      fetch("/api/treasury/preview", {
        method: "POST",
        headers: JSON_HEADERS,
        body: JSON.stringify({ to: receiver, amount: amount.trim() }),
        signal: ctl.signal,
      })
        .then((r) => r.json())
        .then((j: Preview) => setPreview(j))
        .catch(() => undefined);
    }, 300);
    return () => {
      clearTimeout(handle);
      ctl.abort();
    };
  }, [receiver, amount, deskBalance]);

  function confirmAck(next: boolean) {
    setAck(next);
    if (next) window.sessionStorage.setItem(ACK_KEY, "yes");
    else window.sessionStorage.removeItem(ACK_KEY);
  }

  const copy = useCallback(async (text: string, label = "Copied") => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(label);
    } catch {
      toast.error("Could not copy");
    }
  }, []);

  /** One id per distinct intent, so a double click or a retry re-checks the same hash instead of signing again. */
  function requestIdFor(intent: string) {
    if (intentRef.current !== intent || !requestRef.current) {
      intentRef.current = intent;
      requestRef.current = crypto.randomUUID();
    }
    return requestRef.current;
  }

  function pushStep(step: TraceStep) {
    const key = stepKey(step);
    if (seenRef.current.has(key)) return;
    seenRef.current.add(key);
    setTrace((prev) => [...prev, step]);
    setStages((prev) => applyStep(prev, step));
  }

  async function provePublic() {
    setProving(true);
    try {
      const r = await fetch("/api/chain?sample=1");
      const j = (await r.json()) as { tx?: Proof; error?: string };
      if (!j.tx) {
        toast.error(j.error ?? "No recent transfer in the last forty blocks");
        return;
      }
      setLookup(j.tx.hash);
      setProof({ ...j.tx, ours: false });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Probe failed");
    } finally {
      setProving(false);
    }
  }

  async function syncJob(requestId: string) {
    try {
      const r = await fetch(`/api/treasury/jobs/${encodeURIComponent(requestId)}`);
      if (!r.ok) return;
      const j = (await r.json()) as { steps?: TraceStep[] };
      for (const step of j.steps ?? []) pushStep(step);
    } catch {
      /* the stream is the primary path */
    }
  }

  async function run(
    url: string,
    body: { requestId: string } & Record<string, unknown>,
    isSweep: boolean,
  ) {
    busyRef.current = true;
    setBusy(true);
    setReverse(isSweep);
    setProof(null);
    setLast(null);
    setOutcome(null);
    setTrace([]);
    seenRef.current = new Set();
    setStages(emptyStages());
    // A proxy can buffer the stream. The job endpoint returns the same server steps, so the pipeline still moves.
    const poller = setInterval(() => void syncJob(body.requestId), 400);
    try {
      const r = await fetch(url, {
        method: "POST",
        headers: { ...JSON_HEADERS, accept: "application/x-ndjson" },
        body: JSON.stringify(body),
      });
      const done = await readNdjson(r, pushStep);
      clearInterval(poller);
      await syncJob(body.requestId);
      for (const step of done.trace ?? []) pushStep(step);
      if (done.settlement) setLast(done.settlement);
      if (done.ok && done.settlement?.corroborated) {
        requestRef.current = "";
        setOutcome({
          ok: true,
          text: done.replay
            ? "Already on chain. No second signature was made."
            : `Settled in block ${done.settlement.blockNumber}.`,
        });
        toast.success(
          done.replay
            ? "Already on chain — no second signature"
            : `Settled · block ${done.settlement.blockNumber}`,
        );
        await prove(done.settlement.txHash, true);
      } else if (done.settlement?.txHash) {
        setOutcome({ ok: false, text: done.error ?? "Broadcast is on one source. Not settled." });
        toast.message(done.error ?? "Broadcast is on one source. Not settled.");
        await prove(done.settlement.txHash, true);
      } else {
        setOutcome({
          ok: false,
          text: done.error ?? "Refused before a signature. No transaction exists.",
        });
        toast.error(done.error ?? "Refused before a signature");
      }
    } catch (e) {
      const text = e instanceof Error ? e.message : "Network error";
      setOutcome({
        ok: false,
        text: `Lost contact with the desk server: ${text}. If a hash was shown, run again to re-check it — nothing new will be signed.`,
      });
      toast.error(text);
    } finally {
      clearInterval(poller);
      busyRef.current = false;
      setBusy(false);
      await load(true);
    }
  }

  function send() {
    if (!ack || !status) return;
    const value = amount.trim();
    const requestId = requestIdFor(
      `send|${status.receiver.address.toLowerCase()}|${value}|${payId.trim()}`,
    );
    void run(
      "/api/treasury/send?stream=1",
      {
        to: status.receiver.address,
        amount: value,
        paymentId: payId.trim() || undefined,
        requestId,
        ack: true,
      },
      false,
    );
  }

  function sweep() {
    if (!ack || !status) return;
    void run("/api/treasury/sweep?stream=1", { ack: true, requestId: crypto.randomUUID() }, true);
  }

  const funded = status?.desk.funded === true;
  fundedRef.current = funded;
  const facts = foldFacts(trace);
  const failed = Object.values(stages).some((s) => s.level === "fail");
  const phase: FlowPhase =
    last?.corroborated && last.status === "success"
      ? "settled"
      : failed
        ? "refused"
        : facts.block
          ? "included"
          : facts.hash
            ? "signed"
            : busy
              ? "checking"
              : "idle";
  const hourMax = Number(status?.caps.perHour ?? 5);
  const hourSpent = Number(status?.caps.spentThisHour ?? 0);
  const hourRatio = hourMax > 0 ? Math.min(1, hourSpent / hourMax) : 0;
  const canRun = !busy && ack && status !== null && !offline;

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="max-w-2xl">
          <p className="font-mono text-xs tracking-wide text-primary">
            Arc testnet · chain 5042002 · no monetary value
          </p>
          <h1 className="mt-1.5 text-2xl font-semibold tracking-tight sm:text-3xl">
            Watch one transfer reach the chain
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
            Every stage below is reported by the server as it happens. A hash appears only after a
            node accepts the signed transaction, and “settled” means two independent sources
            returned the same receipt.
          </p>
        </div>
        <Button
          variant="outline"
          className="h-10 gap-2"
          onClick={() => void load(true)}
          disabled={busy}
        >
          <RefreshCw className="h-4 w-4" aria-hidden="true" /> Refresh
        </Button>
      </header>

      {offline && (
        <p
          role="alert"
          className="rounded-xl border border-destructive/50 bg-destructive/10 px-4 py-3 text-sm"
        >
          The desk server is not answering. Figures on this page may be stale. Nothing can be signed
          until it returns.
        </p>
      )}
      {status?.error && !offline && (
        <p
          role="alert"
          className="rounded-xl border border-warning/50 bg-warning/10 px-4 py-3 text-sm"
        >
          Arc testnet could not be read: {status.error}
        </p>
      )}

      <NetworkStrip pulse={pulse} status={status} />

      {status && !funded && (
        <FundGuide address={status.desk.address} faucet={status.faucet} onCopy={copy} />
      )}

      <FlowStage
        status={status}
        reverse={reverse}
        amount={facts.amount ?? amount}
        phase={phase}
        onCopy={copy}
      />

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="space-y-4">
          {outcome && !last && (
            <p
              role="status"
              className={cn(
                "rounded-2xl border px-4 py-3 text-sm leading-relaxed",
                outcome.ok
                  ? "border-primary/50 bg-primary/10"
                  : "border-destructive/50 bg-destructive/10",
              )}
            >
              <span className="font-semibold">{outcome.ok ? "Done. " : "Stopped. "}</span>
              {outcome.text}
            </p>
          )}
          {last?.txHash && (
            <Receipt last={last} onCopy={copy} onProve={(hash) => void prove(hash, true)} />
          )}
          <Pipeline stages={stages} busy={busy} facts={facts} />
          <RawTrace trace={trace} />
        </div>

        <aside className="space-y-4 lg:sticky lg:top-36">
          <Panel title="Transfer">
            <label
              className="block text-xs font-medium text-muted-foreground"
              htmlFor="desk-amount"
            >
              Amount in testnet USDC · max {status?.caps.perTx ?? "1.000000"}
            </label>
            <Input
              id="desk-amount"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="mt-1 h-11 font-mono text-base"
              inputMode="decimal"
              autoComplete="off"
              disabled={busy}
            />
            <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Amount presets">
              {PRESETS.map((p) => (
                <button
                  key={p}
                  type="button"
                  disabled={busy}
                  onClick={() => setAmount(p)}
                  aria-pressed={amount === p}
                  className={cn(
                    "min-h-9 rounded-full border px-3 font-mono text-xs transition-colors",
                    amount === p
                      ? "border-primary/50 bg-primary/15 text-primary"
                      : "border-border text-muted-foreground hover:text-foreground",
                  )}
                >
                  {p}
                </button>
              ))}
            </div>

            <div className="mt-3 rounded-lg border border-border bg-background px-3 py-2">
              <div className="text-xs text-muted-foreground">
                Recipient · locked to the receiver wallet
              </div>
              <div className="mt-0.5 break-all font-mono text-xs">
                {status?.receiver.address ?? "reading…"}
              </div>
            </div>

            <div className="mt-3">
              <div className="flex justify-between text-xs text-muted-foreground">
                <span>Hourly cap</span>
                <span className="font-mono tabular-nums">
                  {status?.caps.spentThisHour ?? "0"} / {status?.caps.perHour ?? "5"}
                </span>
              </div>
              <div
                className="mt-1 h-1.5 overflow-hidden rounded-full bg-secondary"
                aria-hidden="true"
              >
                <div
                  className="rail-bar h-full w-full bg-primary"
                  style={{ transform: `scaleX(${hourRatio})` }}
                />
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                {status?.caps.gasReserve ?? "0.002"} is always held back for gas.
              </p>
            </div>

            {preview && (
              <p
                role="status"
                className={cn(
                  "mt-3 rounded-lg border px-3 py-2 text-xs leading-relaxed",
                  preview.ok ? "border-primary/30 text-primary" : "border-warning/40 text-warning",
                )}
              >
                <span className="font-semibold">
                  {preview.ok ? "Dry run passes. " : "Would be refused. "}
                </span>
                {preview.detail}
              </p>
            )}

            <label className="mt-3 flex cursor-pointer items-start gap-3 text-sm leading-relaxed">
              <input
                type="checkbox"
                className="mt-1 h-4 w-4 accent-[var(--primary)]"
                checked={ack}
                onChange={(e) => confirmAck(e.target.checked)}
              />
              <span>
                I understand this moves only valueless Arc testnet USDC between this desk’s own two
                wallets. It is not a payment, a financial service, or advice.
              </span>
            </label>

            <Button
              disabled={!canRun}
              onClick={send}
              className="mt-3 h-12 w-full text-base font-semibold"
            >
              {busy ? "Running…" : funded ? "Sign and broadcast" : "Run the checks"}
            </Button>
            <Button
              variant="outline"
              disabled={!canRun}
              onClick={sweep}
              className="mt-2 h-10 w-full"
            >
              Sweep receiver back to desk
            </Button>
            <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
              {!ack
                ? "Tick the confirmation to enable signing."
                : funded
                  ? "The same request is never signed twice. Keys stay on the server."
                  : "With an empty desk the run stops at the balance check and no hash is created."}
            </p>

            <details className="mt-3 text-xs text-muted-foreground">
              <summary className="cursor-pointer select-none py-1">
                Link to a rehearsal payment (optional)
              </summary>
              <Input
                value={payId}
                onChange={(e) => setPayId(e.target.value)}
                placeholder="payment id from the Payments tab"
                className="mt-1 h-10 font-mono text-xs"
                disabled={busy}
              />
              <p className="mt-1 leading-relaxed">
                The amount must match an APPROVED rehearsal payment. Its journal is marked settled
                only against a corroborated receipt.
              </p>
            </details>
          </Panel>

          <Notice status={status} />
        </aside>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel
          title="Verify any hash"
          right={
            proof ? (
              <Chip tone={proof.ours ? "teal" : "slate"}>
                {proof.ours ? "signed here" : "not signed here"}
              </Chip>
            ) : undefined
          }
        >
          <p className="text-sm leading-relaxed text-muted-foreground">
            Asks all four operators and the public explorer again, from scratch. The broadcast
            response is never used as proof.
          </p>
          <form
            className="mt-3 flex flex-col gap-2 sm:flex-row"
            onSubmit={(e) => {
              e.preventDefault();
              void prove(
                lookup,
                status?.settlements.some(
                  (s) => s.txHash.toLowerCase() === lookup.trim().toLowerCase(),
                ) ?? false,
              );
            }}
          >
            <Input
              value={lookup}
              onChange={(e) => setLookup(e.target.value)}
              placeholder="0x… transaction hash"
              aria-label="Transaction hash"
              className="h-10 font-mono text-xs"
              spellCheck={false}
            />
            <Button
              type="submit"
              variant="outline"
              className="h-10"
              disabled={proving || lookup.trim().length !== 66}
            >
              {proving ? "Reading…" : "Verify"}
            </Button>
          </form>
          <button
            type="button"
            className="mt-2 min-h-9 text-sm text-primary underline underline-offset-4 disabled:opacity-50"
            disabled={proving}
            onClick={() => void provePublic()}
          >
            Try it on a recent public transfer
          </button>
          {proof && <ProofResult proof={proof} />}
        </Panel>

        <Panel
          title="Signed by this desk"
          right={<Chip>{status?.settlements.length ?? 0} on record</Chip>}
        >
          {!status || status.settlements.length === 0 ? (
            <p className="text-sm leading-relaxed text-muted-foreground">
              No transaction has been signed here yet. Funding the desk address does not, by itself,
              move anything.
            </p>
          ) : (
            <ul className="space-y-2">
              {status.settlements.map((s) => (
                <li
                  key={s.txHash}
                  className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-border px-3 py-2"
                >
                  <Chip
                    tone={
                      s.corroborated
                        ? "emerald"
                        : s.status === "success" || s.status === "pending"
                          ? "amber"
                          : "rose"
                    }
                  >
                    {s.corroborated ? "settled" : s.status}
                  </Chip>
                  <span className="font-mono text-xs tabular-nums">{s.amount}</span>
                  <span className="font-mono text-xs text-muted-foreground">
                    block {s.blockNumber ?? "—"}
                  </span>
                  <span className="font-mono text-xs text-muted-foreground">{clock(s.at)}</span>
                  <span className="ml-auto flex items-center gap-1">
                    <button
                      type="button"
                      className="min-h-9 font-mono text-xs text-primary underline-offset-4 hover:underline"
                      onClick={() => void prove(s.txHash, true)}
                    >
                      {short(s.txHash, 10, 6)}
                    </button>
                    <a
                      href={s.explorerUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label="Open on the explorer"
                      className="inline-flex h-9 w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground"
                    >
                      <ExternalLink className="h-4 w-4" aria-hidden="true" />
                    </a>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </div>
  );
}

function FundGuide({
  address,
  faucet,
  onCopy,
}: {
  address: string;
  faucet: string;
  onCopy: (v: string, l: string) => void;
}) {
  return (
    <section
      aria-label="Fund the desk"
      className="rounded-2xl border border-warning/40 bg-warning/10 p-4 sm:p-5"
    >
      <h2 className="text-base font-semibold text-warning">
        The desk wallet is empty, so nothing can be signed yet
      </h2>
      <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
        Circle’s faucet is a separate human check. This desk does not call it and does not bypass
        it. Until testnet USDC arrives, a run stops at the balance stage and no hash is created.
      </p>
      <ol className="mt-3 grid gap-2 text-sm md:grid-cols-3">
        <li className="rounded-xl border border-warning/30 bg-background px-3 py-2.5">
          <div className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">
            1 · Copy the desk address
          </div>
          <div className="mt-1 flex items-center gap-1">
            <span className="min-w-0 break-all font-mono text-xs">{address}</span>
            <CopyButton value={address} label="Desk address" onCopy={onCopy} />
          </div>
        </li>
        <li className="rounded-xl border border-warning/30 bg-background px-3 py-2.5">
          <div className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">
            2 · Request testnet USDC
          </div>
          <a
            href={faucet}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-1 inline-flex min-h-9 items-center gap-1.5 font-medium text-primary underline underline-offset-4"
          >
            Open faucet.circle.com <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          </a>
          <p className="text-xs text-muted-foreground">Choose USDC on Arc Testnet.</p>
        </li>
        <li className="rounded-xl border border-warning/30 bg-background px-3 py-2.5">
          <div className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">
            3 · Come back
          </div>
          <p className="mt-1 text-sm">
            The balance is re-read from Arc every few seconds. This notice disappears when funds
            land.
          </p>
        </li>
      </ol>
    </section>
  );
}

function RawTrace({ trace }: { trace: TraceStep[] }) {
  return (
    <details className="group rounded-2xl border border-border bg-card">
      <summary className="flex cursor-pointer select-none items-center justify-between gap-2 px-4 py-3 text-sm font-medium sm:px-5">
        <span>
          Raw server trace · {trace.length} {trace.length === 1 ? "event" : "events"}
        </span>
        <ChevronDown
          className="h-4 w-4 text-muted-foreground transition-transform group-open:rotate-180"
          aria-hidden="true"
        />
      </summary>
      <div className="max-h-80 overflow-auto border-t border-border px-4 py-3 sm:px-5">
        {trace.length === 0 ? (
          <p className="text-xs leading-relaxed text-muted-foreground">
            Empty until a run starts. Every line is the server’s own record, including refusals.
          </p>
        ) : (
          <ol className="space-y-1.5 font-mono text-xs">
            {trace.map((step) => (
              <li key={stepKey(step)} className="grid grid-cols-[4.5rem_2.5rem_1fr] gap-2">
                <span className="text-muted-foreground">{clock(step.at)}</span>
                <span
                  className={
                    step.level === "ok"
                      ? "text-primary"
                      : step.level === "fail"
                        ? "text-destructive"
                        : "text-muted-foreground"
                  }
                >
                  {step.level === "ok" ? "ok" : step.level === "fail" ? "stop" : "info"}
                </span>
                <span className="break-words">
                  <span className="font-semibold">{step.title}</span>{" "}
                  <span className="text-muted-foreground">{step.detail}</span>
                </span>
              </li>
            ))}
          </ol>
        )}
      </div>
    </details>
  );
}

function ProofResult({ proof }: { proof: Proof }) {
  return (
    <div className="mt-3 border-t border-border pt-3" aria-live="polite">
      <Chip tone={proof.corroborated ? "emerald" : proof.onChain ? "amber" : "rose"}>
        {proof.corroborated
          ? `${proof.agreed} sources agree`
          : proof.onChain
            ? "one source only"
            : proof.found
              ? "seen, not settled"
              : "not on Arc testnet"}
      </Chip>
      <p className="mt-2 text-sm leading-relaxed">{proof.verdict}</p>
      {!proof.ours && proof.found && (
        <p className="mt-1 text-xs text-warning">This desk did not sign this transaction.</p>
      )}
      {proof.from && (
        <p className="mt-2 font-mono text-xs text-muted-foreground">
          {short(proof.from)} → {proof.to ? short(proof.to) : "contract creation"}
          {proof.blockNumber ? ` · block ${proof.blockNumber}` : ""}
        </p>
      )}
      <ul className="mt-3 grid gap-1 sm:grid-cols-2">
        {proof.witnesses.map((w) => (
          <li
            key={w.provider + w.kind}
            className="flex items-center justify-between gap-2 rounded-md border border-border px-2.5 py-1.5 text-xs"
          >
            <span className="font-mono">{w.provider}</span>
            <span
              className={cn(
                "truncate font-mono",
                w.ok && w.blockNumber ? "text-primary" : "text-muted-foreground",
              )}
            >
              {w.ok
                ? `${w.status ?? "seen"}${w.blockNumber ? ` · ${w.blockNumber}` : ""}`
                : (w.error ?? "no answer").slice(0, 40)}
            </span>
          </li>
        ))}
      </ul>
      {proof.explorerUrl && proof.found && (
        <a
          href={proof.explorerUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="mt-2 inline-flex min-h-9 items-center gap-1.5 text-sm underline underline-offset-4"
        >
          Open on the explorer <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
        </a>
      )}
    </div>
  );
}

function Notice({ status }: { status: Status | null }) {
  return (
    <details className="group rounded-xl border border-border bg-card">
      <summary className="flex cursor-pointer select-none items-start justify-between gap-2 px-4 py-3 text-sm leading-relaxed">
        <span>
          <span className="font-semibold">What this is not. </span>
          <span className="text-muted-foreground">
            Not money, not a payment system, not a financial service, not legal advice.
          </span>
        </span>
        <ChevronDown
          className="mt-1 h-4 w-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180"
          aria-hidden="true"
        />
      </summary>
      <div className="space-y-2 border-t border-border px-4 py-3 text-xs leading-relaxed text-muted-foreground">
        <p>{status?.legal}</p>
        <ul className="list-disc space-y-1 pl-4">
          {(status?.legalPoints ?? []).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
        {status?.keyStore === "memory" && (
          <p className="text-warning">
            Keys could not be written to disk. A restart mints a new empty address.
          </p>
        )}
        {status?.keyStore === "env" && <p>Signing keys are supplied by server configuration.</p>}
        {status?.keyStore === "disk" && (
          <p>Signing keys are stored in the server’s gitignored .data folder.</p>
        )}
      </div>
    </details>
  );
}
