/** Rand rails on the Reconcile page: SIMULATION, no real rand moves. Settlement currency, rand payments, T+1 payouts, deposits. */
import { useState } from "react";
import { Btn, Card, Empty, Field, Pill, Table } from "./ui";
import { api, useBooks, useConfirm } from "./client";
import { fmtZar } from "@/lib/poc/fiat/fx";
import { METHOD_LABEL } from "@/lib/poc/fiat/provider";
import { fmtExact } from "@/lib/poc/money";
import { balance } from "@/lib/poc/books";

/** The on-ramp float the merchant keeps in the collection wallet for rand payments settled in USDC (target 1 USDC, one capped transfer). */
const FLOAT_TARGET = 10n ** 18n;

export function RandPanel() {
  const { books, run } = useBooks();
  const confirm = useConfirm();
  const [ref, setRef] = useState("");
  const [amount, setAmount] = useState("");
  const [topMsg, setTopMsg] = useState<string | null>(null);
  if (!books?.fiat) return null;
  const f = books.fiat;
  const inv = (id?: string) => books.sales.find((d) => d.id === id)?.number ?? "";
  const due = f.randSettlements.filter((x) => x.status === "scheduled");
  const float = balance(books, "1060");
  // The top-up is the merchant's own money from the operating wallet, so never ask for more than it holds.
  const operating = balance(books, "1020");
  const want = float < FLOAT_TARGET ? FLOAT_TARGET - float : 0n;
  const topUp = want < operating ? want : operating > 0n ? (operating / 1_000_000_000_000n) * 1_000_000_000_000n : 0n;
  const floatXfers = (books.transfers ?? []).filter((t) => t.kind === "float");
  const inFlight = floatXfers.some((t) => t.status === "sending");
  return (
    <Card title="Rand payments and payouts · SIMULATION" action={<div className="flex flex-wrap items-center gap-2 text-xs">
      <span>Settle the merchant in</span>
      <Btn small kind={f.settleIn === "USDC" ? "primary" : "secondary"} onClick={() => run("Settle in USDC", () => api("fiat.settings", { settleIn: "USDC" }))}>USDC</Btn>
      <Btn small kind={f.settleIn === "ZAR" ? "primary" : "secondary"} onClick={() => run("Settle in rand", () => api("fiat.settings", { settleIn: "ZAR" }))}>Rand (T+1)</Btn>
    </div>}>
      <p className="mb-2 rounded bg-amber-50 p-2 text-xs text-amber-900">
        SIMULATION: no real rand moves. No bank, card network or EFT provider is called; the simulator stands in for one behind a single interface, so a partner can replace it. The rate (R{books.org.rate}/USD, {books.org.rateSource}) and fees are demo values.
        Rand settles to <b>{f.bankAccount}</b> on the next business day (weekends and public holidays skipped). Rand paid in settles in real testnet USDC drawn from the float below.
      </p>
      <h3 className="mb-1 mt-3 text-sm font-semibold text-slate-800">On-ramp float</h3>
      <p className="mb-2 text-xs text-slate-600">
        A rand payment settled in USDC draws its USDC from this float, held in the collection wallet (real testnet USDC; the rand side is simulated). Float now <b>{fmtExact(float)} USDC</b> of a {fmtExact(FLOAT_TARGET)} USDC target. A rand payment larger than the float is refused until it is topped up.
        {topUp > 0n && <> <Btn small kind="primary" disabled={inFlight} onClick={async () => {
          if (!(await confirm(`Top up the on-ramp float with ${fmtExact(topUp)} USDC? One live transfer from the operating wallet to the collection wallet through the engine. Valueless testnet tokens.`, "Top up"))) return;
          setTopMsg(null);
          const r = (await run("Top up float", () => api("transfer.toCollection", { kind: "float", amount: fmtExact(topUp), memo: "On-ramp float top-up", requestId: `float-${floatXfers.length + 1}`, ack: true }))) as
            { refused?: { detail?: string }; sent?: boolean; note?: string; transfer?: { reason?: string; txHash?: string } } | undefined;
          if (r?.refused) setTopMsg(`Not sent: ${r.refused.detail ?? "refused"}`);
          else if (r && !r.sent && r.transfer?.reason) setTopMsg(`Not sent: ${r.transfer.reason}`);
          else if (r?.note) setTopMsg(r.note);
          else if (r?.transfer?.txHash) setTopMsg(`Sent: ${r.transfer.txHash}`);
        }}>{inFlight ? "Top-up in flight…" : `Top up float · ${fmtExact(topUp)} USDC`}</Btn></>}
        {want > 0n && topUp === 0n && <span className="block text-amber-800">The operating wallet is empty in the books, so there is nothing to top up from yet.</span>}
        {want > operating && topUp > 0n && <span className="block text-slate-500">Limited to the {fmtExact(operating)} USDC the operating wallet holds.</span>}
        {topMsg && <span role="status" className="block break-all text-slate-800">{topMsg}</span>}
      </p>
      <h3 className="mb-1 mt-3 text-sm font-semibold text-slate-800">Customer payments in rand</h3>
      <Table caption="Rand payments" head={["When", "Invoice", "Method", "Reference", "Rand", "USDC equiv.", "Fee", "Status", "Settled"]} num={[4, 5, 6]} empty={<Empty text="No rand payments yet. Open an invoice's pay link and choose Pay in rand." />} rows={f.payments.map((p) => [
        new Date(p.createdAt).toLocaleString(), inv(p.invoiceId), METHOD_LABEL[p.method], <span className="font-mono text-xs">{p.reference}</span>,
        fmtZar(p.amountCents), p.status === "paid" ? fmtExact(p.gross) : "", p.status === "paid" ? `−${fmtExact(p.fee)}` : "", <Pill s={p.status} />,
        p.settlementId ? <span className="text-xs">USDC on Arc ({books.settlements?.find((x) => x.id === p.settlementId)?.status})</span> : p.randSettlementId ? <span className="text-xs">rand, {f.randSettlements.find((x) => x.id === p.randSettlementId)?.valueDate}</span> : <span className="text-xs text-slate-400">on payment</span>,
      ])} />
      <h3 className="mb-1 mt-4 text-sm font-semibold text-slate-800">Off-ramp: one EFT to the merchant's bank per business day (T+1)</h3>
      <Table caption="Rand EFTs" head={["Value date", "EFT", "Payments", "Net (rand)", "Net (USDC off-ramped)", "Status"]} num={[3, 4]} empty={<Empty text="No rand payouts. Choose Rand (T+1) above to have the merchant's USDC settlement off-ramped to rand." />} rows={(f.efts ?? []).map((e) => [
        e.valueDate, <span className="font-mono text-xs">{e.id}</span>,
        <span className="text-xs">{e.settlementIds.map((id) => { const x = f.randSettlements.find((r) => r.id === id); return x ? `${inv(x.invoiceId) || (x.source === "usdc" ? "USDC receipt" : "rand payment")} ${fmtZar(x.netCents)}` : id; }).join(" · ")}</span>,
        fmtZar(e.netCents), fmtExact(e.net), <Pill s={e.status} />,
      ])} />
      {due.length > 0 && <p className="mt-2 text-xs text-slate-600">{due.length} payout(s) waiting for their value date; each day's go as one EFT, posted automatically on or after it. <Btn small onClick={() => run("Release due rand payouts", () => api("rand.release"))}>Release due now</Btn></p>}
      <h3 className="mb-1 mt-4 text-sm font-semibold text-slate-800">Simulated bank statement: a deposit arrives</h3>
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Reference"><input value={ref} onChange={(e) => setRef(e.target.value)} placeholder="ARC-INV0001-1" className="rounded border border-slate-300 px-2 py-1 text-sm" /></Field>
        <Field label="Amount (rand)"><input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" placeholder="181.00" className="w-28 rounded border border-slate-300 px-2 py-1 text-sm" /></Field>
        <Btn small disabled={!ref.trim() || !amount.trim()} onClick={() => run("Simulate a bank deposit", () => api("rand.deposit", { reference: ref, amount })).then(() => { setRef(""); setAmount(""); })}>Simulate deposit</Btn>
      </div>
      {f.unmatched.length > 0 && <>
        <h3 className="mb-1 mt-4 text-sm font-semibold text-slate-800">Unmatched deposits (held in suspense)</h3>
        <Table caption="Unmatched deposits" head={["When", "Reference", "Rand", "USDC equiv."]} num={[2, 3]} rows={f.unmatched.map((u) => [new Date(u.at).toLocaleString(), <span className="font-mono text-xs">{u.reference || "(none)"}</span>, fmtZar(u.amountCents), fmtExact(u.amount)])} />
      </>}
    </Card>
  );
}
