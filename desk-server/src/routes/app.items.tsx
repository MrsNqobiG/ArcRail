import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { Btn, Card, Empty, Field, Money, PageTitle, Table } from "@/app/ui";
import { api, useBooks, useConfirm } from "@/app/client";
import { confirmText } from "@/app/format";

export const Route = createFileRoute("/app/items")({ component: Items });

const blank = { code: "", name: "", unit: "", vatBp: "1500", account: "4000", side: "sales" as "sales" | "purchases" };

/** Xero's Products and services: saved prices, VAT and accounts that fill invoice and bill lines. */
function Items() {
  const { books, run } = useBooks();
  const confirm = useConfirm();
  const [f, setF] = useState(blank);
  if (!books) return null;
  const accounts = books.accounts.filter((a) => a.type === (f.side === "sales" ? "income" : "expense"));
  const input = "w-full min-w-0 rounded border border-slate-300 px-2 py-1.5 text-sm text-slate-800";
  const items = books.items ?? [];
  return (
    <div>
      <PageTitle title="Products and services" sub="Pick these on an invoice or bill to fill the line" />
      <Card className="mb-5" title="New item">
        <div className="grid gap-2 sm:grid-cols-2 md:grid-cols-7">
          <Field label="Sells or buys"><select className={input} value={f.side} onChange={(e) => { const side = e.target.value as typeof f.side; setF({ ...f, side, account: side === "sales" ? "4000" : "6000" }); }}><option value="sales">I sell this</option><option value="purchases">I buy this</option></select></Field>
          <Field label="Code"><input className={input} placeholder="e.g. LATTE" value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} /></Field>
          <Field label="Name" className="md:col-span-2"><input className={input} placeholder="e.g. Flat white" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <Field label="Unit price (USDC)"><input className={input} inputMode="decimal" placeholder="0.12" value={f.unit} onChange={(e) => setF({ ...f, unit: e.target.value })} /></Field>
          <Field label="Account"><select className={input} value={f.account} onChange={(e) => setF({ ...f, account: e.target.value })}>{accounts.map((a) => <option key={a.code} value={a.code}>{a.code} {a.name}</option>)}</select></Field>
          <Field label="VAT"><select className={input} value={f.vatBp} onChange={(e) => setF({ ...f, vatBp: e.target.value })}><option value="1500">15% VAT</option><option value="0">Zero-rated</option></select></Field>
        </div>
        <div className="mt-2 flex justify-end"><Btn kind="primary" small disabled={!f.code || !f.name} onClick={() => run("Save item", () => api("item.create", f)).then((r) => { if (r) setF(blank); })}>Save item</Btn></div>
      </Card>
      <Card>
        <Table caption="Products and services" head={["Code", "Name", "Used on", "Unit price", "VAT", "Account", <span className="sr-only">Actions</span>]} num={[3]} empty={<Empty text="No items yet. Add one above, then pick it on an invoice or bill line." />} rows={items.map((i) => [
          <span className="font-mono text-xs">{i.code}</span>, i.name, i.side === "sales" ? "Sales" : "Purchases", <Money v={i.unit} zar={false} />, i.vatBp ? "15%" : "Zero-rated",
          `${i.account} ${books.accounts.find((a) => a.code === i.account)?.name ?? ""}`, <Btn small kind="danger" label={`Delete ${i.name}`} onClick={async () => { if (await confirm(confirmText({ action: "deleteItem", code: i.code, name: i.name }), "Delete")) await run(`Delete ${i.code}`, () => api("item.delete", { id: i.id })); }}>Delete</Btn>,
        ])} />
      </Card>
    </div>
  );
}
