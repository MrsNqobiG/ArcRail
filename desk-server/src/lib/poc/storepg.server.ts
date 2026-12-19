/**
 * Postgres persistence. A change claims the merchant's row under SELECT … FOR UPDATE, stamps a short lease on it and
 * commits at once, so the lock is never held across a slow payout call and works through a pooled (pgbouncer-style)
 * connection. Saves are fenced on the lease token: an instance that lost its lease cannot overwrite newer books.
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Db } from "../db/db.server.ts";
import { assertMerchantId } from "../db/merchants.server.ts";
import { journalLength, journalText, mirrorJournal } from "../db/journal.db.server.ts";
import type { Books } from "./books.ts";
import type { Persistence } from "./storecore.ts";

const LEASE_SECONDS = 60;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function pgPersistence(getDb: () => Promise<Db>, opts: { waitMs?: number } = {}): Persistence {
  const waitMs = opts.waitMs ?? 30_000;
  return {
    async read(id) {
      assertMerchantId(id);
      const db = await getDb();
      const r = await db.query<{ doc: Books | null }>("SELECT doc FROM books WHERE merchant_id = $1", [id]);
      return r.rows[0]?.doc ?? null;
    },
    async acquire(id) {
      assertMerchantId(id);
      const db = await getDb();
      const token = randomUUID();
      const deadline = Date.now() + waitMs;
      for (let delay = 25; ; delay = Math.min(delay * 2, 500)) {
        const got = await db.tx(async (q) => {
          await q.query("INSERT INTO books (merchant_id, doc) VALUES ($1, NULL) ON CONFLICT DO NOTHING", [id]);
          const row = (await q.query<{ doc: Books | null; busy: boolean }>(
            "SELECT doc, (lease_owner IS NOT NULL AND lease_until > now()) AS busy FROM books WHERE merchant_id = $1 FOR UPDATE", [id])).rows[0]!;
          if (row.busy) return { ok: false as const };
          await q.query(`UPDATE books SET lease_owner = $2, lease_until = now() + interval '${LEASE_SECONDS} seconds' WHERE merchant_id = $1`, [id, token]);
          return { ok: true as const, doc: row.doc };
        }).catch((e: unknown) => { if (/foreign key/i.test(String(e))) throw new Error(`Unknown merchant ${id}`); throw e; });
        if (got.ok) {
          return {
            books: got.doc,
            async save(b: Books) {
              const r = await db.query(
                `UPDATE books SET doc = $2::jsonb, version = version + 1, updated_at = now(), lease_until = now() + interval '${LEASE_SECONDS} seconds'
                 WHERE merchant_id = $1 AND lease_owner = $3`, [id, JSON.stringify(b), token]);
              if (r.rowCount !== 1) throw new Error("The books changed under this request (lease lost). Nothing was saved.");
            },
            async release() { await db.query("UPDATE books SET lease_owner = NULL, lease_until = NULL WHERE merchant_id = $1 AND lease_owner = $2", [id, token]); },
          };
        }
        if (Date.now() > deadline) throw new Error("The books are busy (another request holds them). Try again.");
        await sleep(delay);
      }
    },
  };
}

/**
 * Bring the local journal file and the database copy level. The file is the engine's write-ahead log, so it wins when
 * it is ahead (append the new lines to the table). When the table is ahead (a new host, a lost disk) the file is rebuilt from it.
 */
export async function reconcileJournal(db: Db, file: string, merchantId: string): Promise<{ restored: boolean; appended: number }> {
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  const local = text.split("\n").filter((l) => l.trim()).length;
  if ((await journalLength(db, merchantId)) > local) {
    const full = await journalText(db, merchantId);
    if (text && !full.startsWith(text)) throw new Error("The journal file and the database disagree; the file was not replaced.");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, full);
    return { restored: true, appended: 0 };
  }
  if (!local) return { restored: false, appended: 0 };
  return { restored: false, appended: (await mirrorJournal(db, merchantId, text)).appended };
}
