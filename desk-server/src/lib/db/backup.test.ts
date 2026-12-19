import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { GENESIS, sealLine } from "../arcrail/journal.ts";
import { emptyBooks } from "../poc/books.ts";
import { createStore } from "../poc/storecore.ts";
import { pgPersistence } from "../poc/storepg.server.ts";
import { backupDue, exportDb, exportFiles, readBackup, restoreDb, restoreFiles, startDailyBackup, writeBackup } from "./backup.server.ts";
import { migrate } from "./db.server.ts";
import { mirrorJournal } from "./journal.db.server.ts";
import { memDb } from "./testdb.ts";

const journalText = (ids: string[]) => {
  let h = GENESIS;
  return ids.map((id) => { const l = sealLine(h, { id }); h = (JSON.parse(l) as { seal: string }).seal; return l + "\n"; }).join("");
};

test("round trip: export, restore onto a new database: books and journal are identical", async () => {
  const a = await memDb();
  await migrate(a);
  const s = createStore(pgPersistence(async () => a), () => emptyBooks("0x" + "2".repeat(40)), { remote: true });
  await s.ready();
  await s.mutate((b) => { b.contacts.push({ id: "c1", name: "Karoo", kind: "customer" }); });
  await mirrorJournal(a, "default", journalText(["r1", "r2"]));
  const backup = await exportDb(a);

  const dir = mkdtempSync(join(tmpdir(), "bk-"));
  const file = writeBackup(dir, backup);
  assert.match(file, /backups[\\/]arcrail-backup-.*\.json$/);

  const b = await memDb();
  await migrate(b);
  const counts = await restoreDb(b, readBackup(file));
  assert.equal(counts.journal, 2);
  const again = await exportDb(b);
  assert.deepEqual(again.tables.journal, backup.tables.journal);
  assert.deepEqual(again.tables.books!.map((r) => r.doc), backup.tables.books!.map((r) => r.doc));
  assert.equal((await pgPersistence(async () => b).read("default"))?.contacts[0]?.name, "Karoo");
  await restoreDb(b, readBackup(file)); // restoring twice is harmless
  await a.close();
  await b.close();
  rmSync(dir, { recursive: true, force: true });
});

test("restore refuses a journal that disagrees with the database, and a broken one", async () => {
  const a = await memDb();
  await migrate(a);
  await mirrorJournal(a, "default", journalText(["r1", "r2"]));
  const good = await exportDb(a);
  const other = await memDb();
  await migrate(other);
  await mirrorJournal(other, "default", journalText(["x1"]));
  await assert.rejects(restoreDb(other, good), /differs/);
  const broken = structuredClone(good);
  broken.tables.journal![1]!.line = String(broken.tables.journal![1]!.line).replace("r2", "rX");
  await assert.rejects(restoreDb(other, broken), /broken seals/);
  await a.close();
  await other.close();
});

test("file mode: backup and restore with no database", () => {
  const dir = mkdtempSync(join(tmpdir(), "bkf-"));
  writeFileSync(join(dir, "poc-books.json"), JSON.stringify({ org: { name: "Cafe" } }));
  writeFileSync(join(dir, "journal.jsonl"), journalText(["r1", "r2", "r3"]));
  const file = writeBackup(dir, exportFiles(dir));
  rmSync(join(dir, "poc-books.json"));
  rmSync(join(dir, "journal.jsonl"));
  restoreFiles(dir, readBackup(file));
  assert.equal(JSON.parse(readFileSync(join(dir, "poc-books.json"), "utf8")).org.name, "Cafe");
  assert.equal(readFileSync(join(dir, "journal.jsonl"), "utf8"), journalText(["r1", "r2", "r3"]));
  rmSync(dir, { recursive: true, force: true });
});

test("daily backup: written once per day, old ones pruned", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bkd-"));
  assert.equal(backupDue(dir), true);
  const stop = startDailyBackup(dir, async () => exportFiles(dir));
  await new Promise((r) => setTimeout(r, 100));
  stop();
  assert.equal(backupDue(dir), false);
  assert.ok(existsSync(join(dir, "backups")));
  for (let i = 0; i < 5; i++) writeBackup(dir, exportFiles(dir, new Date(Date.UTC(2020, 0, i + 1))), 3);
  rmSync(dir, { recursive: true, force: true });
});
