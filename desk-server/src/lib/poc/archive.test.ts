/** Fresh books on the Circle wallets; the old books and engine record archived and still readable. Never deleted. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { archiveData, freshStartBlocker, listArchives, readArchive } from "./archive.server.ts";
import { emptyBooks, enableSettlement, type Books } from "./books.ts";
import { usdc } from "./money.ts";

const OLD = "0x4d222afef3d3d82c11b1c4e3a1ee0e8e77b7fcd4";
const NEW = "0x095c000000000000000000000000000000004ee3";

function dataDir(b: Books = emptyBooks(OLD)) {
  const dir = mkdtempSync(join(tmpdir(), "arc-archive-"));
  mkdirSync(join(dir, "evidence"));
  writeFileSync(join(dir, "poc-books.json"), JSON.stringify(b));
  writeFileSync(join(dir, "journal.jsonl"), '{"seal":"x","prev":"0","body":{"id":"poc-1"}}\n');
  return dir;
}

test("archiving copies the books and the engine journal into archive/<stamp>, leaving the originals in place", () => {
  const dir = dataDir();
  const out = archiveData(dir, "2026-11-28");
  assert.deepEqual(out.files.sort(), ["journal.jsonl", "poc-books.json"]);
  for (const f of ["poc-books.json", "journal.jsonl"]) {
    assert.equal(readFileSync(join(dir, "archive", "2026-11-28", f), "utf8"), readFileSync(join(dir, f), "utf8"));
    assert.ok(existsSync(join(dir, f)), `${f} must not be moved or deleted`);
  }
});

test("an archive is never overwritten", () => {
  const dir = dataDir();
  archiveData(dir, "2026-11-28");
  assert.throws(() => archiveData(dir, "2026-11-28"), /already exists/);
  assert.throws(() => archiveData(dir, "../escape"), /stamp/);
});

test("archives are listed with a summary and read back read-only", () => {
  const b = emptyBooks(OLD);
  b.sales.push({ id: "s1" } as never);
  const dir = dataDir(b);
  archiveData(dir, "2026-11-28");
  const list = listArchives(dir);
  assert.equal(list.length, 1);
  assert.equal(list[0]!.stamp, "2026-11-28");
  assert.equal(list[0]!.collectionWallet, OLD);
  assert.equal(list[0]!.invoices, 1);
  assert.equal(readArchive(dir, "2026-11-28")!.org.collectionWallet, OLD);
  assert.equal(readArchive(dir, "nope"), null);
  assert.equal(readArchive(dir, "../poc-books.json"), null, "no path escape");
});

test("a fresh start is refused while money is in flight, or when the books are already on these wallets", () => {
  const b = emptyBooks(OLD);
  enableSettlement(b, "0x5c75fcba47664aac738ececc113bcbfc10032fd8");
  assert.equal(freshStartBlocker(b, NEW), null);
  b.settlements!.push({ id: "stl_1", receiptTx: "0x1", gross: "1", fee: "0", net: "1", status: "sending", queuedAt: "" });
  assert.match(freshStartBlocker(b, NEW)!, /in flight/);
  b.settlements![0]!.status = "settled";
  b.transfers = [{ id: "x", requestId: "r", amount: usdc("0.01").toString(), memo: "m", status: "sending", sendingAt: "" }];
  assert.match(freshStartBlocker(b, NEW)!, /in flight/);
  b.transfers = [];
  assert.match(freshStartBlocker(b, OLD)!, /already/);
});

test("fresh start twice on the same day: the second archive gets a time stamp, both are kept and readable", async () => {
  const { archiveStamp } = await import("./archive.server.ts");
  const dir = dataDir();
  const first = archiveStamp(new Date("2026-11-28T09:15:02.345Z"), listArchives(dir).map((a) => a.stamp));
  assert.equal(first, "2026-11-28");
  archiveData(dir, first);
  const second = archiveStamp(new Date("2026-11-28T10:10:10.123Z"), listArchives(dir).map((a) => a.stamp));
  assert.equal(second, "2026-11-28T101010Z");
  archiveData(dir, second);
  assert.deepEqual(listArchives(dir).map((a) => a.stamp).sort(), ["2026-11-28", "2026-11-28T101010Z"]);
  assert.ok(readArchive(dir, second));
});

test("archiving writes the live books it is given, even when no books file exists on disk", async () => {
  const { mkdtempSync, readFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { emptyBooks } = await import("./books.ts");
  const { archiveData } = await import("./archive.server.ts");
  const dir = mkdtempSync(join(tmpdir(), "arch-live-"));
  const live = emptyBooks("0x" + "2".repeat(40));
  live.contacts.push({ id: "c_live", name: "Live", kind: "customer" });
  const out = archiveData(dir, "2030-01-01", live);
  assert.deepEqual(out.files, ["poc-books.json"]);
  assert.equal(JSON.parse(readFileSync(join(out.dir, "poc-books.json"), "utf8")).contacts[0].id, "c_live");
  rmSync(dir, { recursive: true, force: true });
});
