import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { Btn, Card, Empty, Money, PageTitle, Pill, Table, Tabs } from "@/app/ui";
import { api, useBooks, useConfirm } from "@/app/client";
import { contactName, downloadCsv, EXPLORER, short } from "@/app/format";
import { DocForm } from "@/app/DocForm";
import { DocApproval } from "@/app/DocApproval";
import { confirmText } from "@/app/format";
import { fmtQty, lineNet, outstanding, qty4Of, WRITE_OFF_LIMIT, type SalesDoc, type Settlement } from "@/lib/poc/books";
import { fmtExact } from "@/lib/poc/money";
import { fmtZar } from "@/lib/poc/fiat/fx";

/** A request's public pay link: its id plus the secret that lets a customer open it without the test key. */
const payHref = (i: { id: string; secret?: string }) => `/pay/${i.id}${i.secret ? `?s=${i.secret}` : ""}`;
import { nextRepeat } from "@/lib/poc/xero";

export const Route = createFileRoute("/app/sales")({ component: Sales });

type Tab = "all" | "draft" | "awaiting_payment" | "overdue" | "paid" | "repeating" | "quotes" | "credit_notes";

function Sales() {
  const { books, run } = useBooks();
  const confirm = useConfirm();
  const [tab, setTab] = useState<Tab>("all");
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  if (!books) return null;
  const inv = books.sales.filter((d) => d.kind === "invoice");
  const pick: Record<Tab, SalesDoc[]> = {
    all: inv, draft: inv.filter((d) => d.status === "draft" || d.status === "awaiting_approval"),
    awaiting_payment: inv.filter((d) => d.status === "awaiting_payment" || d.status === "partly_paid"), overdue: inv.filter((d) => d.status === "overdue"),
    paid: inv.filter((d) => d.status === "paid"), repeating: inv.filter((d) => d.repeating || d.repeatOf), quotes: books.sales.filter((d) => d.kind === "quote"), credit_notes: books.sales.filter((d) => d.kind === "credit_note"),
  };
  const docs = [...pick[tab]].reverse();
  const shareLink = async (d: SalesDoc) => {
    const r = (await run("Share online invoice", () => api<{ token: string }>("invoice.share", { id: d.id }))) as { token: string } | undefined;
    if (r) window.open(`/i/${r.token}`, "_blank");
  };
  const payLink = async (d: SalesDoc) => {
    const i = (await run("Create pay link", () => api<{ id: string; secret?: string }>("sales.payLink", { id: d.id }))) as { id: string; secret?: string } | undefined;
    if (i) window.open(payHref(i), "_blank");
  };
  return (
    <div>
      <PageTitle title="Sales" sub="Invoices, quotes and credit notes, paid in USDC on Arc" actions={<>
        <Btn onClick={() => downloadCsv("invoices", [["Number", "Contact", "Issued", "Due", "Status", "Total USDC", "Due USDC"], ...docs.map((d) => [d.number, contactName(books, d.contactId), d.issueDate, d.dueDate, d.status, fmtExact(d.total), fmtExact(outstanding(d))])])}>Export</Btn>
        {tab === "repeating" && <Btn onClick={() => run("Generate due repeating invoices", () => api("repeating.generate"))}>Generate due</Btn>}
        <Btn kind="primary" onClick={() => setCreating(true)}>New invoice</Btn></>} />
      {creating && <DocForm side="customer" kinds={[{ id: "invoice", label: "Invoice" }, { id: "quote", label: "Quote" }, { id: "credit_note", label: "Credit note" }]} onCancel={() => setCreating(false)} onSave={(d) => run("Save draft", () => api("sales.create", d))} />}
      <Card>
        <Tabs value={tab} onChange={setTab} tabs={[
          { id: "all", label: "All invoices", count: pick.all.length }, { id: "draft", label: "Draft", count: pick.draft.length },
          { id: "awaiting_payment", label: "Awaiting payment", count: pick.awaiting_payment.length }, { id: "overdue", label: "Overdue", count: pick.overdue.length },
          { id: "paid", label: "Paid", count: pick.paid.length }, { id: "repeating", label: "Repeating", count: pick.repeating.length },
          { id: "quotes", label: "Quotes", count: pick.quotes.length }, { id: "credit_notes", label: "Credit notes", count: pick.credit_notes.length },
        ]} />
        <Table caption="Sales documents" head={["Number", "To", "Date", "Due", "Paid", "Due now", "Status", <span className="sr-only">Actions</span>]} num={[4, 5]} empty={<Empty text={tab === "quotes" ? "No quotes yet. Create one, then convert it to an invoice when accepted." : tab === "credit_notes" ? "No credit notes yet." : tab === "all" ? "No invoices yet." : "Nothing in this tab right now."} action={<Btn kind="primary" onClick={() => setCreating(true)}>New invoice</Btn>} />} rows={docs.flatMap((d) => {
          const row = [
            <button type="button" aria-expanded={open === d.id} aria-label={`${d.number}: ${open === d.id ? "hide" : "show"} lines`} className="font-medium text-sky-700 hover:underline" onClick={() => setOpen(open === d.id ? null : d.id)}>{d.number}</button>,
            <span>{contactName(books, d.contactId)}{d.reference && <span className="block text-xs text-slate-400">{d.reference}</span>}{d.repeating && !d.repeatOf && !["draft", "void"].includes(d.status) && <span className="block text-xs text-sky-700">Repeats monthly · next {nextRepeat(books, d)}</span>}</span>,
            d.issueDate, d.dueDate, <span><Money v={d.paid} zar={false} /><SettledLine sts={(books.settlements ?? []).filter((x) => x.invoiceId === d.id)} /></span>, <Money v={outstanding(d) > 0n ? outstanding(d) : 0n} />, <Pill s={d.status} />,
            <div className="flex flex-wrap justify-end gap-1">
              <DocApproval side="sales" doc={d} />
              {d.kind === "invoice" && ["awaiting_payment", "partly_paid", "overdue"].includes(d.status) && <Btn small kind="primary" onClick={() => payLink(d)}>Pay link / QR</Btn>}
              {d.kind === "invoice" && d.intentId && ["awaiting_payment", "partly_paid", "overdue"].includes(d.status) && books.intents.some((i) => i.id === d.intentId && (i.status === "open" || i.status === "partly_paid")) && <Btn small label={`Replace the pay link for ${d.number}`} onClick={() => run(`Replace pay link for ${d.number}`, () => api("intent.expire", { id: d.intentId, reason: "superseded" })).then((r) => { if (r) void payLink(d); })}>Replace pay link</Btn>}
              {d.kind === "invoice" && !["draft", "awaiting_approval", "void", "paid"].includes(d.status) && outstanding(d) > 0n && outstanding(d) <= WRITE_OFF_LIMIT && <Btn small label={`Write off ${d.number}'s small balance`} onClick={async () => { if (await confirm(`Write off ${fmtExact(outstanding(d))} USDC on ${d.number}? This posts it to Rounding (6000) and marks the invoice paid.`, "Write off")) await run(`Write off ${d.number}`, () => api("sales.writeOff", { id: d.id })); }}>Write off {fmtExact(outstanding(d))}</Btn>}
              {d.kind === "quote" && d.status === "awaiting_payment" && <Btn small onClick={() => run(`Convert ${d.number}`, () => api("sales.convert", { id: d.id }))}>Convert to invoice</Btn>}
              {d.kind === "invoice" && ["draft", "awaiting_payment", "overdue"].includes(d.status) && BigInt(d.paid) === 0n && BigInt(d.credited) === 0n && <Btn small kind="danger" onClick={async () => { const payLinkOpen = !!d.intentId && books.intents.some((i) => i.id === d.intentId && (i.status === "open" || i.status === "partly_paid")); if (await confirm(confirmText({ action: "void", doc: d, payLinkOpen }), "Void")) await run(`Void ${d.number}`, () => api("sales.void", { id: d.id })); }}>Void</Btn>}
              {d.kind === "invoice" && !["draft", "awaiting_approval", "void"].includes(d.status) && (d.shareToken
                ? <Link to="/i/$id" params={{ id: d.shareToken }} target="_blank" className="px-1 text-xs text-sky-700 hover:underline">online invoice</Link>
                : <button type="button" className="px-1 text-xs text-sky-700 hover:underline" onClick={() => shareLink(d)}>online invoice</button>)}
              {d.intentId && <a href={payHref({ id: d.intentId, secret: books.intents.find((x) => x.id === d.intentId)?.secret })} target="_blank" rel="noreferrer" className="px-1 text-xs text-sky-700 hover:underline">pay page</a>}
            </div>,
          ];
          return open === d.id ? [row, [<div className="rounded bg-slate-50 p-3 text-sm">
            {d.lines.map((l, i) => <div key={i} className="flex justify-between gap-3"><span>{fmtQty(qty4Of(l))} × {l.description} <span className="text-slate-400">({l.account}, {l.vatBp / 100}% VAT)</span></span><span className="tabular-nums">{fmtExact(lineNet(l))}</span></div>)}
            <div className="mt-2 flex flex-wrap justify-between gap-2 border-t pt-1"><span>Subtotal {fmtExact(d.subtotal)} · VAT {fmtExact(d.vat)}</span><span className="font-semibold tabular-nums">Total {fmtExact(d.total)} USDC{BigInt(d.credited) > 0n && ` · credited ${fmtExact(d.credited)}`}</span></div>
            {(d.currency === "ZAR" || d.settleIn) && <div className="mt-1 text-xs text-amber-800">{d.currency === "ZAR" && d.zarTotalCents ? `Invoiced in rand: ${fmtZar(d.zarTotalCents)} at the demo rate R${d.zarRate}/USD. ` : ""}{d.settleIn ? `Settles the merchant in ${d.settleIn === "ZAR" ? "rand, T+1" : "USDC"}. ` : ""}Rand is a SIMULATION.</div>}
          </div>]] : [row];
        })} />
      </Card>
    </div>
  );
}

/** Gross, fee and net paid out to the merchant for this invoice's receipts. */
function SettledLine({ sts }: { sts: Settlement[] }) {
  if (!sts.length) return null;
  const sum = (k: "gross" | "fee" | "net") => sts.reduce((t, x) => t + BigInt(x[k]), 0n);
  const queued = sts.filter((x) => x.status === "queued").length;
  const lastTx = sts.filter((x) => x.txHash).at(-1)?.txHash;
  return (
    <span className="block text-xs text-slate-500">
      gross {fmtExact(sum("gross"))} · fee {fmtExact(sum("fee"))} · net {fmtExact(sum("net"))}{" "}
      <Pill s={queued ? "queued" : "settled"} />{" "}
      {lastTx && <a className="font-mono text-sky-700 hover:underline" href={`${EXPLORER}/tx/${lastTx}`} target="_blank" rel="noreferrer">{short(lastTx)}</a>}
    </span>
  );
}
