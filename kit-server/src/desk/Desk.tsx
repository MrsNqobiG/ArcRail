import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import {
  ArrowRight,
  Droplets,
  ExternalLink,
  Loader2,
  Search,
  Send,
  Store,
  Undo2,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Copy } from "./bits";
import { CodeMap } from "./CodeMap";
import { Proof } from "./Proof";
import { Rail } from "./Rail";
import {
  STAGE_META,
  stageSay,
  focusStage,
  lastSaid,
  readNdjson,
  short,
  stageStates,
  type Attestation,
  type ProviderPulse,
  type SendResult,
  type Settlement,
  type StageId,
  type TraceStep,
  type TreasuryStatus,
  type Verdict,
} from "./stages";

const PRESETS = ["0.01", "0.10", "0.50", "1.00"];
const RUN_KEY = "arcrail.run";

interface Verified {
  found: boolean;
  error?: string;
  ours?: boolean;
  txHash?: string;
  amount?: string;
  explorerUrl?: string;
  operators?: Attestation[];
  verdict?: Verdict;
}

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(path, { headers: { accept: "application/json" } });
  return (await res.json()) as T;
}

export default function Desk() {
  const [status, setStatus] = useState<TreasuryStatus | null>(null);
  const [pulse, setPulse] = useState<ProviderPulse[]>([]);
  const [offline, setOffline] = useState(false);
  const [amount, setAmount] = useState("0.01");
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sweeping, setSweeping] = useState(false);
  const [steps, setSteps] = useState<TraceStep[]>([]);
  const [result, setResult] = useState<SendResult | null>(null);
  const [picked, setPicked] = useState<StageId | null>(null);
  const [lookup, setLookup] = useState("");
  const [verifying, setVerifying] = useState(false);
  const [verified, setVerified] = useState<Verified | null>(null);
  const busyRef = useRef(false);

  const load = useCallback(async (fresh = false) => {
    try {
      const [s, p] = await Promise.all([
        getJson<TreasuryStatus>(`/api/status${fresh ? "?fresh=1" : ""}`),
        getJson<{ operators: ProviderPulse[] }>("/api/pulse"),
      ]);
      setStatus(s);
      setPulse(p.operators);
      setOffline(false);
    } catch {
      setOffline(true);
    }
  }, []);

  /** Follow a run by id. Used when the stream drops, and after a page reload mid-run. */
  const follow = useCallback(
    async (id: string) => {
      for (let i = 0; i < 90; i++) {
        try {
          const job = await getJson<{ steps: TraceStep[]; result: SendResult | null }>(
            `/api/jobs/${encodeURIComponent(id)}`,
          );
          if (job.steps.length) setSteps(job.steps);
          if (job.result) {
            setResult(job.result);
            break;
          }
          if (i > 3 && job.steps.length === 0) break;
        } catch {
          /* keep trying: the server may be restarting */
        }
        await new Promise((r) => setTimeout(r, 900));
      }
      sessionStorage.removeItem(RUN_KEY);
      busyRef.current = false;
      setBusy(false);
      void load(true);
    },
    [load],
  );

  useEffect(() => {
    void load();
    const open = sessionStorage.getItem(RUN_KEY);
    if (open) {
      busyRef.current = true;
      setBusy(true);
      void follow(open);
    }
    const timer = setInterval(() => {
      if (!document.hidden && !busyRef.current) void load();
    }, 8_000);
    return () => clearInterval(timer);
  }, [load, follow]);

  const run = async (sweep: boolean) => {
    if (busyRef.current) return;
    const requestId = `${sweep ? "sweep" : "send"}-${crypto.randomUUID()}`;
    busyRef.current = true;
    setBusy(true);
    setSweeping(sweep);
    setSteps([]);
    setResult(null);
    setPicked(null);
    sessionStorage.setItem(RUN_KEY, requestId);
    let finished = false;
    try {
      const res = await fetch(sweep ? "/api/sweep" : "/api/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ amount, requestId, ack }),
      });
      await readNdjson(res, (row) => {
        const r = row as { type: string; step?: TraceStep; result?: SendResult };
        if (r.type === "step" && r.step) setSteps((prev) => [...prev, r.step!]);
        if (r.type === "done" && r.result) {
          finished = true;
          setResult(r.result);
        }
      });
    } catch {
      /* fall through to the job endpoint */
    }
    if (!finished) return follow(requestId);
    sessionStorage.removeItem(RUN_KEY);
    busyRef.current = false;
    setBusy(false);
    void load(true);
  };

  const verify = async (hash: string) => {
    setVerifying(true);
    setVerified(null);
    try {
      setVerified(await getJson<Verified>(`/api/verify/${hash.trim()}`));
    } catch {
      setVerified({ found: false, error: "The desk server did not answer." });
    }
    setVerifying(false);
  };

  const trySample = async () => {
    setVerifying(true);
    try {
      const sample = await getJson<{ hash?: string }>("/api/sample");
      if (sample.hash) {
        setLookup(sample.hash);
        return verify(sample.hash);
      }
    } catch {
      /* reported below */
    }
    setVerified({ found: false, error: "No recent transfer was found to try." });
    setVerifying(false);
  };

  const states = stageStates(steps, busy);
  const live = focusStage(states);
  const focus = busy ? live : (picked ?? live);
  const meta = STAGE_META.find((s) => s.id === (focus ?? "notice"))!;
  const said = lastSaid(steps, meta.id);
  const settlement: Settlement | undefined = result?.settlement ?? status?.settlements[0];
  const funded = status?.desk.funded === true;
  const viewOnly = status?.viewOnly === true;
  const canRun = !busy && ack && !!status && !offline && !viewOnly;
  const up = pulse.filter((p) => p.ok).length;
  const reverse = sweeping && (busy || steps.length > 0);

  return (
    <div className="mx-auto flex min-h-screen w-full max-w-6xl flex-col gap-5 px-4 pb-16 pt-4 sm:px-6">
      {/* bar */}
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <p className="font-display text-lg font-semibold tracking-tight">
            ArcRail <span className="text-brand">Desk</span>
          </p>
          <Link
            to="/app"
            className="glass glass-cobalt inline-flex min-h-11 items-center gap-2 rounded-full px-4 text-sm font-semibold text-white"
          >
            <Store className="h-4 w-4" aria-hidden="true" />
            Merchant app (PoC)
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </Link>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="rounded-full border border-ember/50 px-3 py-1.5 font-semibold text-ember">
            Testnet · no value
          </span>
          {viewOnly && (
            <span className="rounded-full border border-sky/50 px-3 py-1.5 font-semibold text-sky">
              View-only · signing off
            </span>
          )}
          {status && !viewOnly && (
            <span
              className="rounded-full border border-border px-3 py-1.5 font-semibold text-mist"
              title={
                status.signer === "circle"
                  ? "Circle Developer-Controlled Wallets hold the keys and broadcast"
                  : "The desk's own keys in .env sign, and the desk broadcasts"
              }
            >
              Signer: {status.signer === "circle" ? "Circle wallets" : "local keys"}
            </span>
          )}
          <span
            className="glass glass-void inline-flex items-center gap-2 rounded-full px-3 py-1.5 font-mono text-mist"
            title={pulse
              .map((p) => `${p.provider}: ${p.ok ? `${p.ms} ms` : (p.error ?? "down")}`)
              .join("\n")}
          >
            <span className="flex gap-1" aria-hidden="true">
              {(pulse.length ? pulse : Array.from({ length: 4 }, () => null)).map((p, i) => (
                <span
                  key={i}
                  className={cn(
                    "h-2 w-2 rounded-full",
                    p?.ok ? "desk-live bg-ember" : "bg-twilight",
                  )}
                />
              ))}
            </span>
            {up}/4 operators
            <span className="text-haze">·</span>
            block {status?.chain?.blockNumber ?? "—"}
          </span>
        </div>
      </header>

      {offline && (
        <p role="alert" className="glass glass-alert rounded-plate px-4 py-3 text-sm">
          The desk server is not answering. Nothing can be signed until it returns.
        </p>
      )}
      {status?.error && !offline && (
        <p role="alert" className="glass glass-alert rounded-plate px-4 py-3 text-sm">
          Arc testnet could not be read: {status.error}
        </p>
      )}

      {/* stage */}
      <main className="glass rounded-panel overflow-hidden">
        <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-3 px-5 pt-6 sm:px-8">
          <WalletEnd
            name={reverse ? "Receiver" : "Desk"}
            address={reverse ? status?.receiver.address : status?.desk.address}
            balance={reverse ? status?.receiver.balance : status?.desk.balance}
          />
          <div className="flex flex-col items-center gap-1 text-center">
            <span className="font-display text-3xl font-semibold tabular-nums tracking-tight sm:text-5xl">
              {amount}
            </span>
            <span className="flex items-center gap-1 text-xs font-semibold uppercase tracking-[0.16em] text-sky">
              USDC <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </span>
          </div>
          <WalletEnd
            end
            name={reverse ? "Desk" : "Receiver"}
            address={reverse ? status?.desk.address : status?.receiver.address}
            balance={reverse ? status?.desk.balance : status?.receiver.balance}
          />
        </div>

        <div className="px-2 sm:px-6">
          <Rail
            states={states}
            focus={focus}
            onPick={setPicked}
            amount={amount}
            className="mt-4 hidden md:block"
          />
          <Rail
            states={states}
            focus={focus}
            onPick={setPicked}
            amount={amount}
            vertical
            className="mt-12 md:hidden"
          />
        </div>

        {/* what is happening, in the server's words */}
        <div className="border-t border-border bg-void/40 px-5 py-5 sm:px-8" aria-live="polite">
          <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
            <span className="font-mono text-xs text-haze">
              {String(STAGE_META.indexOf(meta) + 1).padStart(2, "0")} / 08 ·{" "}
              {["You", "Desk server", "Operators", "Arc chain"][meta.lane]}
            </span>
            {busy && states[meta.id] === "now" && (
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-sky">
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> working
              </span>
            )}
          </div>
          <p className="mt-1 font-display text-2xl font-semibold leading-tight tracking-tight sm:text-3xl">
            {stageSay(meta, status?.signer)}
          </p>
          {said && (
            <p
              className={cn(
                "mt-2 text-sm leading-relaxed",
                said.level === "fail" ? "text-alert" : "text-mist",
              )}
            >
              <span className="font-semibold text-ink">{said.title}.</span> {said.detail}
            </p>
          )}
          {said?.facts && (
            <dl className="mt-3 flex flex-wrap gap-2">
              {Object.entries(said.facts).map(([k, v]) => (
                <div
                  key={k}
                  className="rounded-full border border-border px-3 py-1 font-mono text-xs"
                >
                  <dt className="mr-1.5 inline text-haze">{k}</dt>
                  <dd className="inline text-ink">{v.length > 26 ? short(v, 10, 6) : v}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>

        {/* controls */}
        <div className="flex flex-col gap-4 border-t border-border px-5 py-5 sm:px-8 lg:flex-row lg:items-center">
          <div role="group" aria-label="Amount in testnet USDC" className="flex gap-1.5">
            {PRESETS.map((p) => (
              <button
                key={p}
                type="button"
                disabled={busy}
                aria-pressed={amount === p}
                onClick={() => setAmount(p)}
                className="glass glass-dusk h-11 min-w-14 rounded-full px-3 font-mono text-sm disabled:opacity-40"
              >
                {p}
              </button>
            ))}
          </div>
          <label className="flex flex-1 cursor-pointer items-center gap-3 text-sm text-mist">
            <input
              type="checkbox"
              className="h-5 w-5 shrink-0 accent-[var(--color-cobalt)]"
              checked={ack}
              onChange={(e) => setAck(e.target.checked)}
            />
            <span>Test tokens with no value, between this desk’s own two wallets.</span>
          </label>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={!canRun}
              onClick={() => void run(true)}
              aria-label="Sweep the receiver's balance back to the desk"
              title="Sweep back to the desk"
              className="glass glass-dusk flex h-13 w-13 shrink-0 items-center justify-center rounded-full disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Undo2 className="h-5 w-5" aria-hidden="true" />
            </button>
            <button
              type="button"
              disabled={!canRun}
              onClick={() => void run(false)}
              className="bg-brand flex h-13 flex-1 items-center justify-center gap-2 rounded-full px-7 text-base font-bold text-white transition-[filter,scale] hover:brightness-110 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40 lg:flex-none"
            >
              {busy ? (
                <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
              ) : (
                <Send className="h-5 w-5" aria-hidden="true" />
              )}
              {viewOnly
                ? "Signing is off here"
                : busy
                  ? "Running"
                  : funded
                    ? "Send on Arc"
                    : "Run the checks"}
            </button>
          </div>
        </div>
      </main>

      {status && !funded && !viewOnly && (
        <section
          aria-label="Fund the desk"
          className="glass glass-volt flex flex-wrap items-center gap-x-4 gap-y-3 rounded-plate px-5 py-4"
        >
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-ember text-void">
            <Droplets className="h-5 w-5" aria-hidden="true" />
          </span>
          <p className="min-w-0 flex-1 basis-60 text-sm text-mist">
            <span className="font-semibold text-ink">The desk wallet is empty.</span> Runs stop at
            Balance until test USDC arrives from Circle’s faucet.
          </p>
          <span className="flex items-center gap-1 rounded-full border border-border bg-void/60 py-0.5 pl-4 pr-1 font-mono text-xs">
            {short(status.desk.address, 10, 8)}{" "}
            <Copy value={status.desk.address} label="Desk address" />
          </span>
          <a
            href={status.faucet}
            target="_blank"
            rel="noopener noreferrer"
            className="glass glass-cobalt inline-flex h-11 items-center gap-1.5 rounded-full px-5 text-sm font-semibold text-white"
          >
            Faucet <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          </a>
        </section>
      )}

      {settlement && (
        <Proof
          title={result?.settlement ? "This transfer" : "Last transfer"}
          state={
            settlement.proven
              ? "settled"
              : settlement.status === "reverted"
                ? "reverted"
                : settlement.blockNumber
                  ? "unproven"
                  : "pending"
          }
          hash={settlement.txHash}
          amount={settlement.amount}
          block={settlement.blockNumber}
          final={settlement.final}
          checks={settlement.checks}
          operators={settlement.operators}
          explorerUrl={settlement.explorerUrl}
          note={
            !settlement.proven && settlement.status !== "reverted"
              ? "Run again to re-check. The same signed bytes are re-sent; nothing is signed twice."
              : undefined
          }
        />
      )}

      {/* verify anything */}
      <section aria-labelledby="verify-title" className="glass rounded-panel p-5 sm:p-7">
        <h2 id="verify-title" className="text-2xl font-semibold tracking-tight">
          Don’t trust it. Check it.
        </h2>
        <p className="mt-1 text-sm text-mist">
          Any Arc testnet hash. The desk rebuilds the block and compares four operators.
        </p>
        <form
          className="mt-4 flex flex-col gap-2 sm:flex-row"
          onSubmit={(e) => {
            e.preventDefault();
            void verify(lookup);
          }}
        >
          <input
            value={lookup}
            onChange={(e) => setLookup(e.target.value)}
            placeholder="0x… transaction hash"
            aria-label="Transaction hash"
            spellCheck={false}
            autoComplete="off"
            className="h-12 w-full min-w-0 shrink-0 rounded-full sm:w-auto sm:flex-1 border border-input bg-void/60 px-5 font-mono text-sm outline-none placeholder:text-haze focus-visible:border-rail"
          />
          <button
            type="submit"
            disabled={verifying || !/^0x[0-9a-fA-F]{64}$/.test(lookup.trim())}
            className="glass glass-cobalt inline-flex h-12 items-center justify-center gap-2 rounded-full px-6 text-sm font-semibold text-white disabled:opacity-40"
          >
            {verifying ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <Search className="h-4 w-4" aria-hidden="true" />
            )}
            Verify
          </button>
          <button
            type="button"
            disabled={verifying}
            onClick={() => void trySample()}
            className="glass glass-dusk h-12 rounded-full px-5 text-sm font-medium disabled:opacity-40"
          >
            Try a live one
          </button>
        </form>
        {verified && !verified.found && (
          <p role="status" className="mt-3 text-sm text-alert">
            {verified.error}
          </p>
        )}
      </section>
      {verified?.found && verified.verdict && (
        <Proof
          title={
            verified.ours ? "Verified · signed by this desk" : "Verified · not signed by this desk"
          }
          state={
            verified.verdict.status === "reverted"
              ? "reverted"
              : verified.verdict.proven
                ? "settled"
                : "unproven"
          }
          hash={verified.txHash!}
          amount={verified.amount ?? "0"}
          block={verified.verdict.blockNumber}
          final={verified.verdict.final}
          checks={verified.verdict.checks}
          operators={verified.verdict.agreeing}
          explorerUrl={verified.explorerUrl!}
        />
      )}

      {/* the code behind it, lit by the rail */}
      <CodeMap focus={focus} />

      {/* the fine print, folded */}
      <footer className="grid gap-3 text-sm lg:grid-cols-3">
        <details className="glass glass-void rounded-plate px-5 py-4">
          <summary className="font-semibold">History · {status?.settlements.length ?? 0}</summary>
          {status && status.settlements.length > 0 ? (
            <ul className="mt-3 space-y-1.5">
              {status.settlements.map((s) => (
                <li key={s.id} className="flex items-center gap-3 font-mono text-xs">
                  <span
                    className={cn(
                      "h-2 w-2 shrink-0 rounded-full",
                      s.proven
                        ? "bg-ember"
                        : s.status === "reverted" || s.status === "dropped"
                          ? "bg-alert"
                          : "bg-sky",
                    )}
                  />
                  <span className="w-16 tabular-nums">{s.amount.slice(0, 6)}</span>
                  <button
                    type="button"
                    className="text-sky underline-offset-4 hover:underline"
                    onClick={() => {
                      setLookup(s.txHash);
                      void verify(s.txHash);
                    }}
                  >
                    {short(s.txHash, 8, 6)}
                  </button>
                  <span className="ml-auto text-haze">{s.proven ? "settled" : s.status}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-3 text-mist">Nothing signed yet.</p>
          )}
        </details>
        <details className="glass glass-void rounded-plate px-5 py-4">
          <summary className="font-semibold">Guard rails</summary>
          <dl className="mt-3 space-y-1.5 text-mist">
            <Row k="Per transfer" v={`${status?.caps.perTx ?? "—"} USDC`} />
            <Row
              k="This hour"
              v={`${status?.caps.spentThisHour ?? "—"} of ${status?.caps.perHour ?? "—"}${status?.caps.spentSource === "chain" ? " · on chain" : status ? " · journal only: chain unreadable, sends refused" : ""}`}
            />
            <Row
              k="Key"
              v={
                status?.keyStore === "circle"
                  ? "Circle wallets (keys held by Circle)"
                  : status?.keyStore === "disk-encrypted"
                    ? "encrypted on the server"
                    : status?.keyStore === "env"
                      ? "server .env file"
                      : status?.keyStore === "none"
                        ? "none: view-only copy"
                        : status?.keyStore === "disk"
                          ? "server file, not encrypted"
                          : "memory only"
              }
            />
            <Row
              k="Journal"
              v={
                status
                  ? `${status.journal.entries} sealed · ${status.journal.intact ? "intact" : "BROKEN"}`
                  : "—"
              }
            />
            <Row k="Chain id" v={String(status?.chainId ?? "—")} />
          </dl>
        </details>
        <details className="glass glass-void rounded-plate px-5 py-4">
          <summary className="font-semibold">Legal notice</summary>
          <ul className="mt-3 list-disc space-y-2 pl-4 text-[0.8125rem] leading-relaxed text-mist">
            {status?.legalPoints.map((point) => (
              <li key={point}>{point}</li>
            ))}
          </ul>
        </details>
      </footer>
    </div>
  );
}

function WalletEnd({
  name,
  address,
  balance,
  end,
}: {
  name: string;
  address?: string;
  balance?: string;
  end?: boolean;
}) {
  return (
    <div className={cn("min-w-0", end && "text-right")}>
      <p className="text-xs font-semibold uppercase tracking-[0.16em] text-haze">{name}</p>
      <p className="font-display text-xl font-semibold tabular-nums tracking-tight sm:text-3xl">
        {balance ?? "—"}
      </p>
      <p
        className={cn(
          "flex items-center gap-0.5 font-mono text-xs text-mist",
          end && "justify-end",
        )}
      >
        <span className="truncate">{short(address, 6, 4)}</span>
        {address && <Copy value={address} label={`${name} address`} />}
      </p>
    </div>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex justify-between gap-4">
      <dt>{k}</dt>
      <dd className="text-right font-mono text-xs text-ink">{v}</dd>
    </div>
  );
}
