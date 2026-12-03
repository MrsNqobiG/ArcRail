import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { fmtExact } from "@/lib/poc/money";
import { ErrorPanel, FOCUS, Loading } from "@/app/ui";
import { TestnetNotice } from "@/app/Disclosure";
import type { PublicInvoice } from "@/lib/poc/xero";

export const Route = createFileRoute("/i/$id")({ component: OnlineInvoice });

/** The customer's online invoice: public, read-only, print-friendly. Fetches only this invoice's public fields. */
function OnlineInvoice() {
  const { id } = Route.useParams();
  const [inv, setInv] = useState<PublicInvoice | null>(null);
  const [missing, setMissing] = useState(false);
  const [failed, setFailed] = useState(false);
  const [qr, setQr] = useState("");
  const load = () => {
    setFailed(false);
    fetch(`/api/poc/public-invoice/${encodeURIComponent(id)}`)
      .then(async (r) => { if (r.status === 404) { setMissing(true); return; } if (!r.ok) throw new Error(); setInv((await r.json()) as PublicInvoice); })
      .catch(() => setFailed(true));
  };
  useEffect(load, [id]);
  const payUrl = inv?.payment ? `${typeof window === "undefined" ? "" : window.location.origin}/pay/${inv.payment.intentId}${inv.payment.secret ? `?s=${inv.payment.secret}` : ""}` : "";
  useEffect(() => { if (payUrl) QRCode.toDataURL(payUrl, { margin: 1, width: 200 }).then(setQr); }, [payUrl]);
  if (missing) return <Page><p className="text-slate-600">This invoice is not available. Ask the business that sent it for a new link.</p></Page>;
  if (failed) return <Page><ErrorPanel text="The invoice could not be loaded. Check your connection." retry={load} /></Page>;
  if (!inv) return <Page><Loading text="Loading invoice…" /></Page>;
  const paid = BigInt(inv.outstanding) === 0n;
  return (
    <Page>
      <div className="flex flex-wrap items-start justify-between gap-6">
        <div>
          <p className="text-xs uppercase tracking-wide text-slate-400">Tax invoice</p>
          <h1 className="text-2xl font-semibold text-slate-900">{inv.org.name}</h1>
        </div>
        <div className="text-sm sm:text-right">
          <div className="text-lg font-semibold">{inv.number}</div>
          <div className="text-slate-500">Issued {inv.issueDate} · Due {inv.dueDate}</div>
          {inv.reference && <div className="text-slate-500">Ref {inv.reference}</div>}
          <div className={`mt-1 inline-block rounded-full px-2 py-0.5 text-xs font-medium ${paid ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-700"}`}>{paid ? "Paid" : inv.status.replace(/_/g, " ")}</div>
        </div>
      </div>
      <p className="mt-6 text-sm text-slate-500">Bill to</p>
      <p className="font-medium">{inv.contact}</p>
      <div className="relative -mx-4 mt-6 overflow-x-auto px-4 sm:mx-0 sm:px-0"><table className="w-full min-w-max text-sm">
        <caption className="sr-only">Invoice lines</caption>
        <thead><tr className="border-b border-slate-300 text-left text-xs uppercase text-slate-500"><th scope="col" className="py-2">Description</th><th scope="col" className="pl-3 text-right">Qty</th><th scope="col" className="pl-3 text-right">Unit price</th><th scope="col" className="pl-3 text-right">VAT</th><th scope="col" className="pl-3 text-right">Amount USDC</th></tr></thead>
        <tbody>{inv.lines.map((l, i) => (
          <tr key={i} className="border-b border-slate-100"><td className="py-2">{l.description}</td><td className="pl-3 text-right tabular-nums">{l.qty}</td><td className="pl-3 text-right tabular-nums">{fmtExact(l.unit)}</td><td className="pl-3 text-right tabular-nums">{l.vatBp / 100}%</td><td className="pl-3 text-right tabular-nums">{fmtExact(l.amount)}</td></tr>
        ))}</tbody>
      </table></div>
      <dl className="ml-auto mt-4 w-full max-w-72 space-y-1 text-sm">
        <Row k="Subtotal" v={inv.subtotal} /><Row k="VAT" v={inv.vat} /><Row k="Total" v={inv.total} strong />
        {BigInt(inv.credited) > 0n && <Row k="Less credit notes" v={inv.credited} />}
        {BigInt(inv.paid) > 0n && <Row k="Less paid" v={inv.paid} />}
        <Row k="Amount due" v={inv.outstanding} strong />
      </dl>
      {inv.payment && !paid && (
        <div className="mt-8 flex flex-wrap items-center gap-5 rounded-lg border border-slate-200 p-4">
          {qr && <img src={qr} alt={`QR code: opens the payment page for ${inv.number}, ${fmtExact(inv.payment.amount)} USDC`} className="h-32 w-32" />}
          <div className="text-sm">
            <p className="font-medium">Pay {fmtExact(inv.payment.amount)} USDC on Arc testnet</p>
            <p className="text-slate-500">Scan the code or open the payment page. The last digits of the amount are your payment reference.</p>
            <a href={payUrl} className="mt-2 inline-block rounded-md bg-sky-600 px-3 py-1.5 font-medium text-white hover:bg-sky-700 print:hidden">Pay now</a>
            <p className="mt-1 hidden font-mono text-xs print:block">{payUrl}</p>
          </div>
        </div>
      )}
      <div className="mt-6"><TestnetNotice /></div>
      <div className="mt-8 flex justify-end print:hidden"><button type="button" onClick={() => window.print()} className="rounded-md border border-slate-300 px-3 py-1.5 text-sm hover:bg-slate-50">Print or save as PDF</button></div>
    </Page>
  );
}

const Row = ({ k, v, strong }: { k: string; v: string; strong?: boolean }) => (
  <div className={`flex justify-between ${strong ? "border-t border-slate-200 pt-1 font-semibold" : ""}`}><dt className={strong ? "" : "text-slate-500"}>{k}</dt><dd className="tabular-nums">{fmtExact(v)}</dd></div>
);
const Page = ({ children }: { children: React.ReactNode }) => (
  <div className={`min-h-screen overflow-x-hidden bg-slate-100 px-4 py-10 font-sans text-slate-800 print:bg-white print:p-0 ${FOCUS}`}><div className="mx-auto max-w-3xl rounded-xl border border-slate-200 bg-white p-4 sm:p-8 shadow print:max-w-none print:border-0 print:shadow-none">{children}</div></div>
);
