import assert from "node:assert/strict";
import { test } from "node:test";
import { GENESIS, readChain, sealLine } from "./journal.ts";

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
