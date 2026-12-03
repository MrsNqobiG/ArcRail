import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { Btn, Card, Empty, Money, PageTitle, Pill, Table, Tabs } from "@/app/ui";
import { api, useBooks, useConfirm } from "@/app/client";
import { billPayOutcome, confirmText, contactName, downloadCsv, EXPLORER, short, type BillPayResult } from "@/app/format";
import { DocForm } from "@/app/DocForm";
import { DocApproval } from "@/app/DocApproval";
import { outstanding, type PurchaseDoc } from "@/lib/poc/books";
import { fmtExact } from "@/lib/poc/money";

export const Route = createFileRoute("/app/purchases")({ component: Purchases });
type Tab = "all" | "draft" | "awaiting_payment" | "overdue" | "paid" | "orders";

function Purchases() {
  const { books, run } = useBooks();
  const confirm = useConfirm();
  const [tab, setTab] = useState<Tab>("awaiting_payment");
  const [creating, setCreating] = useState(false);
  const [sel, setSel] = useState<string[]>([]);
  const [ack, setAck] = useState(false);
  const [refusals, setRefusals] = useState<string[]>([]);
  if (!books) return null;
  const payBills = async (ids: string[], label: string) => {
    setRefusals([]);
    const num = (id: string) => books.purchases.find((p) => p.id === id)?.number ?? id;
    await run(label, async () => {
      const o = billPayOutcome(await api<BillPayResult[]>("purchase.pay", { ids, ack }), num);
      setRefusals(o.problems);
      if (o.failed) throw new Error(ids.length === 1 ? "Nothing was paid." : "Nothing was paid: every bill was refused or held.");
    });
  };
  const today = new Date().toISOString().slice(0, 10);
  const bills = books.purchases.filter((d) => d.kind === "bill");
  const pick: Record<Tab, PurchaseDoc[]> = {
    all: bills, draft: bills.filter((d) => d.status === "draft" || d.status === "awaiting_approval"), awaiting_payment: bills.filter((d) => d.status === "awaiting_payment"),
    overdue: bills.filter((d) => d.status === "awaiting_payment" && d.dueDate < today), paid: bills.filter((d) => d.status === "paid"), orders: books.purchases.filter((d) => d.kind === "purchase_order"),
  };
  const docs = [...pick[tab]].reverse();
  const payable = (d: PurchaseDoc) => d.kind === "bill" && d.status === "awaiting_payment";
  return (
    <div>
      <PageTitle title="Purchases" sub="Bills and purchase orders, paid in USDC through the settlement engine" actions={<>
        <Btn onClick={() => downloadCsv("bills", [["Number", "Supplier", "Due", "Status", "Total USDC"], ...docs.map((d) => [d.number, contactName(books, d.contactId), d.dueDate, d.status, fmtExact(d.total)])])}>Export</Btn>
        <Btn kind="primary" onClick={() => setCreating(true)}>New bill</Btn></>} />
      {creating && <DocForm side="supplier" kinds={[{ id: "bill", label: "Bill" }, { id: "purchase_order", label: "Purchase order" }]} onCancel={() => setCreating(false)} onSave={(d) => run("Save draft", () => api("purchase.create", d))} />}
      {sel.length > 0 && <div className="mb-3 flex flex-wrap items-center gap-3 rounded-md bg-sky-50 px-4 py-2 text-sm text-sky-800">
        {sel.length} selected · total {fmtExact(sel.reduce((s, id) => s + outstanding(books.purchases.find((p) => p.id === id)!), 0n))} USDC
        <Btn small kind="primary" onClick={() => payBills(sel, `Batch pay ${sel.length} bills`).then(() => setSel([]))}>Pay in USDC (testnet)</Btn>
        <Btn small onClick={() => setSel([])}>Clear</Btn></div>}
      <div className="mb-3 rounded-md border border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900">
        <label className="flex items-center gap-2"><input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} /> I understand these are valueless Arc testnet tokens.</label>
        <p className="mt-1">Bills are paid from your operating wallet, where your payouts land, never from the collection wallet customers pay into. Testnet routing: the transfer goes to ArcRail's collection wallet, never to the supplier. Each bill is one transfer of at most 1 USDC.</p>
        {refusals.map((r) => <p key={r} className="mt-1 text-rose-700">{r}</p>)}
      </div>
      <Card>
        <Tabs value={tab} onChange={setTab} tabs={[
          { id: "all", label: "All bills", count: pick.all.length }, { id: "draft", label: "Draft", count: pick.draft.length }, { id: "awaiting_payment", label: "Awaiting payment", count: pick.awaiting_payment.length },
          { id: "overdue", label: "Overdue", count: pick.overdue.length }, { id: "paid", label: "Paid", count: pick.paid.length }, { id: "orders", label: "Purchase orders", count: pick.orders.length },
        ]} />
        <Table caption="Bills and purchase orders" head={[<span className="sr-only">Select</span>, "Number", "From", "Date", "Due", "Amount", "Status", <span className="sr-only">Actions</span>]} num={[5]} empty={<Empty text={tab === "orders" ? "No purchase orders yet." : tab === "awaiting_payment" ? "No bills waiting to be paid." : "No bills here yet."} action={<Btn kind="primary" onClick={() => setCreating(true)}>New bill</Btn>} />} rows={docs.map((d) => [
          payable(d) ? <input type="checkbox" aria-label={`Select ${d.number} for batch payment`} checked={sel.includes(d.id)} onChange={(e) => setSel(e.target.checked ? [...sel, d.id] : sel.filter((x) => x !== d.id))} /> : "",
          <span className="font-medium">{d.number}</span>, contactName(books, d.contactId), d.issueDate, <span className={payable(d) && d.dueDate < today ? "text-rose-600" : ""}>{d.dueDate}</span>,
          <Money v={d.total} />, <Pill s={payable(d) && d.dueDate < today ? "overdue" : d.status} />,
          <div className="flex flex-wrap justify-end gap-1">
            <DocApproval side="purchase" doc={d} />
            {payable(d) && <Btn small onClick={() => payBills([d.id], `Pay ${d.number}`)}>Pay (testnet)</Btn>}
            {payable(d) && <Btn small kind="ghost" onClick={async () => { if (await confirm(confirmText({ action: "markPaid", doc: d, amount: outstanding(d) }), "Mark paid")) await run(`Mark ${d.number} paid from demo wallet`, () => api("purchase.payDemo", { id: d.id })); }}>Mark paid (demo)</Btn>}
            {d.kind === "purchase_order" && d.status === "awaiting_payment" && <Btn small onClick={() => run(`Convert ${d.number}`, () => api("purchase.convert", { id: d.id }))}>Convert to bill</Btn>}
            {d.txHash && <a className="text-xs text-sky-700 hover:underline" href={`${EXPLORER}/tx/${d.txHash}`} target="_blank" rel="noreferrer">{short(d.txHash)}</a>}
          </div>,
        ])} />
        <p className="mt-3 text-xs text-slate-500">Testnet note: live bill payments leave your operating wallet through the eight-stage engine. On testnet the destination is the collection wallet (testnet routing), not the supplier, and each transfer is capped at 1 USDC. Risk rules screen every payout first.</p>
      </Card>
    </div>
  );
}
