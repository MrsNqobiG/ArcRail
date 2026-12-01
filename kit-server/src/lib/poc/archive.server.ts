/**
 * Archived books: copies of the merchant books and the engine's journal, kept under <data>/archive/<stamp>/ and
 * readable afterwards. Archiving only ever copies; nothing is moved, overwritten or deleted.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Books } from "./books.ts";

const FILES = ["poc-books.json", "journal.jsonl"] as const;
const STAMP = /^[0-9]{4}-[0-9]{2}-[0-9]{2}(T[0-9]{6}Z)?$/;

/** Copy the books and the engine journal into archive/<stamp>. Refuses an existing archive. */
/** The archive folder for a fresh start: the date, or (if that day already has one) the date and UTC time. */
export function archiveStamp(now: Date, existing: string[]): string {
  const day = now.toISOString().slice(0, 10);
  if (!existing.includes(day)) return day;
  return now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z").replace(/^(\d{4})(\d{2})(\d{2})/, "$1-$2-$3");
}

/** `books`: the live books (they may live in the database, not on disk); they are written as poc-books.json. */
export function archiveData(dataDir: string, stamp: string, books?: Books): { dir: string; files: string[] } {
  if (!STAMP.test(stamp)) throw new Error(`Not an archive stamp: ${stamp}`);
  const dir = join(dataDir, "archive", stamp);
  if (existsSync(dir)) throw new Error(`Archive ${stamp} already exists; it is never overwritten`);
  mkdirSync(dir, { recursive: true });
  const files: string[] = [];
  for (const f of FILES) {
    if (f === "poc-books.json" && books) { writeFileSync(join(dir, f), JSON.stringify(books, null, 1)); files.push(f); continue; }
    if (!existsSync(join(dataDir, f))) continue;
    copyFileSync(join(dataDir, f), join(dir, f));
    files.push(f);
  }
  return { dir, files };
}

export interface ArchiveSummary { stamp: string; org: string; collectionWallet: string; invoices: number; entries: number; journalLines: number }

/** Every archive, newest first, with a short summary of its books. */
export function listArchives(dataDir: string): ArchiveSummary[] {
  const root = join(dataDir, "archive");
  if (!existsSync(root)) return [];
  return readdirSync(root).filter((s) => STAMP.test(s)).sort().reverse().flatMap((stamp) => {
    const b = readArchive(dataDir, stamp);
    if (!b) return [];
    const j = join(root, stamp, "journal.jsonl");
    const journalLines = existsSync(j) ? readFileSync(j, "utf8").split("\n").filter(Boolean).length : 0;
    return [{ stamp, org: b.org?.name ?? "", collectionWallet: b.org?.collectionWallet ?? "", invoices: (b.sales ?? []).length, entries: (b.entries ?? []).length, journalLines }];
  });
}

/** An archived set of books, read-only (a fresh parse each time); null if there is none. */
export function readArchive(dataDir: string, stamp: string): Books | null {
  if (!STAMP.test(stamp)) return null;
  const f = join(dataDir, "archive", stamp, "poc-books.json");
  if (!existsSync(f)) return null;
  return JSON.parse(readFileSync(f, "utf8")) as Books;
}

/** Why the books cannot start fresh now, or null. Never while a payout, refund or transfer is in flight. */
export function freshStartBlocker(b: Books, receiver: string): string | null {
  const inFlight = (b.settlements ?? []).some((s) => s.status === "sending")
    || (b.refunds ?? []).some((r) => r.status === "sending")
    || (b.transfers ?? []).some((t) => t.status === "sending");
  if (inFlight) return "A payout, refund or transfer is in flight; wait for it to finish before starting fresh books.";
  if (b.org.collectionWallet.toLowerCase() === receiver.toLowerCase()) return "These books are already on the current collection wallet.";
  return null;
}
