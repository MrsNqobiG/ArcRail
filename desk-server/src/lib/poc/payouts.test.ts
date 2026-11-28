import assert from "node:assert/strict";
import { test } from "node:test";
import { GENESIS, sealLine } from "../arcrail/journal.ts";
import { engineOutcome, journalRecord } from "./payouts.ts";

function journal(bodies: { id: string; status: string; txHash: string }[]) {
  let head = GENESIS;
  const lines: string[] = [];
  for (const b of bodies) {
    const line = sealLine(head, b);
    lines.push(line);
    head = (JSON.parse(line) as { seal: string }).seal;
  }
  return lines.join("\n") + "\n";
}

test("journalRecord returns the last line for a request id, read from the sealed journal", () => {
  const text = journal([
    { id: "settle-0xaa", status: "signed", txHash: "0x01" },
    { id: "other", status: "success", txHash: "0x02" },
    { id: "settle-0xaa", status: "success", txHash: "0x01" },
  ]);
  assert.deepEqual(journalRecord(text, "settle-0xaa"), { status: "success", txHash: "0x01" });
  assert.equal(journalRecord(text, "settle-0xbb"), null);
  assert.equal(journalRecord("", "settle-0xaa"), null);
});

test("engineOutcome: what to do with a sending payout, without ever sending again", () => {
  assert.deepEqual(engineOutcome({ status: "success", txHash: "0x01" }), { kind: "settled", txHash: "0x01" });
  assert.deepEqual(engineOutcome({ status: "reverted", txHash: "0x01" }), { kind: "failed", reason: "The payout transfer ended reverted. It will be sent again with a new attempt id." });
  assert.equal(engineOutcome({ status: "dropped", txHash: "0x01" }).kind, "failed");
  assert.deepEqual(engineOutcome({ status: "pending", txHash: "0x01" }), { kind: "in_flight", txHash: "0x01" });
  assert.deepEqual(engineOutcome({ status: "signed", txHash: "0x01" }), { kind: "in_flight", txHash: "0x01" });
  assert.deepEqual(engineOutcome(null), { kind: "unknown" });
});

test("shortfall after queued payouts: exactly what keeps the collection ledger at zero, never negative", async () => {
  const { shortfallAfterQueued } = await import("./books.ts");
  const u = (x: string) => BigInt(Math.round(Number(x) * 1e6)) * 10n ** 12n;
  assert.equal(shortfallAfterQueued(u("0.004740"), u("0.019700")), u("0.014960"));
  assert.equal(shortfallAfterQueued(u("0.05"), u("0.0197")), 0n);
  assert.equal(shortfallAfterQueued(0n, 0n), 0n);
});
