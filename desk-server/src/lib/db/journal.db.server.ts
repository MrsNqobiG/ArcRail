/**
 * The engine journal in Postgres. The engine keeps writing its sealed file first (write-ahead, fail closed);
 * these functions copy the file's lines into the append-only `journal` table and can rebuild the file from it,
 * so a lost disk loses nothing. Every copy re-verifies the hash chain; a break refuses the copy.
 */
import { readChain } from "../arcrail/journal.ts";
import type { Db } from "./db.server.ts";

const lines = (text: string) => text.split("\n").filter((l) => l.trim());

export interface MirrorResult { appended: number; total: number }

/** Append the file's lines that the table does not have yet. The table's chain must be a prefix of the file's. */
export async function mirrorJournal(db: Db, merchantId: string, fileText: string): Promise<MirrorResult> {
  const local = lines(fileText);
  if (!readChain(fileText).intact) throw new Error("The journal file's seals are broken; it was not copied to the database.");
  return db.tx(async (q) => {
    await q.query("SELECT 1 FROM merchants WHERE id = $1 FOR UPDATE", [merchantId]); // one appender at a time
    const have = (await q.query<{ seq: string; line: string }>("SELECT seq, line FROM journal WHERE merchant_id = $1 ORDER BY seq", [merchantId])).rows;
    for (let i = 0; i < have.length; i++) {
      if (local[i] !== have[i]!.line) {
        if (i >= local.length) return { appended: 0, total: have.length }; // file is behind the database: restore, do not append
        throw new Error(`The journal file and the database disagree at line ${i + 1}. Nothing was copied.`);
      }
    }
    let n = 0;
    for (let i = have.length; i < local.length; i++) {
      const l = JSON.parse(local[i]!) as { seal: string; prev: string };
      await q.query("INSERT INTO journal (merchant_id, seq, seal, prev, line) VALUES ($1,$2,$3,$4,$5)", [merchantId, i + 1, l.seal, l.prev, local[i]]);
      n++;
    }
    return { appended: n, total: local.length };
  });
}

/** The journal as file text, from the table, verified. Empty string if there is none. */
export async function journalText(db: Db, merchantId: string): Promise<string> {
  const rows = (await db.query<{ line: string }>("SELECT line FROM journal WHERE merchant_id = $1 ORDER BY seq", [merchantId])).rows;
  const text = rows.map((r) => r.line + "\n").join("");
  if (!readChain(text).intact) throw new Error("The journal in the database has broken seals.");
  return text;
}

export const journalLength = async (db: Db, merchantId: string) =>
  Number((await db.query<{ n: string }>("SELECT count(*) AS n FROM journal WHERE merchant_id = $1", [merchantId])).rows[0]!.n);
