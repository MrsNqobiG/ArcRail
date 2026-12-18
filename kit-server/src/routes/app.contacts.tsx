import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { Btn, Card, Empty, Field, Money, PageTitle, Pill, Table, Tabs } from "@/app/ui";
import { api, useBooks, useConfirm } from "@/app/client";
import { EXPLORER, short, walletProblem } from "@/app/format";
import { contactBook, type ContactRow } from "@/lib/poc/contacts";
import type { Contact } from "@/lib/poc/books";

export const Route = createFileRoute("/app/contacts")({ component: Contacts });

type Tab = "all" | "customer" | "supplier" | "archived";
const blank = { name: "", kind: "customer" as Contact["kind"], email: "", wallet: "" };
const input = "w-full min-w-0 rounded border border-slate-300 px-2 py-1.5 text-sm text-slate-800";
const erased = (c: Contact) => c.name.startsWith("Erased contact");

/** Customers and suppliers, with what each owes the shop or is owed. Only a name, email and wallet are kept (POPIA). */
function Contacts() {
  const { books, run } = useBooks();
  const confirm = useConfirm();
  const [tab, setTab] = useState<Tab>("all");
  const [f, setF] = useState(blank);
  const [editing, setEditing] = useState<string | null>(null);
  if (!books) return null;
  const rows = contactBook(books);
  const live = rows.filter((r) => !r.contact.archived);
  const pick: Record<Tab, ContactRow[]> = {
    all: live, customer: live.filter((r) => r.contact.kind === "customer"), supplier: live.filter((r) => r.contact.kind === "supplier"), archived: rows.filter((r) => r.contact.archived),
  };
  const owesUs = live.reduce((t, r) => t + r.owesUs, 0n), weOwe = live.reduce((t, r) => t + r.weOwe, 0n);
  const fWallet = walletProblem(f.wallet);
  const remove = async ({ contact: c, documents }: ContactRow) => {
    const q = documents > 0
      ? `Archive ${c.name}? They are on ${documents} document${documents === 1 ? "" : "s"}, so they are kept for the books and hidden from new invoices and bills. You can restore them later.`
      : `Delete ${c.name}? Nothing in the books names them, so they are removed for good.`;
    if (await confirm(q, documents > 0 ? "Archive" : "Delete")) await run(`${documents > 0 ? "Archive" : "Delete"} ${c.name}`, () => api("contact.remove", { id: c.id }));
  };
  return (
    <div>
      <PageTitle title="Contacts" sub="Customers you invoice and suppliers you pay. Only a name, an email and a wallet are kept." />
      <div className="mb-5 grid gap-3 sm:grid-cols-2">
        <Card title="Customers owe you"><Money v={owesUs} tidy /><p className="mt-1 text-xs text-slate-500">Approved invoices not yet paid. Matches the aged receivables report.</p></Card>
        <Card title="You owe suppliers"><Money v={weOwe} tidy /><p className="mt-1 text-xs text-slate-500">Approved bills not yet paid. Matches the aged payables report.</p></Card>
      </div>
      <Card className="mb-5" title="New contact">
        <div className="grid gap-2 sm:grid-cols-2 md:grid-cols-6">
          <Field label="Customer or supplier"><select className={input} value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as Contact["kind"] })}><option value="customer">Customer</option><option value="supplier">Supplier</option></select></Field>
          <Field label="Name" className="md:col-span-2"><input className={input} placeholder="e.g. Lumen Roasters" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <Field label="Email (optional)"><input className={input} type="email" placeholder="orders@example.co.za" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
          <Field label="Wallet (optional)" className="md:col-span-2"><input className={`${input} font-mono`} placeholder="0x…" spellCheck={false} aria-invalid={!!fWallet} value={f.wallet} onChange={(e) => setF({ ...f, wallet: e.target.value })} />{fWallet && <span className="text-rose-700">{fWallet}</span>}</Field>
        </div>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-slate-500">ArcRail does not collect ID numbers, phone numbers or bank details. See the <Link to="/legal/privacy" className="text-sky-700 hover:underline">privacy notice</Link>.</p>
          <Btn kind="primary" small disabled={!f.name.trim() || !!fWallet} onClick={() => run("Save contact", () => api("contact.create", f)).then((r) => { if (r) setF(blank); })}>Save contact</Btn>
        </div>
      </Card>
      <Card>
        <Tabs value={tab} onChange={(t) => { setTab(t); setEditing(null); }} tabs={[
          { id: "all", label: "All", count: pick.all.length }, { id: "customer", label: "Customers", count: pick.customer.length },
          { id: "supplier", label: "Suppliers", count: pick.supplier.length }, { id: "archived", label: "Archived", count: pick.archived.length },
        ]} />
        <Table caption="Contacts" head={["Name", "Type", "Email", "Wallet", "Owes you", "You owe", "Documents", <span className="sr-only">Actions</span>]} num={[4, 5, 6]}
          empty={<Empty text={tab === "archived" ? "No archived contacts." : "No contacts yet. Add one above, then pick them on an invoice or bill."} />}
          rows={pick[tab].flatMap((r) => {
            const c = r.contact;
            const row = [
              <span className="font-medium">{c.name}{c.archived && <span className="ml-1"><Pill s="archived" /></span>}</span>,
              c.kind === "customer" ? "Customer" : "Supplier",
              c.email ?? <span className="text-slate-400">none</span>,
              c.wallet ? <a href={`${EXPLORER}/address/${c.wallet}`} target="_blank" rel="noreferrer" className="font-mono text-xs text-sky-700 hover:underline" title={c.wallet}>{short(c.wallet)}</a> : <span className="text-slate-400">none</span>,
              r.owesUs ? <Money v={r.owesUs} /> : <span className="text-slate-400">nothing</span>,
              r.weOwe ? <Money v={r.weOwe} /> : <span className="text-slate-400">nothing</span>,
              r.documents,
              <div className="flex flex-wrap justify-end gap-1">
                {c.archived
                  ? <Btn small label={`Restore ${c.name}`} onClick={() => run(`Restore ${c.name}`, () => api("contact.restore", { id: c.id }))}>Restore</Btn>
                  : <>
                    {!erased(c) && <Btn small label={`Edit ${c.name}`} onClick={() => setEditing(editing === c.id ? null : c.id)}>{editing === c.id ? "Close" : "Edit"}</Btn>}
                    <Btn small kind="danger" label={`${r.documents > 0 ? "Archive" : "Delete"} ${c.name}`} onClick={() => remove(r)}>{r.documents > 0 ? "Archive" : "Delete"}</Btn>
                  </>}
              </div>,
            ];
            return editing === c.id ? [row, [<EditContact key={c.id} c={c} onDone={() => setEditing(null)} />]] : [row];
          })} />
      </Card>
    </div>
  );
}

/** Change a contact's name, email or wallet. Blank email or wallet removes it. */
function EditContact({ c, onDone }: { c: Contact; onDone: () => void }) {
  const { run } = useBooks();
  const [f, setF] = useState({ name: c.name, email: c.email ?? "", wallet: c.wallet ?? "" });
  const problem = walletProblem(f.wallet);
  return (
    <div className="rounded bg-slate-50 p-3">
      <div className="grid gap-2 sm:grid-cols-2 md:grid-cols-5">
        <Field label="Name" className="md:col-span-2"><input className={input} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Email (blank for none)"><input className={input} type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
        <Field label="Wallet (blank for none)" className="md:col-span-2"><input className={`${input} font-mono`} spellCheck={false} aria-invalid={!!problem} value={f.wallet} onChange={(e) => setF({ ...f, wallet: e.target.value })} />{problem && <span className="text-rose-700">{problem}</span>}</Field>
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-slate-500">A new wallet applies to payments from now on. Past payments keep the wallet they came from.</p>
        <div className="flex gap-2">
          <Btn small onClick={onDone}>Cancel</Btn>
          <Btn small kind="primary" disabled={!f.name.trim() || !!problem} onClick={() => run(`Update ${f.name.trim()}`, () => api("contact.update", { id: c.id, ...f })).then((r) => { if (r) onDone(); })}>Save changes</Btn>
        </div>
      </div>
    </div>
  );
}
