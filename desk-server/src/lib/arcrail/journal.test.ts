import assert from "node:assert/strict";
import { test } from "node:test";
import { GENESIS, readChain, resealAll, sealLine } from "./journal.ts";

function chain(bodies: unknown[]): string {
  let head = GENESIS;
  return bodies
    .map((body) => {
      const line = sealLine(head, body);
      head = (JSON.parse(line) as { seal: string }).seal;
      return line;
    })
    .join("\n");
}

test("an untouched journal reads back intact", () => {
  const read = readChain<{ n: number }>(chain([{ n: 1 }, { n: 2 }, { n: 3 }]));
  assert.equal(read.intact, true);
  assert.deepEqual(read.bodies, [{ n: 1 }, { n: 2 }, { n: 3 }]);
  assert.notEqual(read.head, GENESIS);
});

test("an empty journal is intact at genesis", () => {
  assert.deepEqual(readChain(""), { bodies: [], head: GENESIS, intact: true, brokenAt: null });
});

test("an edited line is detected", () => {
  const text = chain([{ amount: "1" }, { amount: "2" }]).replace('"amount":"1"', '"amount":"9"');
  const read = readChain(text);
  assert.equal(read.intact, false);
  assert.equal(read.brokenAt, 1);
});

test("a removed line is detected", () => {
  const lines = chain([{ n: 1 }, { n: 2 }, { n: 3 }]).split("\n");
  const read = readChain([lines[0], lines[2]].join("\n"));
  assert.equal(read.intact, false);
  assert.equal(read.brokenAt, 2);
  assert.equal(read.bodies.length, 1);
});

test("a torn last line is detected", () => {
  const read = readChain(chain([{ n: 1 }]) + '\n{"seal":"ab');
  assert.equal(read.intact, false);
  assert.equal(read.brokenAt, 2);
});

/* ── repair: re-seal a forked journal without touching any entry ── */

/** Two writers that each appended from their own view of the last line, as in the 27 Nov incident. */
function forked(): string {
  const a = chain([{ n: 1 }, { n: 2 }]).split("\n");
  const headAfter2 = (JSON.parse(a[1]!) as { seal: string }).seal;
  const headAfter1 = (JSON.parse(a[0]!) as { seal: string }).seal;
  const writerA3 = sealLine(headAfter2, { n: 3, id: "settle-0xbd06", txHash: "0x0115" });
  const writerB3 = sealLine(headAfter1, { n: 4, id: "settle-0xbd06", txHash: "0x2ed8" });
  return [...a, writerA3, writerB3].join("\n") + "\n";
}

test("a forked journal re-seals into one intact chain with every entry, in order, unchanged", () => {
  const text = forked();
  assert.equal(readChain(text).intact, false);
  const r = resealAll(text);
  assert.ok(r.ok, r.ok ? "" : r.reason);
  const after = readChain(r.text);
  assert.equal(after.intact, true);
  const before = text
    .trim()
    .split("\n")
    .map((l) => JSON.stringify((JSON.parse(l) as { body: unknown }).body));
  assert.deepEqual(
    after.bodies.map((b) => JSON.stringify(b)),
    before,
  );
  assert.deepEqual(r.forkedAt, [4]);
  assert.equal(r.lines, 4);
});

test("an intact journal re-seals to exactly the same text", () => {
  const text = chain([{ n: 1 }, { n: 2 }]) + "\n";
  const r = resealAll(text);
  assert.ok(r.ok);
  assert.equal(r.text, text);
  assert.deepEqual(r.forkedAt, []);
});

test("a line whose content was edited is tampering, not a fork: the repair refuses", () => {
  const text = chain([{ amount: "1" }, { amount: "2" }]).replace('"amount":"2"', '"amount":"9"');
  const r = resealAll(text);
  assert.equal(r.ok, false);
  assert.match(r.ok ? "" : r.reason, /line 2/);
});

test("a torn line is refused, not dropped", () => {
  const r = resealAll(chain([{ n: 1 }]) + '\n{"seal":"ab');
  assert.equal(r.ok, false);
  assert.match(r.ok ? "" : r.reason, /line 2/);
});
