/** Move the merchant's own money from the operating wallet to the collection wallet, once, with a stable request id. */
import { useState } from "react";
import { Btn, Card, Field } from "./ui";
import { api, useBooks, useConfirm } from "./client";
import { EXPLORER, short } from "./format";
import { balance, shortfallAfterQueued } from "@/lib/poc/books";
import { fmtExact, usdc } from "@/lib/poc/money";

const newId = () => `move-${new Date().toISOString().replace(/[-:.TZ]/g, "")}`;

export function MoveToCollection() {
  const { books, run } = useBooks();
  const confirm = useConfirm();
  const [requestId, setRequestId] = useState(newId);
  const [amount, setAmount] = useState("");
  const [memo, setMemo] = useState("");
  const [ack, setAck] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  if (!books) return null;

  const collection = balance(books, "1000");
  const operating = balance(books, "1020");
  const queued = (books.settlements ?? []).filter((x) => x.status === "queued").reduce((t, x) => t + BigInt(x.net), 0n);
  const need = shortfallAfterQueued(collection, queued);
  let parsed: bigint | null = null;
  try { parsed = amount ? usdc(amount) : null; } catch { parsed = null; }
  const input = "w-full min-w-0 rounded border border-slate-300 px-2 py-1.5 text-sm text-slate-800";

  const send = async () => {
    if (!parsed || parsed <= 0n) return;
    const ok = await confirm(`Move ${fmtExact(parsed)} USDC from the operating wallet to the collection wallet? This is one testnet transfer, sent once.`, "Move");
    if (!ok) return;
    const r = (await run("Move to collection wallet", () => api("transfer.toCollection", { amount, memo, requestId, ack }))) as
      { sent?: boolean; note?: string; transfer?: { txHash?: string; status?: string; reason?: string }; refused?: { detail: string } } | undefined;
    if (!r) return;
    if (r.refused) setResult(`Not sent: ${r.refused.detail}`);
    else if (r.note) setResult(r.note);
    else if (r.sent) { setResult(`Sent${r.transfer?.txHash ? `: ${r.transfer.txHash}` : ""}`); setRequestId(newId()); setAmount(""); setMemo(""); }
    else setResult(`Not sent${r.transfer?.reason ? `: ${r.transfer.reason}` : ""}`);
  };

  return (
    <Card title="Move money to the collection wallet">
      <p className="mb-3 text-sm text-slate-600">
        Moves the merchant's own money from the operating wallet (1020) to the collection wallet (1000), for example to cover payouts already queued.
        On testnet this is the desk's other wallet. It goes through the desk's engine and caps, and a second click never sends twice.
      </p>
      <dl className="mb-3 grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
        <div><dt className="text-xs text-slate-500">Operating wallet</dt><dd className="tabular-nums">{fmtExact(operating)}</dd></div>
        <div><dt className="text-xs text-slate-500">Collection wallet (ledger)</dt><dd className="tabular-nums">{fmtExact(collection)}</dd></div>
        <div><dt className="text-xs text-slate-500">Payouts queued</dt><dd className="tabular-nums">{fmtExact(queued)}</dd></div>
        <div><dt className="text-xs text-slate-500">Needed to cover them</dt><dd className="tabular-nums font-medium">{fmtExact(need)}</dd></div>
      </dl>
      {need > 0n && <p className="mb-2 text-sm">
        <button className="text-sky-700 underline" onClick={() => { setAmount(fmtExact(need)); setMemo(memo || "Cover queued payouts: rest of the fees BILL-0005 used before the funds fix"); }}>Use {fmtExact(need)} USDC</button>
      </p>}
      <div className="grid gap-2 sm:grid-cols-[10rem_1fr]">
        <Field label="Amount (USDC)"><input className={`${input} text-right tabular-nums`} inputMode="decimal" placeholder="0.00" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
        <Field label="Memo (shown in the ledger)"><input className={input} placeholder="Why this money is moving" value={memo} onChange={(e) => setMemo(e.target.value)} /></Field>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-1.5 text-sm"><input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} /> Testnet tokens, no value</label>
        <Btn kind="primary" disabled={!parsed || parsed <= 0n || !memo.trim() || !ack} onClick={() => void send()}>Move to collection wallet</Btn>
        <span className="text-xs text-slate-500">Request id <span className="font-mono">{requestId}</span></span>
      </div>
      {result && <p className="mt-2 break-all text-sm" role="status">
        {result.startsWith("Sent: 0x") ? <>Sent: <a className="font-mono text-sky-700 underline" href={`${EXPLORER}/tx/${result.slice(6)}`} target="_blank" rel="noopener noreferrer">{short(result.slice(6))}</a></> : result}
      </p>}
    </Card>
  );
}
