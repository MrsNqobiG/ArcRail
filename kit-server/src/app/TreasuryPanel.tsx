/** Treasury tab: Circle App Kit flows on Arc Testnet. Unsupported or unconfigured flows say so, with the doc link. */
import { useEffect, useState } from "react";
import { fmtExact } from "@/lib/poc/money";
import { Btn, ErrorPanel, Loading } from "./ui";
import { api, get } from "./client";
import { short } from "./format";

interface Flow { id: string; title: string; supported: boolean; source: string; note: string }
interface Unified { totalConfirmedBalance: string; breakdown: { depositor: string; totalConfirmed: string; breakdown: { chain: string; confirmedBalance: string }[] }[] }
interface Floor { min: string | null; aboveCap: boolean }
interface Status { kitAddress: string | null; signerMode: string; signer: string | null; unified: Unified | null; unifiedError: string | null; bridgeDestinations: string[]; flows: Flow[]; swapFloors: Record<string, Floor> | null; perActionCap: string; hourSpent: string }

const input = "rounded border border-slate-300 px-2 py-1.5 text-sm";
const SMALLEST = "0.001";
const json = (v: unknown) => JSON.stringify(v, null, 1).slice(0, 600);

export function TreasuryPanel() {
  const [st, setSt] = useState<Status | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [out, setOut] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [swap, setSwap] = useState({ tokenIn: "USDC", tokenOut: "EURC", amount: "1" });
  const [bridge, setBridge] = useState({ to: "Base_Sepolia", amount: "1" });
  const [dep, setDep] = useState("1");
  const load = () => { setErr(null); return get<Status>("kits").then(setSt, (e: Error) => setErr(e.message)); };
  useEffect(() => { void load(); }, []);

  async function go(id: string, body: Record<string, unknown>, execute: boolean) {
    if (execute && !window.confirm(`Run ${id} on Arc testnet with ${String(body.amount)}? This sends a real testnet transaction.`)) return;
    setBusy(id);
    try { const r = await api("kit", { ...body, execute }); setOut((o) => ({ ...o, [id]: json(r) })); if (execute) void load(); }
    catch (e) { setOut((o) => ({ ...o, [id]: `Error: ${e instanceof Error ? e.message : "failed"}` })); }
    finally { setBusy(null); }
  }
  if (err) return <ErrorPanel text={`Treasury status could not be loaded. ${err}`} retry={load} />;
  if (!st) return <Loading text="Loading treasury…" />;
  const flow = (id: string) => st.flows.find((f) => f.id === id)!;
  const canSign = !st.signer;
  const floor = st.swapFloors?.[`${swap.tokenIn}-${swap.tokenOut}`];
  const Head = ({ id }: { id: string }) => { const f = flow(id); return <><div className="font-medium">{f.title}</div><p className="text-slate-500">{f.note}</p><a className="text-xs text-sky-700 underline" href={f.source} target="_blank" rel="noreferrer">Source: {f.title}</a></>; };
  const Actions = ({ id, body }: { id: string; body: Record<string, unknown> }) => (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      <Btn small disabled={!canSign || busy !== null} onClick={() => void go(id, body, false)}>Estimate</Btn>
      <Btn small kind="primary" disabled={!canSign || busy !== null} onClick={() => void go(id, body, true)}>{busy === id ? "Working…" : "Run on testnet"}</Btn>
      {!canSign && <span className="text-xs text-amber-700">{st.signer}</span>}
    </div>
  );
  const Out = ({ id }: { id: string }) => (out[id] ? <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap rounded bg-slate-50 p-2 text-xs">{out[id]}</pre> : null);

  return (
    <div className="space-y-3 text-sm">
      <p className="text-xs text-slate-500">Arc Testnet only. Kit actions are signed by a dedicated kit wallet{st.kitAddress ? ` (${short(st.kitAddress)}, ${st.signerMode === "circle" ? "Circle developer-controlled wallet" : "ARC_KIT_KEY fallback"})` : ""}, capped at {st.perActionCap} USDC each and 5 USDC an hour ({fmtExact(st.hourSpent)} used this hour).</p>
      <div className="grid min-w-0 gap-3 md:grid-cols-2">
        <div className="rounded border border-slate-200 p-3">
          <Head id="unified" />
          {st.unified ? <div className="mt-2 space-y-1">
            <div>Total confirmed: <b>{st.unified.totalConfirmedBalance} USDC</b></div>
            {st.unified.breakdown.map((d) => <div key={d.depositor} className="text-xs text-slate-600">{short(d.depositor)}: {d.totalConfirmed} · {d.breakdown.filter((c) => c.confirmedBalance !== "0.000000").map((c) => `${c.chain} ${c.confirmedBalance}`).join(", ") || "no deposits"}</div>)}
          </div> : <p role="alert" className="mt-2 text-xs text-rose-700">Gateway read failed: {st.unifiedError} <button type="button" className="underline" onClick={() => void load()}>Try again</button></p>}
          <div className="mt-2 flex flex-wrap items-center gap-2"><span className="text-xs">Deposit to Gateway</span><input className={`${input} w-24 text-right tabular-nums`} aria-label="Deposit amount USDC" inputMode="decimal" value={dep} onChange={(e) => setDep(e.target.value)} /> USDC</div>
          <Actions id="deposit" body={{ op: "deposit", amount: dep }} /><Out id="deposit" />
        </div>
        <div className="rounded border border-slate-200 p-3">
          <Head id="swap" />
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <input className={`${input} w-24 text-right tabular-nums`} aria-label="Swap amount" inputMode="decimal" value={swap.amount} onChange={(e) => setSwap({ ...swap, amount: e.target.value })} />
            <select className={input} aria-label="Swap from token" value={swap.tokenIn} onChange={(e) => setSwap({ ...swap, tokenIn: e.target.value, tokenOut: e.target.value === "USDC" ? "EURC" : "USDC" })}><option>USDC</option><option>EURC</option></select>
            → {swap.tokenOut}
          </div>
          {floor?.aboveCap
            ? <p className="mt-1 text-xs text-amber-700">Minimum swap is above {st.perActionCap} USDC, the testnet per-action cap: no {swap.tokenIn}→{swap.tokenOut} route at or below the cap right now.</p>
            : <p className="mt-1 text-xs text-slate-400">{floor?.min ? `Smallest routable swap right now: ${floor.min} ${swap.tokenIn} (checked from ${SMALLEST} up).` : "Route minimum not checked yet."}</p>}
          {floor?.aboveCap ? null : <Actions id="swap" body={{ op: "swap", ...swap }} />}<Out id="swap" />
        </div>
        <div className="rounded border border-slate-200 p-3">
          <Head id="bridge" />
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <input className={`${input} w-24 text-right tabular-nums`} aria-label="Bridge amount USDC" inputMode="decimal" value={bridge.amount} onChange={(e) => setBridge({ ...bridge, amount: e.target.value })} /> USDC to
            <select className={input} aria-label="Bridge destination chain" value={bridge.to} onChange={(e) => setBridge({ ...bridge, to: e.target.value })}>{st.bridgeDestinations.map((d) => <option key={d}>{d}</option>)}</select>
          </div>
          <p className="mt-1 text-xs text-slate-400">Recipient is the kit wallet's own address on the destination.</p>
          <Actions id="bridge" body={{ op: "bridge", ...bridge }} /><Out id="bridge" />
        </div>
        {st.flows.filter((f) => !f.supported).map((f) => <div key={f.id} className="rounded border border-dashed border-slate-300 p-3">
          <div className="font-medium">{f.title}</div><p className="text-slate-500">{f.note}</p>
          <a className="text-xs text-sky-700 underline" href={f.source} target="_blank" rel="noreferrer">Source: {f.title}</a>
        </div>)}
      </div>
    </div>
  );
}
