import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { GENESIS, readChain, sealLine } from "./journal.ts";

const script = new URL("../../../scripts/repair-journal.ts", import.meta.url);

function forkedJournal(): string {
  const l1 = sealLine(GENESIS, { id: "a", txHash: "0x01" });
  const s1 = (JSON.parse(l1) as { seal: string }).seal;
  const l2 = sealLine(s1, { id: "settle-0xbd06", txHash: "0x0115" });
  const l3 = sealLine(s1, { id: "settle-0xbd06", txHash: "0x2ed8" });
  return [l1, l2, l3].join("\n") + "\n";
}

function run(dir: string, ...args: string[]) {
  try {
    const out = execFileSync(
      process.execPath,
      [script.pathname.replace(/^\/([A-Za-z]:)/, "$1"), join(dir, "journal.jsonl"), ...args],
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    return { code: 0, out };
  } catch (e) {
    const err = e as { status: number; stdout: string; stderr: string };
    return { code: err.status, out: err.stdout + err.stderr };
  }
}

test("the script archives the original, re-seals in place, and the engine's verifier accepts it", () => {
  const dir = mkdtempSync(join(tmpdir(), "arc-repair-"));
  try {
    const original = forkedJournal();
    writeFileSync(join(dir, "journal.jsonl"), original);
    const r = run(dir, "--stamp", "20261127T000000Z");
    assert.equal(r.code, 0, r.out);
    assert.equal(
      readFileSync(join(dir, "journal.broken-20261127T000000Z.jsonl"), "utf8"),
      original,
    );
    const after = readChain<{ id: string; txHash: string }>(
      readFileSync(join(dir, "journal.jsonl"), "utf8"),
    );
    assert.equal(after.intact, true);
    assert.deepEqual(
      after.bodies.map((b) => b.txHash),
      ["0x01", "0x0115", "0x2ed8"],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the script refuses while the engine's send lock is held", () => {
  const dir = mkdtempSync(join(tmpdir(), "arc-repair-"));
  try {
    const original = forkedJournal();
    writeFileSync(join(dir, "journal.jsonl"), original);
    writeFileSync(join(dir, "send.lock"), JSON.stringify({ pid: 1, at: Date.now() }));
    const r = run(dir, "--stamp", "x");
    assert.notEqual(r.code, 0);
    assert.match(r.out, /send lock/);
    assert.equal(readFileSync(join(dir, "journal.jsonl"), "utf8"), original, "untouched");
    assert.equal(existsSync(join(dir, "journal.broken-x.jsonl")), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the script refuses if the archive name is already taken", () => {
  const dir = mkdtempSync(join(tmpdir(), "arc-repair-"));
  try {
    const original = forkedJournal();
    writeFileSync(join(dir, "journal.jsonl"), original);
    writeFileSync(join(dir, "journal.broken-x.jsonl"), "earlier archive");
    const r = run(dir, "--stamp", "x");
    assert.notEqual(r.code, 0);
    assert.match(r.out, /already exists/);
    assert.equal(readFileSync(join(dir, "journal.jsonl"), "utf8"), original);
    assert.equal(readFileSync(join(dir, "journal.broken-x.jsonl"), "utf8"), "earlier archive");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an intact journal is left alone", () => {
  const dir = mkdtempSync(join(tmpdir(), "arc-repair-"));
  try {
    const intact = sealLine(GENESIS, { id: "a" }) + "\n";
    writeFileSync(join(dir, "journal.jsonl"), intact);
    const r = run(dir, "--stamp", "x");
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /already intact/);
    assert.deepEqual(readdirSync(dir), ["journal.jsonl"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a refused repair (an edited line) releases the send lock and changes nothing", () => {
  const dir = mkdtempSync(join(tmpdir(), "arc-repair-"));
  try {
    const tampered = forkedJournal().replace('"txHash":"0x0115"', '"txHash":"0x9999"');
    writeFileSync(join(dir, "journal.jsonl"), tampered);
    const r = run(dir, "--stamp", "x");
    assert.notEqual(r.code, 0);
    assert.match(r.out, /tampering/);
    assert.equal(readFileSync(join(dir, "journal.jsonl"), "utf8"), tampered);
    assert.deepEqual(readdirSync(dir), ["journal.jsonl"], "no archive, no lock left behind");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
