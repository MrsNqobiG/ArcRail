import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { Btn, Card, Empty, Field, PageTitle, Table } from "@/app/ui";
import { api, useBooks, useConfirm } from "@/app/client";
import type { AuditFile } from "@/lib/poc/compliance/records";
import { reviewQueue, screeningLog } from "@/lib/poc/compliance/review";
import { TRAVEL_NOTE, travelRows } from "@/lib/poc/compliance/travel";
import { fmtExact, fmtZar } from "@/lib/poc/money";
import { MAX_RECORD_YEARS, MIN_RECORD_YEARS, complianceOf } from "@/lib/poc/compliance/state";

export const Route = createFileRoute("/app/compliance")({ component: Compliance });

const input = "w-full min-w-0 rounded border border-slate-300 px-2 py-1.5 text-sm text-slate-800";
const day = (offset = 0) => new Date(Date.now() + offset * 864e5).toISOString().slice(0, 10);

/** Compliance controls: audit file, retention, data-subject requests, screening reviews and travel-rule details. */
function Compliance() {
  const { books } = useBooks();
  if (!books) return null;
  return (
    <div>
      <PageTitle title="Compliance" sub={<>Controls in place; legal review required. Arc testnet only: nothing here is real money. See the <a href="/legal/privacy" className="text-sky-700 hover:underline">privacy notice</a>.</>} />
      <div className="grid gap-4 lg:grid-cols-2">
        <AuditExport />
        <RetentionCard />
        <DataSubject />
      </div>
      <div className="mt-4"><Reviews /></div>
      <div className="mt-4"><TravelRule /></div>
    </div>
  );
}

function download(f: AuditFile) {
  const url = URL.createObjectURL(new Blob([f.body], { type: f.contentType }));
  const a = Object.assign(document.createElement("a"), { href: url, download: f.filename });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function AuditExport() {
  const { run } = useBooks();
  const [from, setFrom] = useState(day(-30));
  const [to, setTo] = useState(day());
  const go = (format: "csv" | "json") => run("Export audit file", async () => download(await api<AuditFile>("compliance.auditFile", { from, to, format })));
  return (
    <Card title="Export audit file">
      <p className="mb-3 text-sm text-slate-600">Every payment, payout, refund, transfer and bill payment in the range, with its tx hash, timestamps, wallets and request id. Records are kept at least five years. The JSON file adds screening, review, travel-rule and erasure logs.</p>
      <div className="grid grid-cols-2 gap-2">
        <Field label="From"><input type="date" className={input} value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="To"><input type="date" className={input} value={to} onChange={(e) => setTo(e.target.value)} /></Field>
      </div>
      <div className="mt-3 flex gap-2"><Btn kind="primary" small onClick={() => go("csv")}>Download CSV</Btn><Btn small onClick={() => go("json")}>Download JSON</Btn></div>
    </Card>
  );
}

function RetentionCard() {
  const { books, run } = useBooks();
  const r = complianceOf(structuredClone(books!)).retention;
  const [years, setYears] = useState(String(r.recordsYears));
  return (
    <Card title="Retention">
      <p className="mb-3 text-sm text-slate-600">Transaction records are kept {MIN_RECORD_YEARS} years from the transaction at least (FIC Act s23). Resetting the demo books archives the audit file first. Erasing a contact: <b>{r.erasure === "anonymise" ? "anonymise now, keep transaction evidence" : "hold while records are under retention"}</b>.</p>
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Keep records (years)"><input type="number" min={MIN_RECORD_YEARS} max={MAX_RECORD_YEARS} className={`${input} w-24`} value={years} onChange={(e) => setYears(e.target.value)} /></Field>
        <Btn small onClick={() => run("Save retention", () => api("compliance.retention", { recordsYears: Number(years) }))}>Save</Btn>
        <Btn small kind="ghost" onClick={() => run("Change erasure rule", () => api("compliance.retention", { erasure: r.erasure === "anonymise" ? "hold" : "anonymise" }))}>{r.erasure === "anonymise" ? "Switch to hold" : "Switch to anonymise"}</Btn>
      </div>
    </Card>
  );
}

/** POPIA data-subject requests: export everything held about one contact, or erase their details (the ledger stays). */
function DataSubject() {
  const { books, run } = useBooks();
  const ask = useConfirm();
  const [id, setId] = useState("");
  const live = books!.contacts.filter((c) => !c.name.startsWith("Erased contact"));
  const who = books!.contacts.find((c) => c.id === id);
  const exportIt = () => run("Export contact data", async () => {
    const e = await api("compliance.exportContact", { contactId: id });
    download({ filename: `contact-${id}.json`, contentType: "application/json", body: JSON.stringify(e, null, 1) });
  });
  const erase = async () => {
    if (!who || !(await ask(`Erase ${who.name}'s name, email and wallet? Their invoices, payments and the ledger stay, with the name replaced. This cannot be undone.`, "Erase details"))) return;
    await run("Erase contact", () => api("compliance.eraseContact", { contactId: id }));
    setId("");
  };
  return (
    <Card title="Data-subject requests (POPIA)">
      <p className="mb-3 text-sm text-slate-600">Only name, email and wallet are stored for a contact; ID numbers are refused. Export answers an access request. Erase removes the person's details and keeps transaction evidence for its retention period.</p>
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Contact" className="min-w-48 flex-1"><select className={input} value={id} onChange={(e) => setId(e.target.value)}><option value="">Choose a contact…</option>{live.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.kind})</option>)}</select></Field>
        <Btn small disabled={!id} onClick={exportIt}>Export data</Btn>
        <Btn small kind="danger" disabled={!id} onClick={erase}>Erase details</Btn>
      </div>
      <p className="mt-2 text-xs text-slate-500">{complianceOf(structuredClone(books!)).erasures.length} erasure(s) logged (no erased values are kept in the log).</p>
    </Card>
  );
}

/** Travel-rule readiness: what each outbound transfer would need under FIC Directive 9, and a form to add it. Never blocks. */
function TravelRule() {
  const { books, run } = useBooks();
  const c = complianceOf(structuredClone(books!));
  const rows = travelRows(structuredClone(books!)).reverse();
  const [threshold, setThreshold] = useState(c.travel.thresholdZar);
  const [open, setOpen] = useState<string | null>(null);
  const [f, setF] = useState({ oName: "", bName: "" });
  const row = rows.find((r) => r.id === open);
  const save = () => row && run("Save travel-rule details", () => api("compliance.travelInfo", { subject: row.id, originator: { name: f.oName, wallet: row.originator.wallet, account: row.originator.account }, beneficiary: { name: f.bName, wallet: row.beneficiary.wallet } })).then(() => setOpen(null));
  return (
    <Card title="Travel rule (readiness)">
      <p role="note" className="mb-3 rounded border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">{TRAVEL_NOTE}</p>
      <div className="mb-3 flex flex-wrap items-end gap-2">
        <Field label="Full details from (rand)"><input inputMode="decimal" className={`${input} w-32`} value={threshold} onChange={(e) => setThreshold(e.target.value)} /></Field>
        <Btn small onClick={() => run("Save threshold", () => api("compliance.travelThreshold", { thresholdZar: threshold }))}>Save</Btn>
        <span className="text-xs text-slate-500">Below it: names and wallets. At or above: also the originator's identity number and address.</span>
      </div>
      <Table caption="Outbound transfers and their travel-rule details" head={["When", "Kind", "Amount", "Rand", "Tier", "Missing", ""]} num={[2, 3]}
        empty={<Empty text="No outbound transfers yet." />}
        rows={rows.slice(0, 25).map((r) => [r.at.slice(0, 16).replace("T", " "), r.kind.replace("_", " "), fmtExact(r.amount), fmtZar(r.zarCents), r.tier, r.missing.length ? <span className="text-xs text-amber-700">{r.missing.join(", ")}</span> : <span className="text-xs text-emerald-700">complete</span>,
          <Btn small kind="ghost" onClick={() => { setOpen(r.id); setF({ oName: r.originator.name, bName: r.beneficiary.name }); }}>Details</Btn>])} />
      {row && <div className="mt-3 rounded border border-slate-200 p-3">
        <p className="mb-2 text-sm font-medium">{row.kind.replace("_", " ")} {row.id}</p>
        <div className="grid gap-2 sm:grid-cols-2">
          <Field label={`Originator name (wallet ${row.originator.wallet.slice(0, 10)}…)`}><input className={input} value={f.oName} onChange={(e) => setF({ ...f, oName: e.target.value })} /></Field>
          <Field label={`Beneficiary name (wallet ${row.beneficiary.wallet.slice(0, 10)}…)`}><input className={input} value={f.bName} onChange={(e) => setF({ ...f, bName: e.target.value })} /></Field>
        </div>
        <div className="mt-2 flex gap-2"><Btn small kind="primary" onClick={save}>Save details</Btn><Btn small kind="ghost" onClick={() => setOpen(null)}>Cancel</Btn></div>
      </div>}
    </Card>
  );
}

/** Screening: holds waiting for a person (local blocklist and Circle's screening decide automatically), and the full log. */
function Reviews() {
  const { books, run } = useBooks();
  const b = structuredClone(books!);
  const queue = reviewQueue(b);
  const log = screeningLog(b).slice(-20).reverse();
  const [by, setBy] = useState("");
  const [reason, setReason] = useState<Record<string, string>>({});
  const decide = (riskId: string, outcome: "released" | "rejected") => run(outcome === "released" ? "Release hold" : "Reject hold", () => api("compliance.review", { riskId, outcome, reason: reason[riskId] ?? "", by }));
  return (
    <Card title="Screening reviews">
      <p className="mb-3 text-sm text-slate-600">The blocklist and Circle's address screening (when configured) decide first; a block is final. Anything held for review waits here for a person, who gives a reason. Every decision is logged.</p>
      <Field label="Reviewer name (no login yet)" className="mb-3 max-w-xs"><input className={input} value={by} onChange={(e) => setBy(e.target.value)} /></Field>
      <Table caption="Holds waiting for review" head={["Subject", "Kind", "Why held", "Reason for your decision", ""]}
        empty={<Empty text="Nothing is waiting for review." />}
        rows={queue.map((q) => [<span className="font-mono text-xs">{q.subject.slice(0, 14)}…</span>, q.kind, <span className="text-xs">{q.reasons.join("; ")}</span>,
          <input aria-label={`Reason for ${q.subject}`} className={input} value={reason[q.riskId] ?? ""} onChange={(e) => setReason({ ...reason, [q.riskId]: e.target.value })} />,
          <div className="flex gap-1"><Btn small kind="primary" disabled={!by || !reason[q.riskId]} onClick={() => decide(q.riskId, "released")}>Release</Btn><Btn small kind="danger" disabled={!by || !reason[q.riskId]} onClick={() => decide(q.riskId, "rejected")}>Reject</Btn></div>])} />
      <h3 className="mb-1 mt-4 text-sm font-semibold text-slate-700">Decision log (latest 20; the JSON audit file has all)</h3>
      <Table caption="Screening decision log" head={["When", "Subject", "Decision", "By", "Reason"]}
        empty={<Empty text="No screening decisions yet." />}
        rows={log.map((l) => [l.at.slice(0, 19).replace("T", " "), <span className="font-mono text-xs">{l.subject.slice(0, 14)}</span>, l.decision, l.by, <span className="text-xs">{l.reason}</span>])} />
    </Card>
  );
}
