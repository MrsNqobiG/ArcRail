import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Card, Empty, ErrorPanel, Loading, PageTitle, Pill, Table } from "@/app/ui";
import { get } from "@/app/client";
import { short } from "@/app/format";
import type { Books } from "@/lib/poc/books";
import { trialBalance } from "@/lib/poc/reports";
import { fmtExact } from "@/lib/poc/money";

export const Route = createFileRoute("/app/archive")({ component: Archive });

interface Summary { stamp: string; org: string; collectionWallet: string; invoices: number; entries: number; journalLines: number }

/** Archived books: read-only copies kept when fresh books were started. Nothing here can change them. */
function Archive() {
  const [list, setList] = useState<Summary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [books, setBooks] = useState<Books | null>(null);
  const load = () => { setError(null); get<{ archives: Summary[] }>("archive").then((r) => { setList(r.archives); setOpen((o) => o ?? r.archives[0]?.stamp ?? null); }, (e: Error) => setError(e.message)); };
  useEffect(load, []);
  useEffect(() => { if (open) { setBooks(null); get<Books>(`archive/${encodeURIComponent(open)}`).then(setBooks, (e: Error) => setError(e.message)); } }, [open]);

  if (error) return <ErrorPanel text={`Archived books could not be loaded. ${error}`} retry={load} />;
  if (!list) return <Loading text="Loading archived books…" />;
  const tb = books ? trialBalance(books) : null;
  return (
    <div className="space-y-5">
      <PageTitle title="Archived books" sub="Read-only copies of earlier books and the engine's record, kept when fresh books were started. Nothing here can be changed or deleted." />
      <Card title="Archives">
        <Table caption="Archives" head={["Archived", "Organisation", "Collection wallet", "Invoices", "Ledger lines", "Engine record lines"]} num={[3, 4, 5]}
          empty={<Empty text="No archived books yet." />}
          rows={list.map((a) => [
            <button type="button" aria-pressed={open === a.stamp} className={`font-medium ${open === a.stamp ? "text-slate-900" : "text-sky-700 hover:underline"}`} onClick={() => setOpen(a.stamp)}>{a.stamp}</button>,
            a.org, <span className="font-mono text-xs">{short(a.collectionWallet)}</span>, a.invoices, a.entries, a.journalLines,
          ])} />
      </Card>
      {open && !books && <Loading text={`Opening ${open}…`} />}
      {books && tb && (
        <>
          <Card title={`Invoices in ${open}`}>
            <Table caption="Archived invoices" head={["Number", "Kind", "Issued", "Total", "Paid", "Status"]} num={[3, 4]} empty={<Empty text="No invoices in this archive." />}
              rows={books.sales.map((d) => [d.number, d.kind.replace(/_/g, " "), d.issueDate, <span className="tabular-nums">{fmtExact(d.total)}</span>, <span className="tabular-nums">{fmtExact(d.paid)}</span>, <Pill s={d.status} />])} />
          </Card>
          <Card title={`Trial balance in ${open}`}>
            <Table caption="Archived trial balance" head={["Account", "Debit", "Credit"]} num={[1, 2]}
              rows={[...tb.rows.map((r) => [`${r.code} ${r.name}`, <span className="tabular-nums">{fmtExact(r.debit)}</span>, <span className="tabular-nums">{fmtExact(r.credit)}</span>]),
                [<b>Total</b>, <b className="tabular-nums">{fmtExact(tb.debit)}</b>, <b className="tabular-nums">{fmtExact(tb.credit)}</b>]]} />
          </Card>
        </>
      )}
    </div>
  );
}
