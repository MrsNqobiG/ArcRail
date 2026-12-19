/**
 * "Where your USDC is": every unit in the collection wallet with its owner and the Arc transactions behind it, tied
 * to the wallet's live balance on chain, at any past day; plus "follow the money" for any invoice, bill or tx hash.
 */
import { useEffect, useState } from "react";
import { Card, Money } from "@/app/ui";
import { get } from "@/app/client";
import { EXPLORER, short } from "@/app/format";
import type { Books } from "@/lib/poc/books";
import { followMoney, moneyMap } from "@/lib/poc/moneymap";
import { fmtExact } from "@/lib/poc/money";

const today = () => new Date().toISOString().slice(0, 10);
const Tx = ({ h }: { h: string }) => <a className="font-mono text-xs text-sky-700 hover:underline" href={`${EXPLORER}/tx/${h}`} target="_blank" rel="noreferrer">{short(h)}</a>;
const Addr = ({ a }: { a?: string }) => (a ? <a className="font-mono text-xs text-sky-700 hover:underline" href={`${EXPLORER}/address/${a}`} target="_blank" rel="noreferrer">{short(a)}</a> : null);

export function WhereMoneyIs({ books }: { books: Books }) {
  const [day, setDay] = useState(today());
  const [chain, setChain] = useState<{ collection?: bigint; operating?: bigint; block?: string; blockTime?: string; error?: string; day: string } | null>(null);
  const [q, setQ] = useState("");
  useEffect(() => {
    // Today: the live balances, every 15 s. A past day: the balances at that day's last Arc block (read once).
    const past = day < today();
    let stop = false;
    const read = () => get<{ collection: string | null; operating: string | null; block?: string; blockTime?: string; error?: string }>(past ? `wallets?day=${day}` : "wallets")
      .then((r) => { if (!stop) setChain({ day, collection: r.collection === null ? undefined : BigInt(r.collection), operating: r.operating === null ? undefined : BigInt(r.operating), block: r.block, blockTime: r.blockTime, error: r.error }); })
      .catch((e: Error) => { if (!stop) setChain({ day, error: e.message }); });
    setChain(null); read();
    const t = past ? undefined : setInterval(read, 15000);
    return () => { stop = true; if (t) clearInterval(t); };
  }, [day]);
  const live = day === today();
  const ready = chain && chain.day === day ? chain : null;
  const m = moneyMap(books, day, ready ? { collection: ready.collection, operating: ready.operating } : {});
  const c = m.collection;
  const found = q.trim() ? followMoney(books, q) : null;
  const input = "rounded border border-slate-300 px-2 py-1.5 text-sm";
  return (
    <Card title="Where your USDC is" className="lg:col-span-4" action={<label className="text-xs text-slate-500">As at <input type="date" className={input} value={day} max={today()} onChange={(e) => setDay(e.target.value || today())} /></label>}>
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <h3 className="text-sm font-medium">Collection wallet <Addr a={m.wallets.collection} /> <span className="font-normal text-slate-500">· customers pay in here</span></h3>
          <table className="mt-2 w-full text-sm">
            <caption className="sr-only">What the collection wallet holds and whose it is</caption>
            <thead><tr className="text-left text-xs uppercase text-slate-500"><th scope="col" className="py-1">Part</th><th scope="col">Whose</th><th scope="col" className="text-right">USDC</th><th scope="col" className="pl-3">On Arc</th></tr></thead>
            <tbody>
              {c.parts.filter((p) => p.amount !== 0n || p.key === "yours_free").map((p) => (
                <tr key={p.key} className="border-t border-slate-100 align-top">
                  <td className="py-1.5"><span className="font-medium">{p.label}</span><span className="block text-xs text-slate-500">{p.why}</span></td>
                  <td className="py-1.5 text-xs text-slate-600">{p.owner}</td>
                  <td className="py-1.5 text-right"><Money v={p.amount} zar={false} /></td>
                  <td className="py-1.5 pl-3"><div className="flex max-w-56 flex-wrap gap-x-2">{p.txs.slice(0, 4).map((h) => <Tx key={h} h={h} />)}{p.txs.length > 4 && <span className="text-xs text-slate-500">+{p.txs.length - 4} more</span>}</div></td>
                </tr>
              ))}
              <tr className="border-t border-slate-300 font-semibold"><td className="py-1.5">Should be on chain</td><td /><td className="text-right"><Money v={c.expectedOnChain} zar={false} /></td><td /></tr>
              <tr className="font-semibold"><td className="py-1.5">{live ? "On chain now" : <>On chain at the end of {day}{ready?.block && <span className="block text-xs font-normal text-slate-500">Arc block <a className="text-sky-700 hover:underline" href={`${EXPLORER}/block/${ready.block}`} target="_blank" rel="noreferrer">{ready.block}</a>{ready.blockTime && ` · ${ready.blockTime.slice(0, 19).replace("T", " ")} UTC`}</span>}</>}</td><td /><td className="text-right">{c.onChain !== undefined ? <Money v={c.onChain} zar={false} /> : "—"}</td>
                <td className="pl-3 text-xs">{ready?.error && c.ties === undefined ? <span className="font-normal text-rose-700">{ready.error}</span> : c.ties === undefined ? <span className="font-normal text-slate-500">Reading Arc…</span> : c.ties ? <span className="text-emerald-700">Ties to the unit</span> : <span className="text-rose-700">Differs by {fmtExact(c.difference!)}</span>}</td></tr>
            </tbody>
          </table>
          {live && c.ties === false && <p className="mt-1 text-xs text-slate-500">A difference usually means a transfer the books have not synced yet: press Sync wallet. If it stays, it shows on Reconcile.</p>}
        </div>
        <div className="space-y-3 text-sm">
          <div>
            <h3 className="font-medium">Operating wallet <Addr a={m.wallets.operating} /></h3>
            <p className="text-xs text-slate-500">Your payouts land here; bills are paid from it.</p>
            <dl className="mt-1 space-y-1">
              <div className="flex justify-between"><dt className="text-slate-500">Yours, per the books</dt><dd><Money v={m.operating.ledger} zar={false} tidy /></dd></div>
              {m.operating.onChain !== undefined && <div className="flex justify-between"><dt className="text-slate-500">{live ? "On chain now" : "On chain that day"}</dt><dd><Money v={m.operating.onChain} zar={false} tidy /></dd></div>}
            </dl>
            {m.operating.onChain !== undefined && m.operating.difference !== 0n && <p className="text-xs text-slate-500">On testnet this is also the desk's wallet, so it can hold test funds and gas beyond your payouts.</p>}
          </div>
          <div>
            <h3 className="font-medium">On its way to you</h3>
            {m.waiting.length === 0 && m.inFlight.length === 0 ? <p className="text-xs text-slate-500">Nothing waiting.</p> : (
              <ul className="space-y-1 text-xs">
                {m.waiting.map((x) => <li key={x.receiptTx}>{x.what}: <span className="tabular-nums">{fmtExact(x.amount)}</span> · {x.status} since {x.since.slice(0, 16).replace("T", " ")}{x.note && <span className="block text-slate-500">{x.note}</span>} <Tx h={x.receiptTx} /></li>)}
                {m.inFlight.map((x, i) => <li key={i}>{x.what}: <span className="tabular-nums">{fmtExact(x.amount)}</span> · sending since {x.since.slice(0, 16).replace("T", " ")}</li>)}
              </ul>
            )}
          </div>
          <dl className="space-y-1 border-t border-slate-100 pt-2">
            <div className="flex justify-between"><dt className="text-slate-500">Yours on Arc</dt><dd className="font-semibold"><Money v={m.yoursOnChain} zar={false} tidy /></dd></div>
            {m.demo.ledger !== 0n && <div className="flex justify-between text-xs"><dt className="text-slate-500">Demo history (books only, not on chain)</dt><dd><Money v={m.demo.ledger} zar={false} tidy /></dd></div>}
            <div className="flex justify-between"><dt className="text-slate-500">Customers still owe you</dt><dd><Money v={m.owedToYou.total} zar={false} tidy /></dd></div>
            <div className="flex justify-between"><dt className="text-slate-500">You still owe suppliers</dt><dd><Money v={m.youOwe.total} zar={false} tidy /></dd></div>
          </dl>
        </div>
      </div>
      <div className="mt-4 border-t border-slate-100 pt-3">
        <label className="text-sm font-medium">Follow the money <input className={`${input} ml-2 w-full max-w-md font-normal`} placeholder="Invoice or bill number, or an Arc transaction hash" value={q} onChange={(e) => setQ(e.target.value)} /></label>
        {q.trim() && !found && <p className="mt-2 text-sm text-slate-500">Nothing in the books matches that.</p>}
        {found && (
          <div className="mt-2 rounded border border-slate-200 bg-slate-50 p-3 text-sm">
            <p className="font-medium">{found.title}: {fmtExact(found.amount)} USDC</p>
            <p className="mt-1 text-slate-700">{found.summary}</p>
            <ul className="mt-2 space-y-1">{found.parts.map((p, i) => <li key={i} className="flex flex-wrap justify-between gap-2"><span>{p.label}{p.at && <span className="text-slate-500"> · {p.at.slice(0, 16).replace("T", " ")}</span>} {p.tx && <Tx h={p.tx} />}</span><span className="tabular-nums">{fmtExact(p.amount)}</span></li>)}</ul>
            {found.receipts.length > 0 && found.kind === "invoice" && (
              <ul className="mt-2 space-y-1 border-t border-slate-200 pt-2 text-xs">{found.receipts.map((r) => (
                <li key={r.tx}>Received {fmtExact(r.amount)} on {r.at.slice(0, 10)} <Tx h={r.tx} /> → {r.payout ? <>fee {fmtExact(r.fee)}, {r.payout.status === "settled" ? "paid out" : `payout ${r.payout.status}`} {fmtExact(r.payout.net)} {r.payout.tx && <Tx h={r.payout.tx} />}</> : r.status}</li>
              ))}</ul>
            )}
          </div>
        )}
      </div>
    </Card>
  );
}
