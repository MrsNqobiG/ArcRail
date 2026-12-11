/**
 * Restore a backup file:   npm run db:restore -- .data/backups/arcrail-backup-<time>.json
 * Books are replaced by the backup's; the journal is only appended to, and refused if it disagrees.
 * A backup of what is there now is written first, so a restore can itself be undone.
 */
import { DATA_DIR } from "../src/lib/arcrail/keystore.server.ts";
import { exportDb, exportFiles, readBackup, restoreDb, restoreFiles, writeBackup } from "../src/lib/db/backup.server.ts";
import { migrate, pgDb } from "../src/lib/db/db.server.ts";

const file = process.argv[2];
if (!file) {
  console.error("Usage: npm run db:restore -- <backup-file.json>");
  process.exit(2);
}
const backup = readBackup(file);
const url = process.env.DATABASE_URL;
const db = url ? pgDb(url) : null;
try {
  if (db) {
    await migrate(db);
    console.log("pre-restore backup:", writeBackup(DATA_DIR, await exportDb(db)));
    console.log("restored:", JSON.stringify(await restoreDb(db, backup)));
  } else {
    console.log("pre-restore backup:", writeBackup(DATA_DIR, exportFiles(DATA_DIR)));
    console.log("restored:", JSON.stringify(restoreFiles(DATA_DIR, backup)));
  }
} finally {
  await db?.close();
}
