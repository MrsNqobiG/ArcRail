import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { Btn, Card, Empty, Field, Money, PageTitle, Pill, Table } from "@/app/ui";
import { api, useBooks, useConfirm } from "@/app/client";
import { confirmText, EXPLORER, short } from "@/app/format";
import { balance, type Books, arcrailNetFees, payoutGas, batchShare, payoutGasNow } from "@/lib/poc/books";
import { instantLine } from "@/lib/poc/settlerules";
import { fmtExact } from "@/lib/poc/money";
import { LivePayments } from "@/app/LivePayments";
import { RandPanel } from "@/app/RandPanel";

const RULE_TARGETS = (b: Books) => b.accounts.filter((a) => ["income", "expense", "equity"].includes(a.type) || a.code === "2200");

export const Route = createFileRoute("/app/reconcile")({ component: Reconcile });

/** Xero's bank reconciliation, for a wallet: every on-chain movement is matched, resolved by a rule, held, or raised. */
function Reconcile() {
  const { books, run } = useBooks();
  const confirm = useConfirm();
  const [ack, setAck] = useState(false);
  const [rule, setRule] = useState({ name: "", from: "", min: "", max: "", account: "4100", contactId: "" });
  if (!books) return null;
  const stls = (books.settlements ?? []).slice().reverse();
  const queued = stls.filter((x) => x.status === "queued" && !x.batchId);
  // Rule 4: price it first (gas at today's fee), show it, then send at that price only if the merchant confirms.
  const instantNow = async (id: string) => {
    const q = (await run("Price an instant payout", () => api("payout.instantQuote"))) as { price: string } | undefined;
    if (!q) return;
    if (!(await confirm(`Send this payout now instead of with its batch? The instant payout fee is ${fmtExact(q.price)} USDC (gas at today's fee), taken from the payout. Valueless testnet tokens.`, "Pay now"))) return;
    await run("Instant payout", () => api("payout.instant", { id, price: q.price, ack: true }));
  };
  const openBatches = (books.batches ?? []).filter((x) => x.status === "open");
  const input = "w-full min-w-0 rounded border border-slate-300 px-2 py-1.5 text-sm text-slate-800";
  const open = books.exceptions.filter((e) => !e.resolvedAt);
  const held = books.observed.filter((o) => o.outcome === "held");
  const moves = books.observed.filter((o) => o.rule !== "before first sync (opening balance)").slice().reverse();
  const last = books.closes.at(-1);
  const intentLabel = (id: string) => { const i = books.intents.find((x) => x.id === id); return i ? `${i.label} · due ${fmtExact(BigInt(i.due) - BigInt(i.paid))}` : id; };
  return (
    <div className="space-y-5">
      <PageTitle title="Reconcile: collection wallet" sub={<><span className="break-all font-mono text-xs">{books.org.collectionWallet}</span> · Arc testnet</>} actions={<>
        <Btn onClick={() => run("Sync wallet", () => api("sync"))}>Sync now</Btn>
        <Btn kind="primary" onClick={() => run("Daily close", () => api("close.run"))}>Run daily close</Btn></>} />
      <LivePayments />
      <div className="grid gap-4 md:grid-cols-3">
        <Card title="Balance in ArcRail"><Money v={balance(books, "1000")} className="text-2xl font-semibold" /></Card>
        <Card title="Last close">{last ? <div><div className={last.ok ? "text-lg font-semibold text-emerald-700" : "text-lg font-semibold text-rose-700"}>{last.ok ? "Balanced to the last unit" : `Difference ${fmtExact(last.difference)} USDC`}</div><div className="text-xs text-slate-500">On chain {fmtExact(last.onChain)} · ledger {fmtExact(last.ledger)} · {new Date(last.at).toLocaleString()}</div></div> : <p className="text-sm text-slate-500">Run the close to prove on-chain and ledger balances agree.</p>}</Card>
        <Card title="To do"><div className="text-sm"><b>{open.length}</b> exceptions · <b>{held.length}</b> risk holds</div></Card>
      </div>

      {open.length > 0 && <Card title="Exceptions: needs a decision">
        <Table caption="Open exceptions" head={["Transaction", "Amount", "What happened", "Suggested match", <span className="sr-only">Actions</span>]} num={[1]} rows={open.map((e) => {
          const o = books.observed.find((x) => x.txHash === e.txHash)!;
          return [<a className="font-mono text-sky-700" href={`${EXPLORER}/tx/${e.txHash}`} target="_blank" rel="noreferrer">{short(e.txHash)}</a>, <Money v={o.amount} />, <span>{e.reason}<span className="block text-xs text-slate-400">From {short(o.from)}</span></span>,
            <div className="space-y-1">{e.suggestions.length ? e.suggestions.map((s) => <div key={s} className="flex items-center gap-2 text-xs"><span>{intentLabel(s)}</span><Btn small kind="primary" onClick={() => run("Match", () => api("exception.resolve", { id: e.id, intentId: s }))}>Match</Btn></div>) : <span className="text-xs text-slate-400">No likely match</span>}</div>,
            <div className="flex flex-col gap-1"><Btn small onClick={() => run("Keep in suspense", () => api("exception.resolve", { id: e.id, note: "Reviewed: kept in suspense" }))}>Mark reviewed</Btn>
              {o.direction === "in" && <Btn small onClick={() => setRule({ ...rule, from: o.from, name: rule.name || `Receipts from ${short(o.from)}` })}>Create rule</Btn>}
              {o.direction === "out" && o.to === books.settlement?.wallet && !(books.refunds ?? []).some((r) => r.excId === e.id) && <Btn small kind="primary" onClick={() => run("Mark as duplicate payout", () => api("payout.markDuplicate", { excId: e.id }))}>Mark as duplicate payout</Btn>}</div>];
        })} />
      </Card>}

      <Card title="Bank rules: code receipts with no payment reference" action={<Btn small onClick={() => run("Apply rules", () => api("rule.apply"))}>Apply to suspense</Btn>}>
        <p className="mb-3 text-xs text-slate-500">Checked in order, after payment references and risk holds. A receipt matching a rule is coded straight to its account instead of suspense (2150).</p>
        <Table caption="Bank rules" head={["Rule", "From wallet", "Amount range", "Code to", "Contact", <span className="sr-only">Actions</span>]} empty={<Empty text="No rules yet. Add one below, or use Create rule on an exception." />} rows={(books.rules ?? []).map((r) => [
          r.name, r.from ? <span className="font-mono text-xs">{short(r.from)}</span> : "Any", `${r.min ? fmtExact(r.min) : "0"} – ${r.max ? fmtExact(r.max) : "any"}`,
          `${r.account} ${books.accounts.find((a) => a.code === r.account)?.name ?? ""}`, r.contactId ? books.contacts.find((c) => c.id === r.contactId)?.name ?? r.contactId : "—",
          <Btn small kind="danger" onClick={async () => { if (await confirm(confirmText({ action: "deleteRule", name: r.name }), "Delete")) await run("Delete rule", () => api("rule.delete", { id: r.id })); }}>Delete</Btn>,
        ])} />
        <div className="mt-3 grid gap-2 sm:grid-cols-2 md:grid-cols-7">
          <Field label="Rule name"><input className={input} placeholder="e.g. Market stall takings" value={rule.name} onChange={(e) => setRule({ ...rule, name: e.target.value })} /></Field>
          <Field label="From wallet (optional)" className="md:col-span-2"><input className={`${input} font-mono`} placeholder="0x…" value={rule.from} onChange={(e) => setRule({ ...rule, from: e.target.value })} /></Field>
          <Field label="Min USDC"><input className={`${input} text-right tabular-nums`} inputMode="decimal" placeholder="0" value={rule.min} onChange={(e) => setRule({ ...rule, min: e.target.value })} /></Field>
          <Field label="Max USDC"><input className={`${input} text-right tabular-nums`} inputMode="decimal" placeholder="any" value={rule.max} onChange={(e) => setRule({ ...rule, max: e.target.value })} /></Field>
          <Field label="Code to account"><select className={input} value={rule.account} onChange={(e) => setRule({ ...rule, account: e.target.value })}>{RULE_TARGETS(books).map((a) => <option key={a.code} value={a.code}>{a.code} {a.name}</option>)}</select></Field>
          <Field label="Contact"><select className={input} value={rule.contactId} onChange={(e) => setRule({ ...rule, contactId: e.target.value })}><option value="">No contact</option>{books.contacts.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
        </div>
        <div className="mt-2 flex justify-end"><Btn kind="primary" small onClick={() => run("Save rule", () => api("rule.create", rule)).then((r) => { if (r) setRule({ name: "", from: "", min: "", max: "", account: "4100", contactId: "" }); })}>Save rule</Btn></div>
      </Card>

      {held.length > 0 && <Card title="Risk holds">
        <Table caption="Risk holds" head={["Transaction", "Amount", "Why it was held", <span className="sr-only">Actions</span>]} num={[1]} rows={held.map((o) => [<span className="font-mono">{short(o.txHash)}</span>, <Money v={o.amount} />, o.rule, <Btn small kind="primary" onClick={() => run("Release", () => api("held.release", { txHash: o.txHash }))}>Approve and release</Btn>])} />
      </Card>}

      {(books.refunds ?? []).length > 0 && <Card title="Duplicate payouts: refunds" action={<label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} /> Valueless testnet tokens</label>}>
        <p className="mb-2 text-xs text-slate-500">A payout sent twice is refunded with one transfer back from the merchant settlement wallet (testnet routing) to the collection wallet. It is saved as sending before it is signed, and never sent twice.</p>
        <Table caption="Duplicate payout refunds" head={["Duplicate transfer", "Amount", "Of payout", "Status", "Refund", <span className="sr-only">Actions</span>]} num={[1]} rows={(books.refunds ?? []).slice().reverse().map((r) => [
          <a className="font-mono text-sky-700" href={`${EXPLORER}/tx/${r.duplicateTx}`} target="_blank" rel="noreferrer">{short(r.duplicateTx)}</a>, <span className="tabular-nums">{fmtExact(r.amount)}</span>, r.settlementId ?? "—", <Pill s={r.status} />,
          r.txHash ? <a className="font-mono text-sky-700" href={`${EXPLORER}/tx/${r.txHash}`} target="_blank" rel="noreferrer">{short(r.txHash)}</a> : <span className="text-xs text-amber-800">{r.reason ?? (r.status === "sending" ? "In flight: waiting for the engine or the chain" : "")}</span>,
          r.status === "due" ? <Btn small kind="primary" onClick={() => run("Refund duplicate payout", () => api("payout.refund", { refundId: r.id, ack }))}>Refund duplicate payout</Btn> : "",
        ])} />
      </Card>}

      <Card title="Settlements: payouts to the merchant" action={(queued.length > 0 || openBatches.length > 0) && <div className="flex flex-wrap items-center gap-2 text-xs">
        <label className="flex items-center gap-1"><input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} /> Valueless testnet tokens</label>
        <Btn small kind="primary" onClick={() => run("Settle queued now", () => api("settle.queued", { ack }))}>Settle queued now ({queued.length})</Btn>
        {openBatches.length > 0 && <Btn small onClick={() => run("Pay batches now", () => api("batch.payNow", { ack }))}>Pay batches now ({openBatches.length})</Btn>}</div>}>
        <p className="mb-2 text-xs text-slate-500">Each matched receipt is paid out straight away, net of a {((books.settlement?.feeBp ?? 0) / 100).toFixed(2)}% fee (demo rate, not a price), to the merchant settlement wallet (testnet routing) {books.settlement ? short(books.settlement.wallet) : ""}. Payouts go one transfer each through the engine; a cap refusal leaves the payout queued.</p>
        {(() => {
          const gas = payoutGasNow(books), q = books.settlement?.gasQuote;
          return <p className="mb-2 text-xs text-slate-500">
            <b className="text-slate-700">Instant above {fmtExact(instantLine(books.settlement?.feeBp ?? 0, gas))} USDC at today's fee</b>: a payment pays out on its own when its gas ({fmtExact(gas)} USDC{q ? ` at ${(Number(BigInt(q.perGas) / 10n ** 6n) / 1000).toFixed(3)} gwei, ${q.source === "circle" ? "Circle's low fee" : "local estimate"}` : ", local floor estimate"}) is at most a third of ArcRail's fee on it. Smaller ones are batched into one transfer, paid every {Math.round((books.settlement?.batchIntervalSec ?? 900) / 60)} minutes or once the batch's fees cover its gas{books.settlement?.autoBatchPayouts ? " (automatic)" : " (when you press Pay batches now or Settle queued now, or with the next payment)"}. ArcRail pays the gas. A batched payout can be sent now for a flat fee that covers its gas.
          </p>;
        })()}
        <Table caption="Settlements" head={["Received", "Receipt", "For", "Gross", "Fee", "Net", "Batch", "Status", "Payout"]} num={[3, 4, 5]} empty={<Empty text="No payouts yet. Each paid invoice is settled here automatically; send a pay link from Sales to see one." />} rows={stls.map((x) => [
          new Date(x.queuedAt).toLocaleString(), <a className="font-mono text-sky-700" href={`${EXPLORER}/tx/${x.receiptTx}`} target="_blank" rel="noreferrer">{short(x.receiptTx)}</a>,
          books.sales.find((d) => d.id === x.invoiceId)?.number ?? books.intents.find((i) => i.id === x.intentId)?.label ?? "",
          <span className="tabular-nums">{fmtExact(x.gross)}</span>, <span className="tabular-nums">−{fmtExact(x.fee)}</span>, <span className="tabular-nums font-medium">{fmtExact(x.net)}</span>,
          (() => { const sh = batchShare(books, x); return sh ? <span className="text-xs text-slate-600">{sh.batchId}: {fmtExact(sh.share)} of {fmtExact(sh.batchNet)} ({sh.payments} payments)</span> : <span className="text-xs text-slate-400">instant</span>; })(),
          <span className="flex flex-wrap items-center gap-1"><Pill s={x.status} />{x.status === "queued" && x.batchId && <Btn small onClick={() => void instantNow(x.id)}>Instant payout</Btn>}{x.instantFee && <span className="text-xs text-slate-500">instant fee {fmtExact(x.instantFee)}</span>}</span>,
          x.txHash ? <a className="font-mono text-sky-700" href={`${EXPLORER}/tx/${x.txHash}`} target="_blank" rel="noreferrer">{short(x.txHash)}</a> : <span className="text-xs text-amber-800">{x.reason ?? "Waiting to be sent"}</span>,
        ])} />
        {stls.length > 0 && <p className="mt-2 text-xs text-slate-600 tabular-nums">Total gross {fmtExact(stls.reduce((t, x) => t + BigInt(x.gross), 0n))} · fees {fmtExact(stls.reduce((t, x) => t + BigInt(x.fee), 0n))} · paid out {fmtExact(stls.filter((x) => x.status === "settled").reduce((t, x) => t + BigInt(x.net), 0n))} USDC<span className="block">ArcRail's net fees (fees less payout gas): {fmtExact(arcrailNetFees(books))} USDC · payout gas {fmtExact(payoutGas(books))} USDC, paid by ArcRail</span></p>}
      </Card>

      <RandPanel />

      <Card title="Wallet transactions">
        <Table caption="Wallet transactions" head={["Date", "Transaction", "Direction", "Amount", "Result", "Rule applied"]} num={[3]} empty={<Empty text="No transactions since the first sync. Send a pay link from Sales and pay it to see one arrive." />} rows={moves.map((o) => [
          new Date(o.at).toLocaleString(), <a className="font-mono text-sky-700" href={`${EXPLORER}/tx/${o.txHash}`} target="_blank" rel="noreferrer">{short(o.txHash)}</a>, o.direction === "in" ? "Received" : "Spent",
          <Money v={o.amount} zar={false} />, o.outcome ? <Pill s={o.outcome} /> : <Pill s="open" />, <span className="text-xs text-slate-600">{o.rule}{o.gas && <span className="block text-slate-400">gas {fmtExact(o.gas)} USDC</span>}</span>,
        ])} />
      </Card>

      <Card title="Risk decisions (audit log)">
        <Table caption="Risk decisions" head={["When", "Subject", "Kind", "Decision", "Score", "Reasons"]} num={[4]} empty={<Empty text="No risk decisions yet. Every receipt and payout is screened and logged here." />} rows={books.decisions.slice(-15).reverse().map((d) => [new Date(d.at).toLocaleTimeString(), <span className="font-mono text-xs">{short(d.subject)}</span>, d.kind, <Pill s={d.decision} />, d.score, <span className="text-xs">{d.reasons.join("; ")}</span>])} />
      </Card>
    </div>
  );
}
