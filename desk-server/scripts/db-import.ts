/**
 * One-time import of the local JSON books and engine journal into Postgres (DATABASE_URL).
 *   npm run db:import            refuses if the database already holds books
 *   npm run db:import -- --force replaces the database's books with the local file (the journal is only ever appended to)
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DATA_DIR } from "../src/lib/arcrail/keystore.server.ts";
import { migrate, pgDb } from "../src/lib/db/db.server.ts";
import { mirrorJournal } from "../src/lib/db/journal.db.server.ts";

const url = process.env.DATABASE_URL;
if (!url) { console.error("DATABASE_URL is not set (put it in .env)."); process.exit(2); }
const db = pgDb(url);
try {
  console.log("migrated:", (await migrate(db)).join(", ") || "already up to date");
  const booksFile = join(DATA_DIR, "poc-books.json");
  if (existsSync(booksFile)) {
    const had = (await db.query("SELECT 1 FROM books WHERE merchant_id = 'default' AND doc IS NOT NULL")).rowCount;
    if (had && !process.argv.includes("--force")) console.log("books: the database already has books; left alone (use --force to replace them)");
    else {
      await db.query(
        `INSERT INTO books (merchant_id, doc) VALUES ('default', $1::jsonb)
         ON CONFLICT (merchant_id) DO UPDATE SET doc = EXCLUDED.doc, version = books.version + 1, updated_at = now()`,
        [readFileSync(booksFile, "utf8")],
      );
      console.log("books: imported");
    }
  } else console.log("books: no local file; the desk will seed fresh books on first use");
  const journalFile = join(DATA_DIR, "journal.jsonl");
  if (existsSync(journalFile)) { const r = await mirrorJournal(db, "default", readFileSync(journalFile, "utf8")); console.log(`journal: ${r.appended} lines copied, ${r.total} in the database`); }
  else console.log("journal: no local file");
} finally { await db.close(); }
