/** The compliance API actions: retention bounds, unknown actions fall through, and a reset archives the evidence first. */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const dir = mkdtempSync(join(tmpdir(), "arcrail-compliance-"));
process.env.ARC_DATA_DIR = dir; // before the server module reads it
const { archiveBeforeReset, complianceAction } = await import("./actions.server.ts");
const { NOT_MINE } = await import("../xero.ts");
const { emptyBooks, observe } = await import("../books.ts");
const { complianceOf } = await import("./state.ts");

const WALLET = "0x00000000000000000000000000000000000c0111";

test("retention: 5 to 10 whole years; 5 is the floor", () => {
  const b = emptyBooks(WALLET);
  for (const bad of [4, 11, 5.5, "x"]) assert.throws(() => complianceAction(b, "compliance.retention", { recordsYears: bad }), /5 to 10 years/);
  complianceAction(b, "compliance.retention", { recordsYears: 7 });
  assert.equal(complianceOf(b).retention.recordsYears, 7);
  assert.throws(() => complianceAction(b, "compliance.retention", { erasure: "delete" }), /anonymise or hold/);
  complianceAction(b, "compliance.retention", { erasure: "hold" });
  assert.equal(complianceOf(b).retention.erasure, "hold");
});

test("an action the controls do not own falls through untouched", () => {
  assert.equal(complianceAction(emptyBooks(WALLET), "sales.create", {}), NOT_MINE);
});

test("audit file action: CSV by default, JSON on request", () => {
  const b = emptyBooks(WALLET);
  const csv = complianceAction(b, "compliance.auditFile", { from: "2026-01-01", to: "2026-12-31" }) as { contentType: string };
  assert.equal(csv.contentType, "text/csv");
  const json = complianceAction(b, "compliance.auditFile", { from: "2026-01-01", to: "2026-12-31", format: "json" }) as { contentType: string };
  assert.equal(json.contentType, "application/json");
});

test("before a reset, the full audit file is written to the data folder", () => {
  const b = emptyBooks(WALLET);
  observe(b, { txHash: `0x${"b".repeat(64)}`, block: 1, from: "0x1111111111111111111111111111111111111111", to: WALLET, amount: "1", at: "2026-11-20T10:00:00.000Z", direction: "in" });
  const path = archiveBeforeReset(b, new Date("2026-11-28T00:00:00Z"));
  assert.ok(path && existsSync(path));
  assert.ok(readdirSync(join(dir, "records")).length >= 1);
  const j = JSON.parse(readFileSync(path!, "utf8"));
  assert.equal(j.records.length, 1);
  assert.equal(j.records[0].txHash, `0x${"b".repeat(64)}`);
});
