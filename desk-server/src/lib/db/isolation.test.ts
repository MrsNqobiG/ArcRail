import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { GENESIS, sealLine } from "../arcrail/journal.ts";
import { emptyBooks } from "../poc/books.ts";
import { createStore } from "../poc/storecore.ts";
import { pgPersistence } from "../poc/storepg.server.ts";
import { exportDb, restoreDb } from "./backup.server.ts";
import { migrate } from "./db.server.ts";
import { journalLength, journalText, mirrorJournal } from "./journal.db.server.ts";
import { createMerchant, listMerchants } from "./merchants.server.ts";
import { memDb } from "./testdb.ts";

const seed = (id: string) => { const b = emptyBooks("0x" + "2".repeat(40)); b.org.name = id; return b; };
const chain = (ids: string[]) => {
  let h = GENESIS;
  return ids.map((id) => { const l = sealLine(h, { id }); h = (JSON.parse(l) as { seal: string }).seal; return l + "\n"; }).join("");
};
const customer = (id: string) => ({ id, name: id, kind: "customer" as const });

async function two() {
  const db = await memDb();
  await migrate(db);
  await createMerchant(db, "acme", "Acme Cafe");
  await createMerchant(db, "zulu", "Zulu Tools");
  const mk = () => createStore(pgPersistence(async () => db, { waitMs: 3000 }), seed, { remote: true });
  return { db, s: mk(), mk };
}

test("one merchant can never read or write another merchant's books", async () => {
  const { db, s, mk } = await two();
  await s.mutate((b) => { b.contacts.push(customer("c_acme")); }, "acme");
  await s.mutate((b) => { b.contacts.push(customer("c_zulu")); }, "zulu");
  assert.deepEqual(s.load("acme").contacts.map((c) => c.id), ["c_acme"]);
  assert.deepEqual(s.load("zulu").contacts.map((c) => c.id), ["c_zulu"]);
  assert.equal(s.load("acme").org.name, "acme");

  const other = mk(); // a fresh server instance sees the same split, and only loads what it asks for
  await other.ready("zulu");
  assert.deepEqual(other.load("zulu").contacts.map((c) => c.id), ["c_zulu"]);
  assert.throws(() => other.load("acme"), /not loaded/);

  const before = (await db.query("SELECT version FROM books WHERE merchant_id = 'zulu'")).rows[0];
  await s.mutate((b) => { b.contacts.push(customer("c2")); }, "acme");
  assert.deepEqual((await db.query("SELECT version FROM books WHERE merchant_id = 'zulu'")).rows[0], before, "zulu's row is untouched by acme's write");
  await db.close();
});

test("merchants do not block each other; unknown or malformed merchants are refused", async () => {
  const { db, s } = await two();
  const held = await pgPersistence(async () => db, { waitMs: 200 }).acquire("acme"); // acme is busy...
  await s.mutate((b) => { b.contacts.push(customer("c")); }, "zulu"); // ...zulu is not
  await assert.rejects(pgPersistence(async () => db, { waitMs: 150 }).acquire("acme"), /busy/);
  await held.release();
  await assert.rejects(s.mutate(() => 1, "ghost"), /Unknown merchant/);
  await assert.rejects(s.mutate(() => 1, "x'; DROP TABLE books;--"), /Bad merchant id/);
  assert.equal(Number((await db.query("SELECT count(*) AS n FROM books")).rows[0]!.n), 2);
  await db.close();
});

test("journals are separate chains per merchant", async () => {
  const { db } = await two();
  await mirrorJournal(db, "acme", chain(["a1", "a2"]));
  await mirrorJournal(db, "zulu", chain(["z1"]));
  assert.equal(await journalLength(db, "acme"), 2);
  assert.equal(await journalLength(db, "zulu"), 1);
  assert.equal(await journalText(db, "zulu"), chain(["z1"]));
  assert.ok(!(await journalText(db, "acme")).includes("z1"));
  await assert.rejects(mirrorJournal(db, "zulu", chain(["a1", "a2"])), /disagree/, "acme's chain cannot be written into zulu's");
  await db.close();
});

test("backup and restore keep every merchant apart", async () => {
  const { db, s } = await two();
  await s.mutate((b) => { b.contacts.push(customer("c_acme")); }, "acme");
  await s.mutate(() => undefined, "zulu");
  const fresh = await memDb();
  await migrate(fresh);
  await restoreDb(fresh, await exportDb(db));
  assert.deepEqual((await listMerchants(fresh)).map((m) => m.id).sort(), ["acme", "default", "zulu"]);
  const read = (id: string) => pgPersistence(async () => fresh).read(id);
  assert.equal((await read("acme"))?.contacts.length, 1);
  assert.equal((await read("zulu"))?.contacts.length, 0);
  await db.close();
  await fresh.close();
});

test("every query on a merchant table names the merchant", () => {
  let seen = 0;
  for (const f of ["../poc/storepg.server.ts", "./journal.db.server.ts"]) {
    const src = readFileSync(new URL(f, import.meta.url), "utf8");
    for (const m of src.matchAll(/query(?:<[^>]*>)?\(\s*[`"]((?:SELECT|UPDATE|DELETE|INSERT)[^`"]*)[`"]/g)) {
      const sql = m[1]!;
      if (/\b(books|journal)\b/.test(sql)) { seen++; assert.match(sql, /merchant_id/, `${f}: ${sql}`); }
    }
  }
  assert.ok(seen >= 6, "the scan found the queries");
});
