/** Small display helpers for the merchant app. */
import type { Books } from "@/lib/poc/books";
import { fmtExact } from "../lib/poc/money.ts";

export const contactName = (b: Books | null, id: string) => b?.contacts.find((c) => c.id === id)?.name ?? id;
export const short = (h: string) => `${h.slice(0, 8)}…${h.slice(-4)}`;
export const EXPLORER = "https://explorer.testnet.arc.io";

/** The contact form's wallet check, before the server checks again: blank (no wallet) or 0x and 40 hex characters. */
export const walletProblem = (v: string) => (!v.trim() || /^0x[0-9a-fA-F]{40}$/.test(v.trim()) ? null : "A wallet is 0x followed by 40 hex characters (0-9, a-f)");

/** A batch interval in plain words: whole hours, whole minutes, else seconds. */
export function intervalText(sec: number) {
  const unit = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  if (sec % 3600 === 0) return unit(sec / 3600, "hour");
  if (sec % 60 === 0) return unit(sec / 60, "minute");
  return unit(sec, "second");
}

export function downloadCsv(name: string, rows: (string | number)[][]) {
  const csv = rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  a.download = `${name}.csv`;
  a.click();
}

export interface BillPayResult { id: string; txHash?: string; held?: boolean; refused?: { detail: string } }
/** What a bill payment run did: how many paid, the per-bill problems, and whether nothing paid at all (a failure, not "done"). */
export function billPayOutcome(results: BillPayResult[], num: (id: string) => string) {
  const problems = results.filter((r) => r.refused || r.held).map((r) => `${num(r.id)}: ${r.refused?.detail ?? "held by a risk rule for review"}`);
  const paid = results.filter((r) => r.txHash).length;
  return { paid, problems, failed: results.length > 0 && paid === 0 };
}

/** A report cell as the CSV writes it: blank where the screen leaves it blank (a balance row's amount column). */
export const reportCsvCell = (label: string, col: number, v: bigint, f: (v: bigint) => string) => (v === 0n && col === 0 && label.includes("balance") ? "" : f(v));

/** The status bar's errors: a failed load (cleared by the next good load) and a refused action (kept until the next action or a dismiss). */
export interface Errors { load: string | null; action: string | null }
export type ErrorEvent = { type: "loaded" } | { type: "load-failed"; text: string } | { type: "action-started" } | { type: "action-failed"; text: string } | { type: "dismissed" };
export function errorsAfter(s: Errors, e: ErrorEvent): Errors {
  switch (e.type) {
    case "loaded": return { ...s, load: null };
    case "load-failed": return { ...s, load: e.text };
    case "action-started": case "dismissed": return { ...s, action: null };
    case "action-failed": return { ...s, action: e.text };
  }
}
export const shownError = (s: Errors) => s.action ?? s.load;

/** The question a confirm dialog asks before an action that cannot be undone: the document, then what it will do. */
export type ConfirmFor =
  | { action: "void"; doc: { number: string; status: string }; payLinkOpen: boolean }
  | { action: "approve"; doc: { number: string; kind: string; total: string } }
  | { action: "markPaid"; doc: { number: string }; amount: bigint }
  | { action: "recode"; count: number; to: string }
  | { action: "deleteRule"; name: string }
  | { action: "deleteItem"; code: string; name: string };
export function confirmText(c: ConfirmFor): string {
  switch (c.action) {
    case "void": return c.doc.status === "draft"
      ? `Void ${c.doc.number}? It was never posted, so the ledger does not change. It cannot be undone.`
      : `Void ${c.doc.number}? This reverses it in the ledger${c.payLinkOpen ? " and closes its pay link" : ""}. It cannot be undone.`;
    case "approve": {
      const n = c.doc.number, amt = `${fmtExact(BigInt(c.doc.total))} USDC`;
      if (c.doc.kind === "quote" || c.doc.kind === "purchase_order") return `Approve ${n}? It is marked as sent. Nothing is posted.`;
      if (c.doc.kind === "credit_note") return `Approve ${n}? This posts ${amt} to the ledger and reduces the invoice it applies to.`;
      return `Approve ${n}? This posts ${amt} to the ledger: ${c.doc.kind === "bill" ? "expenses, VAT and payables" : "receivables, sales and VAT"}.`;
    }
    case "markPaid": return `Mark ${c.doc.number} paid? This records ${fmtExact(c.amount)} USDC paid from the demo operating wallet (1010). No transfer is sent.`;
    case "recode": return `Recode ${c.count} line${c.count === 1 ? "" : "s"} to ${c.to}? Each gets a reversing and reposting journal on its original date.`;
    case "deleteRule": return `Delete the bank rule "${c.name}"? Receipts it would have coded will go to suspense instead.`;
    case "deleteItem": return `Delete the item ${c.code} (${c.name})? Documents that already use it keep their lines.`;
  }
}

/** A part of a whole as a whole percent (0–100) for drawing bars. Bigint in, integer out; a non-zero part never vanishes. */
export function pct(part: bigint, whole: bigint): number {
  if (part <= 0n || whole <= 0n) return 0;
  if (part >= whole) return 100;
  const p = Number((part * 200n + whole) / (2n * whole)); // round half up
  return p < 1 ? 1 : p;
}
