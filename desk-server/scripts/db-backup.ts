/** Export everything (books, journal, platform tables) to .data/backups/arcrail-backup-<time>.json. Git-ignored. */
import { DATA_DIR } from "../src/lib/arcrail/keystore.server.ts";
import { exportDb, exportFiles, writeBackup } from "../src/lib/db/backup.server.ts";
import { pgDb } from "../src/lib/db/db.server.ts";

const url = process.env.DATABASE_URL;
const db = url ? pgDb(url) : null;
try {
  const b = db ? await exportDb(db) : exportFiles(DATA_DIR);
  const file = writeBackup(DATA_DIR, b);
  console.log(`backup (${b.source}): ${file}`);
  console.log(Object.entries(b.tables).map(([t, r]) => `${t}: ${r.length}`).join(", "));
} finally {
  await db?.close();
}
