import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { migrate } from "../db/db.server.ts";
import { journalLength } from "../db/journal.db.server.ts";
import { memDb } from "../db/testdb.ts";
import { sealLine, GENESIS } from "../arcrail/journal.ts";
import { emptyBooks } from "./books.ts";
import { createStore, type Persistence } from "./storecore.ts";
import { filePersistence } from "./storefile.server.ts";
import { pgPersistence, reconcileJournal } from "./storepg.server.ts";

const seed = () => emptyBooks("0x" + "2".repeat(40));
const contact = (id: string) => ({ id, name: id, kind: "customer" as const });

async function backends(): Promise<{ name: string; make: () => Persistence; remote: boolean; done: () => Promise<void> }[]> {
  const dir = mkdtempSync(join(tmpdir(), "store-core-"));
  const db = await memDb();
  await migrate(db);
  return [
    { name: "json file", make: () => filePersistence(dir, false), remote: false, done: async () => rmSync(dir, { recursive: true, force: true }) },
    { name: "postgres", make: () => pgPersistence(async () => db, { waitMs: 5000 }), remote: true, done: () => db.close() },
  ];
}

test("both backends pass the same store contract", async () => {
  for (const be of await backends()) {
    const p = be.make();
    const s = createStore(p, seed, { remote: be.remote });
    await s.ready();
    assert.equal(s.load().contacts.length, 0, `${be.name}: seeded on first use`);

    await Promise.all([1, 2, 3].map((n) => s.mutate((b) => { b.contacts.push(contact(`c${n}`)); })));
    assert.equal(s.load().contacts.length, 3, `${be.name}: no lost update`);

    // a second server instance over the same storage sees the saved books
    const other = createStore(be.make(), seed, { remote: be.remote });
    await other.ready();
    assert.deepEqual(other.load().contacts.map((c) => c.id).sort(), ["c1", "c2", "c3"], `${be.name}: durable`);

    await assert.rejects(s.mutate((b) => { b.contacts.push(contact("bad")); throw new Error("boom"); }), /boom/);
    await s.ready();
    const after = await p.read("default");
    assert.equal(after?.contacts.some((c) => c.id === "bad"), false, `${be.name}: a failed change is not saved`);

    await s.mutate((b) => { b.contacts.push(contact("late")); }).then(() => undefined);
    await s.exclusive((_b, replace) => replace(seed()));
    assert.equal((await p.read("default"))?.contacts.length, 0, `${be.name}: replace is the last word`);
    await be.done();
  }
});

test("postgres: two server instances changing at once never lose an update", async () => {
  const db = await memDb();
  await migrate(db);
  const a = createStore(pgPersistence(async () => db, { waitMs: 5000 }), seed, { remote: true });
  const b = createStore(pgPersistence(async () => db, { waitMs: 5000 }), seed, { remote: true });
  await a.ready();
  await Promise.all([
    ...[1, 2, 3].map((n) => a.mutate((x) => { x.contacts.push(contact(`a${n}`)); })),
    ...[1, 2, 3].map((n) => b.mutate(async (x) => { await new Promise((r) => setTimeout(r, 5)); x.contacts.push(contact(`b${n}`)); })),
  ]);
  const final = await pgPersistence(async () => db).read("default");
  assert.equal(final?.contacts.length, 6);
  await db.close();
});

test("postgres: a lease that was lost cannot overwrite newer books", async () => {
  const db = await memDb();
  await migrate(db);
  const p = pgPersistence(async () => db, { waitMs: 5000 });
  const lease = await p.acquire("default");
  await db.query("UPDATE books SET lease_owner = 'someone-else'"); // the lease was taken over
  await assert.rejects(lease.save(seed()), /lease lost/);
  await db.close();
});

test("postgres: an unknown merchant is refused", async () => {
  const db = await memDb();
  await migrate(db);
  await assert.rejects(pgPersistence(async () => db).acquire("nobody"), /Unknown merchant/);
  await db.close();
});

test("journal: file is copied to the table, rebuilt from it, and tampering is refused", async () => {
  const db = await memDb();
  await migrate(db);
  const dir = mkdtempSync(join(tmpdir(), "journal-"));
  const file = join(dir, "journal.jsonl");
  let head = GENESIS;
  const lines: string[] = [];
  for (const id of ["r1", "r2", "r3"]) { const l = sealLine(head, { id }); head = (JSON.parse(l) as { seal: string }).seal; lines.push(l); }
  writeFileSync(file, lines.slice(0, 2).join("\n") + "\n");
  assert.deepEqual(await reconcileJournal(db, file, "default"), { restored: false, appended: 2 });
  writeFileSync(file, lines.join("\n") + "\n");
  assert.deepEqual(await reconcileJournal(db, file, "default"), { restored: false, appended: 1 });
  assert.equal(await journalLength(db, "default"), 3);

  rmSync(file); // a lost disk
  assert.deepEqual(await reconcileJournal(db, file, "default"), { restored: true, appended: 0 });
  assert.equal(readFileSync(file, "utf8"), lines.join("\n") + "\n");

  await assert.rejects(db.query("DELETE FROM journal"), /append only/);
  await assert.rejects(db.query("UPDATE journal SET seal = 'x'"), /append only/);

  writeFileSync(file, lines[0]!.replace("r1", "rX") + "\n"); // edited line: its seal no longer matches
  await assert.rejects(reconcileJournal(db, file, "default"), /broken|disagree/);
  await db.close();
  rmSync(dir, { recursive: true, force: true });
});
