import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import QRCode from "qrcode";
import { fmt, fmtExact } from "@/lib/poc/money";
import { ErrorPanel, FOCUS, Loading } from "@/app/ui";
import { capMessage, memoPart, nextPart, planParts, restDue, roomFreesAt, type CapMessage, type Refusal, type Send } from "@/lib/poc/caps";
import type { IntentView } from "@/lib/poc/payview";
import { fmtZar } from "@/lib/poc/fiat/fx";
import { METHOD_LABEL, type FiatMethod } from "@/lib/poc/fiat/provider";
import { HOUR_CAP_WEI, MAX_TRANSFER_WEI } from "@/lib/arcrail/policy";
import { FeeNotice, TestnetNotice } from "@/app/Disclosure";

export const Route = createFileRoute("/pay/$id")({ component: Pay });

const EXPLORER = "https://explorer.testnet.arc.io";
const short = (h: string) => `${h.slice(0, 8)}…${h.slice(-4)}`;

interface Paid { txHash: string; explorerUrl?: string; amountWei: string; result?: { outcome?: string; rule?: string } }
interface Refused { refused: Refusal; amountWei: string; spentThisHourWei?: string; freesAt?: number | null }
interface Room { spentWei: bigint; deskBalance: string; sends: Send[] }

/** The pay page reads only this one request: GET /api/poc/intent/<id>. Never the books. */
async function readIntent(id: string): Promise<IntentView | null> {
  const s = typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("s");
  const r = await fetch(`/api/poc/intent/${encodeURIComponent(id)}${s ? `?s=${encodeURIComponent(s)}` : ""}`);
  if (r.status === 404) return null;
  if (!r.ok) throw new Error("Could not load this payment request");
  return (await r.json()) as IntentView;
}

/** The engine's current hourly room, from the desk's status route. Nothing is spent. */
async function readRoom(): Promise<Room | null> {
  try {
    const r = await fetch("/api/status?fresh=1");
    if (!r.ok) return null;
    const j = (await r.json()) as { caps: { spentThisHour: string }; desk: { balance: string }; settlements: Send[] };
    const [whole, frac = ""] = j.caps.spentThisHour.split(".");
    return { spentWei: BigInt(whole!) * 10n ** 18n + BigInt(frac.padEnd(6, "0").slice(0, 6)) * 10n ** 12n, deskBalance: j.desk.balance, sends: j.settlements };
  } catch { return null; }
}

async function simulate(intentId: string, mode: string, ack: boolean): Promise<Paid | Refused> {
  const r = await fetch("/api/poc/action", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "pay.simulate", intentId, mode, ack }) });
  const j = await r.json();
  if (j && typeof j === "object" && "refused" in j) return j as Refused;
  if (!r.ok) throw new Error(j.error ?? "Payment failed");
  return j as Paid;
}

/** The page a QR opens: merchant, exact tagged amount, wallet link, and testnet payments from the desk through the engine. */
function Pay() {
  const { id } = Route.useParams();
  const [intent, setIntent] = useState<IntentView | null | undefined>(undefined);
  const [qr, setQr] = useState("");
  const [last, setLast] = useState<Paid | null>(null);
  const [cap, setCap] = useState<CapMessage | null>(null);
  const [room, setRoom] = useState<Room | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ack, setAck] = useState(false);

  const reload = useCallback(() => readIntent(id).then(setIntent, (e: Error) => setError(e.message)), [id]);
  const refreshRoom = useCallback(() => readRoom().then(setRoom), []);
  useEffect(() => { reload(); refreshRoom(); }, [reload, refreshRoom]);

  const rest = intent ? restDue(BigInt(intent.due), BigInt(intent.paid)) : null;
  const eip681 = intent && rest ? `ethereum:${intent.wallet}@5042002?value=${rest}` : "";
  useEffect(() => { if (eip681) QRCode.toDataURL(eip681, { margin: 1, width: 240 }).then(setQr); }, [eip681]);

  if (intent === undefined) return <Frame>{error ? <ErrorPanel text={`This payment request could not be loaded. ${error}`} retry={() => { setError(null); void reload(); }} /> : <Loading text="Loading payment request…" />}</Frame>;
  if (intent === null) return <Frame><p>This payment request does not exist. Ask the business for a new pay link.</p></Frame>;

  const done = intent.status === "paid" || intent.status === "overpaid";
  const voided = intent.invoiceStatus === "void";
  const due = BigInt(intent.due), paid = BigInt(intent.paid);
  const split = rest !== null && rest > MAX_TRANSFER_WEI;
  const plan = split ? planParts(due - paid, intent.tag) : [];
  const next = nextPart(due, paid, intent.tag);
  const expired = Date.parse(intent.expiresAt) < Date.now();

  // Before anything is signed: would the next send fit the engine's current hourly room?
  const toSend = split ? next : rest;
  const roomLeft = room ? (room.spentWei >= HOUR_CAP_WEI ? 0n : HOUR_CAP_WEI - room.spentWei) : null;
  const hourWarn = room && toSend !== null && toSend <= MAX_TRANSFER_WEI && roomLeft !== null && toSend > roomLeft
    ? capMessage({ code: "HOUR_CAP", stage: "policy", detail: "" }, { amountWei: toSend, spentThisHourWei: room.spentWei, freesAt: roomFreesAt(room.sends, room.spentWei, toSend, Date.now()), now: Date.now() })
    : null;

  const pay = async (mode: string, label: string) => {
    setCap(null); setError(null); setBusy(label);
    try {
      const r = await simulate(id, mode, ack);
      if ("refused" in r) {
        setCap(capMessage(r.refused, { amountWei: BigInt(r.amountWei), spentThisHourWei: r.spentThisHourWei !== undefined ? BigInt(r.spentThisHourWei) : undefined, freesAt: r.freesAt, now: Date.now() }));
      } else {
        setLast(r);
        // Poll twice for the chain sync and the invoice status. No loop.
        setTimeout(() => { reload(); }, 3000);
        setTimeout(() => { reload(); refreshRoom(); }, 9000);
      }
    } catch (e) { setError(`${label} failed. ${(e as Error).message}`); }
    setBusy(null);
    reload(); refreshRoom();
  };
  const shown = last ?? (intent.last ? { txHash: intent.last.txHash, amountWei: "", result: { outcome: intent.last.outcome ?? undefined, rule: intent.last.rule ?? undefined } } : null);
  const outcome = shown && intent.last?.txHash === shown.txHash ? intent.last.outcome ?? shown.result?.outcome : shown?.result?.outcome;

  return (
    <Frame>
      <p className="text-xs uppercase tracking-wide text-slate-400">Pay</p>
      <h1 className="text-xl font-semibold text-slate-900">{intent.merchant}</h1>
      <p className="text-xs text-slate-500">ArcRail merchant (testnet demo)</p>
      <div className="my-5 rounded-lg bg-slate-50 p-4">
        <div className="text-sm text-slate-500">{intent.invoiceNumber ? `${intent.invoiceNumber} · ${intent.items.join(", ")}` : intent.label}</div>
        <div className="mt-1 text-3xl font-semibold tabular-nums">{fmtExact(intent.amount)} <span className="text-base text-slate-400">USDC</span></div>
        {intent.rand && <div className="text-sm tabular-nums text-slate-600">{intent.rand.currency === "ZAR" ? "Invoiced in rand: " : "Or in rand: "}<b>{fmtZar(intent.rand.totalCents)}</b> <span className="text-xs text-slate-400">at the demo rate R{intent.rand.rate}/USD (simulated, not a market rate)</span></div>}
        <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs text-slate-500">
          <dt>Request</dt><dd><Pill s={intent.status} /></dd>
          {intent.invoiceStatus && <><dt>Invoice</dt><dd><Pill s={intent.invoiceStatus} /></dd></>}
          <dt>Paid so far</dt><dd className="tabular-nums">{fmtExact(intent.paid)} USDC</dd>
          <dt>Reference tag</dt><dd className="font-mono">{String(intent.tag).padStart(4, "0")} <span className="font-sans text-slate-400">(last 4 digits)</span></dd>
          <dt>Expires</dt><dd className={expired ? "text-rose-700" : ""}>{new Date(intent.expiresAt).toLocaleString()}{expired ? " (expired)" : ""}</dd>
        </dl>
      </div>

      <div className="mb-4 space-y-2"><TestnetNotice compact /><FeeNotice feeBp={intent.feeBp} /></div>

      {voided ? (
        <div role="status" className="rounded-lg bg-slate-100 p-4 text-slate-700">
          <div className="text-lg font-semibold">This invoice was voided.</div>
          <div className="text-sm">There is nothing to pay. If you already paid, contact the business for a refund.</div>
        </div>
      ) : done ? (
        <div className="rounded-lg bg-emerald-50 p-4 text-emerald-800">
          <div className="text-lg font-semibold">Paid. Thank you.</div>
          <div className="text-sm">{intent.rand?.last?.status === "paid" ? (intent.last ? "Paid on Arc and in rand (simulated), reconciled automatically." : "Paid in rand (SIMULATED: no real rand moved), reconciled automatically.") : "Settled on Arc and reconciled automatically."}{intent.status === "overpaid" ? " The few micro-USDC extra are held as customer credit." : ""}</div>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-4">
            {qr && <img src={qr} alt={`QR code: pay ${rest !== null ? fmtExact(rest) : ""} USDC to ${intent.wallet} on Arc testnet (EIP-681)`} className="h-36 w-36 rounded border border-slate-200" />}
            <div className="space-y-2 text-sm">
              <a href={eip681} className="block rounded-md bg-sky-600 px-3 py-2 text-center font-medium text-white hover:bg-sky-700">Open in wallet</a>
              <p className="text-xs text-slate-500">Send exactly <b>{rest !== null ? fmtExact(rest) : "0"} USDC</b> (native, Arc testnet, chain 5042002) to <span className="font-mono">{short(intent.wallet)}</span>. The last digits are your payment reference.</p>
              <div className="space-y-1 text-xs">
                <Copy label="Amount (USDC)" value={rest !== null ? fmtExact(rest).replace(/,/g, "") : ""} />
                <Copy label="To address" value={intent.wallet} mono />
              </div>
            </div>
          </div>

          <div className="mt-5 rounded-lg border border-dashed border-slate-300 p-3">
            <p className="mb-2 text-xs font-medium text-slate-600">Testnet demo: pay from the desk wallet through the eight-stage engine</p>
            <label className="mb-2 flex items-center gap-2 text-xs text-slate-600"><input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} /> I understand these are valueless Arc testnet tokens.</label>
            {split && (
              <p className="mb-2 rounded bg-amber-50 p-2 text-xs text-amber-900">
                {fmtExact(rest!)} USDC is over the desk's {fmt(MAX_TRANSFER_WEI, 0)} USDC per-transfer cap. Pay in {plan.length} parts, each a separate transfer of at most 1 USDC ending in the same reference{plan.length > 5 ? `; at 5 USDC per hour that takes about ${Math.ceil(plan.length / 5)} hours` : ""}. The last part is exactly what is left, so the parts add up to the amount due.
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              {split && next !== null && <PayBtn busy={!!busy} onPay={pay} primary mode="part" label="Testnet payment (next part)">Pay next part · {fmtExact(next)}</PayBtn>}
              <PayBtn busy={!!busy} onPay={pay} primary={!split} mode="exact" label="Testnet payment (exact)">{paid > 0n ? "Pay the rest" : "Pay exact"} · {rest !== null ? fmtExact(rest) : ""}</PayBtn>
              {paid === 0n && <PayBtn busy={!!busy} onPay={pay} mode="half" label="Testnet payment (half)">Pay half</PayBtn>}
              <PayBtn busy={!!busy} onPay={pay} mode="over" label="Testnet payment (over)">Overpay</PayBtn>
              <PayBtn busy={!!busy} onPay={pay} mode="unknown" label="Testnet payment (no reference)">Pay without reference</PayBtn>
              {memoPart(due, paid) !== null && <PayBtn busy={!!busy} onPay={pay} mode="memo" label="Testnet payment (memo)">Pay with memo (Arc Memo contract) · {fmtExact(memoPart(due, paid)!)}</PayBtn>}
            </div>
            {room && <p className="mt-2 text-xs text-slate-500">Engine room this hour: {fmtExact(roomLeft!)} of {fmt(HOUR_CAP_WEI, 0)} USDC · desk balance {room.deskBalance} USDC</p>}
          </div>
        </>
      )}

      {intent.rand && !voided && <RandPay id={id} rand={intent.rand} onDone={() => void reload()} />}

      {hourWarn && !done && !voided && <CapBox m={hourWarn} note="From the engine's current room. Nothing was sent." />}
      {cap && <CapBox m={cap} />}
      {busy && <p className="mt-3 text-sm text-sky-700">{busy}… signing, broadcasting and proving on Arc</p>}
      {error && <p className="mt-3 text-sm text-rose-700">{error}</p>}
      {shown && (
        <div className="mt-3 rounded-lg border border-slate-200 p-3 text-sm">
          <div>Last payment{shown.amountWei ? ` ${fmtExact(shown.amountWei)} USDC` : ""} · <a className="font-mono text-sky-700 hover:underline" href={shown.explorerUrl ?? `${EXPLORER}/tx/${shown.txHash}`} target="_blank" rel="noreferrer">{short(shown.txHash)}</a></div>
          <div className="mt-1 flex flex-wrap items-center gap-2">Reconciliation <Pill s={outcome ?? "pending"} /> <span className="text-slate-600">{shown.result?.rule ?? intent.last?.rule}</span>{/memo /.test(shown.result?.rule ?? intent.last?.rule ?? "") && <Pill s="by memo" />}</div>
          {intent.invoiceNumber && intent.invoiceStatus && <div className="mt-1 flex items-center gap-2">Invoice {intent.invoiceNumber} <Pill s={intent.invoiceStatus} /></div>}
          {intent.settlement && intent.last?.txHash === shown.txHash && (
            <div className="mt-2 border-t border-slate-100 pt-2 text-xs text-slate-600">
              <div className="grid grid-cols-3 gap-2 tabular-nums">
                <div>Gross<br /><b>{fmtExact(intent.settlement.gross)}</b></div>
                <div>Fee {(intent.settlement.feeBp / 100).toFixed(2)}%<br /><b>−{fmtExact(intent.settlement.fee)}</b></div>
                <div>Net to merchant<br /><b>{fmtExact(intent.settlement.net)}</b></div>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-2">Settlement <Pill s={intent.settlement.status} />
                {intent.settlement.txHash && <a className="font-mono text-sky-700 hover:underline" href={`${EXPLORER}/tx/${intent.settlement.txHash}`} target="_blank" rel="noreferrer">{short(intent.settlement.txHash)}</a>}
              </div>
              {intent.settlement.reason && <div className="mt-1 text-amber-800">{intent.settlement.reason}</div>}
              <div className="mt-1 text-slate-400">Fee is a demo rate, not a price. Paid to the merchant settlement wallet (testnet routing).</div>
            </div>
          )}
        </div>
      )}
    </Frame>
  );
}

const PILL: Record<string, string> = {
  paid: "bg-emerald-100 text-emerald-800", settled: "bg-emerald-100 text-emerald-800", queued: "bg-amber-100 text-amber-800", matched: "bg-emerald-100 text-emerald-800", overpaid: "bg-amber-100 text-amber-800", policy: "bg-amber-100 text-amber-800",
  partly_paid: "bg-sky-100 text-sky-800", open: "bg-sky-100 text-sky-800", awaiting_payment: "bg-sky-100 text-sky-800",
  exception: "bg-rose-100 text-rose-800", expired: "bg-rose-100 text-rose-800", overdue: "bg-rose-100 text-rose-800", held: "bg-amber-100 text-amber-800", blocked: "bg-rose-100 text-rose-800",
};
const Pill = ({ s }: { s: string }) => <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${PILL[s] ?? "bg-slate-100 text-slate-600"}`}>{s.replace(/_/g, " ")}</span>;

const PayBtn = ({ mode, label, primary, children, busy, onPay }: { mode: string; label: string; primary?: boolean; children: ReactNode; busy: boolean; onPay: (mode: string, label: string) => void }) => (
  <button type="button" disabled={busy} onClick={() => onPay(mode, label)} className={`${primary ? "bg-sky-600 text-white hover:bg-sky-700" : "border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"} rounded-md px-2 py-1 text-xs font-medium disabled:opacity-50`}>{children}</button>
);

const CapBox =({ m, note }: { m: CapMessage; note?: string }) => (
  <div role="alert" className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
    <div className="font-semibold">{m.title}</div>
    <div className="mt-1">{m.text}</div>
    {note && <div className="mt-1 text-xs text-amber-700">{note}</div>}
  </div>
);

/** A value the payer can copy into a wallet, with its label and a copy button. */
function Copy({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  const [done, setDone] = useState(false);
  const copy = () => navigator.clipboard?.writeText(value).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }, () => undefined);
  return (
    <div className="flex min-w-0 items-center gap-2">
      <span className="shrink-0 text-slate-500">{label}</span>
      <code className={`min-w-0 flex-1 break-all rounded bg-slate-50 px-1 ${mono ? "font-mono" : "tabular-nums"}`}>{value}</code>
      <button type="button" onClick={copy} aria-label={`Copy ${label.toLowerCase()}`} className="shrink-0 rounded border border-slate-300 px-1.5 py-0.5 text-slate-700 hover:bg-slate-50">{done ? "Copied" : "Copy"}</button>
      <span className="sr-only" aria-live="polite">{done ? `${label} copied` : ""}</span>
    </div>
  );
}

const Frame = ({ children }: { children: ReactNode }) => (
  <div className={`flex min-h-screen items-start justify-center overflow-x-hidden bg-slate-100 px-4 py-10 font-sans text-slate-800 ${FOCUS}`}><main className="w-full min-w-0 max-w-md rounded-xl border border-slate-200 bg-white p-4 shadow sm:p-6">{children}</main></div>
);

type RandView = NonNullable<IntentView["rand"]>;
async function post(body: Record<string, unknown>) {
  const r = await fetch("/api/poc/action", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error ?? "Failed");
  return j;
}
const newRequestId = () => `rand-${crypto.randomUUID()}`;

/** Pay in rand: SIMULATION, no real rand moves. One request id per payment, kept across a retry so it never pays twice. */
function RandPay({ id, rand, onDone }: { id: string; rand: RandView; onDone: () => void }) {
  const [method, setMethod] = useState<FiatMethod>("instant_eft");
  const [requestId, setRequestId] = useState(newRequestId);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const owed = BigInt(rand.owedCents);
  const pay = async (mode: "exact" | "half") => {
    setBusy(true); setErr(null); setMsg(null);
    try {
      const r = await post({ type: "rand.pay", intentId: id, method, mode, requestId });
      setRequestId(newRequestId());
      setMsg(r.status === "pending" ? `Transfer ${fmtZar(r.amountCents)} to the merchant's bank with the reference ${r.reference}. It is matched when the deposit arrives.` : `Paid ${fmtZar(r.amountCents)} by ${METHOD_LABEL[r.method as FiatMethod].toLowerCase()}.`);
      onDone();
    } catch (e) { setErr((e as Error).message); }
    setBusy(false);
  };
  const deposit = async (reference: string, amountCents: string) => {
    setBusy(true); setErr(null);
    try {
      const r = await post({ type: "rand.deposit", reference, amountCents });
      setMsg(r.payment ? `Deposit ${reference} matched and booked.` : r.reason ?? "Deposit not matched; held in suspense.");
      onDone();
    } catch (e) { setErr((e as Error).message); }
    setBusy(false);
  };
  const last = rand.last;
  return (
    <div className="mt-5 rounded-lg border border-amber-300 bg-amber-50/40 p-3">
      <p className="text-xs font-semibold uppercase tracking-wide text-amber-800">Pay in rand · SIMULATION</p>
      <p className="mb-2 text-xs text-amber-900">No real rand moves: no bank, card network or EFT provider is called. Fees ({(rand.feeBp / 100).toFixed(2)}%) and the rate (R{rand.rate}/USD) are demo values. The merchant is settled in {rand.settleIn === "ZAR" ? "rand on the next business day (T+1)" : "USDC (simulated)"}.</p>
      {owed > 0n && (
        <>
          <fieldset className="mb-2 flex flex-wrap gap-3 text-xs text-slate-700">
            <legend className="sr-only">Payment method</legend>
            {(["instant_eft", "card", "bank_transfer"] as FiatMethod[]).map((m) => (
              <label key={m} className="flex items-center gap-1"><input type="radio" name="rand-method" checked={method === m} onChange={() => setMethod(m)} /> {METHOD_LABEL[m]}</label>
            ))}
          </fieldset>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy} onClick={() => void pay("exact")} className="rounded-md bg-amber-700 px-2 py-1 text-xs font-medium text-white hover:bg-amber-800 disabled:opacity-50">Pay {fmtZar(owed)} (simulated)</button>
            {owed >= 2n && <button type="button" disabled={busy} onClick={() => void pay("half")} className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">Pay half · {fmtZar(owed / 2n)}</button>}
          </div>
        </>
      )}
      {rand.waiting.map((w) => (
        <div key={w.reference} className="mt-2 rounded bg-white p-2 text-xs text-slate-700">
          Waiting for a bank transfer of <b>{fmtZar(w.amountCents)}</b> with reference <span className="font-mono font-semibold">{w.reference}</span>.
          <button type="button" disabled={busy} onClick={() => void deposit(w.reference, w.amountCents)} className="ml-2 rounded border border-slate-300 bg-white px-1.5 py-0.5 font-medium hover:bg-slate-50 disabled:opacity-50">Demo: the bank receives it</button>
        </div>
      ))}
      {last && last.status === "paid" && (
        <p className="mt-2 text-xs text-slate-700">Last rand payment {fmtZar(last.amountCents)} by {METHOD_LABEL[last.method].toLowerCase()}: {last.held ? `${last.held}.` : last.usdcPayout ? `converted to USDC from the on-ramp float; the merchant's USDC payout is ${last.usdcPayout}` : last.valueDate ? `rand payout to the merchant's bank, value date ${last.valueDate} (next business day, simulated)` : "booked"}.</p>
      )}
      {busy && <p className="mt-2 text-xs text-amber-800">Simulating…</p>}
      {msg && <p role="status" className="mt-2 text-xs text-emerald-800">{msg}</p>}
      {err && <p role="alert" className="mt-2 text-xs text-rose-700">{err}</p>}
    </div>
  );
}
