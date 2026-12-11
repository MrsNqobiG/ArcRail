/**
 * Full backups: books, journal and every platform table, as one JSON file (.data/backups/, git-ignored).
 * Works on Postgres and, with no DATABASE_URL, on the JSON files; both write the same format, so a backup taken on
 * one restores onto the other. The journal is verified on the way out and on the way in, and is only ever appended to.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readChain } from "../arcrail/journal.ts";
import type { Db } from "./db.server.ts";

export interface TableSpec { name: string; pk: string[]; mode: "upsert" | "append"; clear?: string[] }
/** Add every new table here, in dependency order, so it is backed up and restored. */
export const TABLES: TableSpec[] = [
  { name: "merchants", pk: ["id"], mode: "upsert" },
  { name: "books", pk: ["merchant_id"], mode: "upsert", clear: ["lease_owner", "lease_until"] },
  { name: "journal", pk: ["merchant_id", "seq"], mode: "append" },
  { name: "api_keys", pk: ["id"], mode: "upsert" },
  { name: "idempotency_keys", pk: ["merchant_id", "key"], mode: "upsert" },
  { name: "webhook_endpoints", pk: ["id"], mode: "upsert" },
  { name: "webhook_state", pk: ["merchant_id"], mode: "upsert" },
  { name: "webhook_events", pk: ["id"], mode: "upsert" },
  { name: "webhook_deliveries", pk: ["id"], mode: "upsert" },
  { name: "webhook_attempts", pk: ["id"], mode: "upsert" },
];

type Row = Record<string, unknown>;
export interface Backup { format: 1; createdAt: string; source: "postgres" | "files"; tables: Record<string, Row[]> }

const pkList = (t: TableSpec, alias = "") => t.pk.map((c) => `${alias}"${c}"`).join(", ");

function verifyJournals(tables: Record<string, Row[]>) {
  const by = new Map<string, Row[]>();
  for (const r of tables.journal ?? []) by.set(String(r.merchant_id), [...(by.get(String(r.merchant_id)) ?? []), r]);
  for (const [m, rows] of by) {
    const text = [...rows].sort((a, b) => Number(a.seq) - Number(b.seq)).map((r) => r.line + "\n").join("");
    if (!readChain(text).intact) throw new Error(`The journal for merchant ${m} has broken seals; not backing up or restoring it.`);
  }
}

export async function exportDb(db: Db, now = new Date()): Promise<Backup> {
  const tables: Record<string, Row[]> = {};
  for (const t of TABLES) {
    const r = await db.query<{ j: Row[] }>(`SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY ${pkList(t, "x.")}), '[]'::jsonb) AS j FROM ${t.name} x`);
    tables[t.name] = r.rows[0]!.j;
  }
  verifyJournals(tables);
  return { format: 1, createdAt: now.toISOString(), source: "postgres", tables };
}

export async function restoreDb(db: Db, backup: Backup): Promise<Record<string, number>> {
  if (backup?.format !== 1 || !backup.tables) throw new Error("Not an ArcRail backup file.");
  verifyJournals(backup.tables);
  return db.tx(async (q) => {
    const counts: Record<string, number> = {};
    for (const t of TABLES) {
      const rows = backup.tables[t.name] ?? [];
      counts[t.name] = rows.length;
      if (!rows.length) continue;
      const cols = (await q.query<{ column_name: string }>("SELECT column_name FROM information_schema.columns WHERE table_name = $1 AND table_schema = current_schema()", [t.name])).rows.map((r) => r.column_name);
      const data = JSON.stringify(rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, t.clear?.includes(k) ? null : v]))));
      if (t.mode === "append") {
        // The journal is append only: what the database already has must match the backup line for line.
        const have = (await q.query<{ merchant_id: string; seq: string; line: string }>("SELECT merchant_id, seq, line FROM journal")).rows;
        const mine = new Map(rows.map((r) => [`${r.merchant_id}/${r.seq}`, String(r.line)]));
        for (const h of have) {
          const m = mine.get(`${h.merchant_id}/${h.seq}`);
          if (m !== undefined && m !== h.line) throw new Error(`The database journal differs from the backup at ${h.merchant_id} line ${h.seq}. Nothing was restored.`);
        }
        await q.query(`INSERT INTO ${t.name} SELECT * FROM jsonb_populate_recordset(null::${t.name}, $1::jsonb) ON CONFLICT DO NOTHING`, [data]);
      } else {
        const set = cols.filter((c) => !t.pk.includes(c)).map((c) => `"${c}" = EXCLUDED."${c}"`).join(", ");
        await q.query(`INSERT INTO ${t.name} SELECT * FROM jsonb_populate_recordset(null::${t.name}, $1::jsonb) ON CONFLICT (${pkList(t)}) DO UPDATE SET ${set}`, [data]);
      }
    }
    return counts;
  });
}

/* ── the same format from the JSON files (no DATABASE_URL) ───────────────── */

export function exportFiles(dir: string, now = new Date()): Backup {
  const tables: Record<string, Row[]> = { merchants: [{ id: "default", name: "Default merchant" }], books: [], journal: [] };
  const books = join(dir, "poc-books.json");
  if (existsSync(books)) tables.books!.push({ merchant_id: "default", doc: JSON.parse(readFileSync(books, "utf8")), version: 1 });
  const j = join(dir, "journal.jsonl");
  if (existsSync(j)) {
    const lines = readFileSync(j, "utf8").split("\n").filter((l) => l.trim());
    lines.forEach((line, i) => {
      const l = JSON.parse(line) as { seal: string; prev: string };
      tables.journal!.push({ merchant_id: "default", seq: i + 1, seal: l.seal, prev: l.prev, line });
    });
  }
  verifyJournals(tables);
  return { format: 1, createdAt: now.toISOString(), source: "files", tables };
}

export function restoreFiles(dir: string, backup: Backup): Record<string, number> {
  if (backup?.format !== 1 || !backup.tables) throw new Error("Not an ArcRail backup file.");
  verifyJournals(backup.tables);
  mkdirSync(dir, { recursive: true });
  const book = (backup.tables.books ?? []).find((b) => b.merchant_id === "default");
  if (book) {
    writeFileSync(join(dir, "poc-books.json.tmp"), JSON.stringify(book.doc, null, 1));
    renameSync(join(dir, "poc-books.json.tmp"), join(dir, "poc-books.json"));
  }
  const text = (backup.tables.journal ?? []).filter((r) => r.merchant_id === "default").sort((a, b) => Number(a.seq) - Number(b.seq)).map((r) => r.line + "\n").join("");
  const j = join(dir, "journal.jsonl");
  const have = existsSync(j) ? readFileSync(j, "utf8") : "";
  if (have && !text.startsWith(have)) throw new Error("The journal on disk is not a prefix of the backup's. It was left alone; the books were restored.");
  if (text.length > have.length) writeFileSync(j, text);
  return { books: book ? 1 : 0, journal: text.split("\n").filter(Boolean).length };
}

/* ── files on disk ───────────────────────────────────────────────────────── */

const stampOf = (d: Date) => d.toISOString().replace(/[:.]/g, "-");
export function writeBackup(dir: string, b: Backup, keep = 30): string {
  const folder = join(dir, "backups");
  mkdirSync(folder, { recursive: true });
  const file = join(folder, `arcrail-backup-${stampOf(new Date(b.createdAt))}.json`);
  writeFileSync(file + ".tmp", JSON.stringify(b));
  renameSync(file + ".tmp", file);
  const all = readdirSync(folder).filter((f) => /^arcrail-backup-.*\.json$/.test(f)).sort();
  for (const old of all.slice(0, Math.max(0, all.length - keep))) rmSync(join(folder, old));
  return file;
}
export const readBackup = (file: string): Backup => JSON.parse(readFileSync(file, "utf8")) as Backup;

/** True when no backup was written for today's UTC date. */
export function backupDue(dir: string, now = new Date()): boolean {
  const folder = join(dir, "backups");
  const today = stampOf(now).slice(0, 10);
  return !(existsSync(folder) && readdirSync(folder).some((f) => f.startsWith(`arcrail-backup-${today}`)));
}

/** The daily automatic backup: checks hourly, writes at most one per UTC day. Returns a stop function. */
export function startDailyBackup(dir: string, take: () => Promise<Backup>, onError: (e: unknown) => void = () => undefined): () => void {
  let busy = false;
  const tick = async () => {
    if (busy || !backupDue(dir)) return;
    busy = true;
    try { writeBackup(dir, await take()); } catch (e) { onError(e); } finally { busy = false; }
  };
  void tick();
  const t = setInterval(() => void tick(), 60 * 60 * 1000);
  t.unref();
  return () => clearInterval(t);
}
