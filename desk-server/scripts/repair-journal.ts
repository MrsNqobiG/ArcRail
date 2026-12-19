/**
 * Repair a desk journal whose seals broke because two writers forked it (27 Nov 2026 incident).
 *
 *   node scripts/repair-journal.ts [path/to/journal.jsonl] [--stamp 20261127T151000Z]
 *
 * - Holds the engine's send lock for the whole repair, and refuses if a send holds it.
 * - Refuses if any line was edited (its content no longer matches its own seal) or is torn.
 * - Keeps every entry, in order, byte-for-byte; only `prev` and `seal` are recomputed.
 * - Writes the original to journal.broken-<stamp>.jsonl first, refusing if that name exists.
 * - Re-reads the result with the engine's own verifier and restores the original on any doubt.
 * Approved by the operator on 27 Nov 2026 (option a).
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { readChain, resealAll } from "../src/lib/arcrail/journal.ts";
import { acquireSendLock } from "../src/lib/arcrail/sendlock.ts";

const args = process.argv.slice(2);
const stampAt = args.indexOf("--stamp");
const stamp =
  stampAt >= 0
    ? args.splice(stampAt, 2)[1]!
    : new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+/, "");
const file = resolve(
  args[0] ??
    join(process.env.ARC_DATA_DIR?.trim() || join(process.cwd(), ".data"), "journal.jsonl"),
);
const dir = dirname(file);
let release: () => void = () => undefined;
const fail = (msg: string): never => {
  release(); // never leave the send lock behind: the desk would be blocked
  console.error(`Refused: ${msg}`);
  process.exit(1);
};

if (!existsSync(file)) fail(`${file} does not exist.`);
const original = readFileSync(file, "utf8");
const before = readChain(original);
const count = (t: string) => t.split("\n").filter((l) => l.trim() !== "").length;
if (before.intact) {
  console.log(
    `${basename(file)} is already intact (${before.bodies.length} lines). Nothing changed.`,
  );
  process.exit(0);
}

try {
  release = await acquireSendLock(dir, { timeoutMs: 0, pollMs: 1 });
} catch {
  fail("the engine's send lock is held: a send is running. Stop the desk, then run this again.");
}
try {
  const r = resealAll(original);
  if (!r.ok) fail(r.reason);
  const fixed = r as Extract<typeof r, { ok: true }>;
  const archive = join(dir, `journal.broken-${stamp}.jsonl`);
  if (existsSync(archive)) fail(`${basename(archive)} already exists. Nothing was changed.`);
  writeFileSync(archive, original, { flag: "wx" });
  const tmp = `${file}.repair-tmp`;
  writeFileSync(tmp, fixed.text, { flag: "w" });
  renameSync(tmp, file);

  // Check with the engine's own verifier; on any doubt put the original back.
  const after = readChain(readFileSync(file, "utf8"));
  const bodiesOf = (t: string) =>
    t
      .split("\n")
      .filter((l) => l.trim() !== "")
      .map((l) => JSON.stringify((JSON.parse(l) as { body: unknown }).body));
  const same =
    after.intact &&
    JSON.stringify(after.bodies.map((b) => JSON.stringify(b))) ===
      JSON.stringify(bodiesOf(original));
  if (!same) {
    writeFileSync(file, original);
    fail(
      "the re-sealed journal did not verify with every entry unchanged. The original was put back.",
    );
  }
  console.log(
    JSON.stringify(
      {
        repaired: basename(file),
        archive: basename(archive),
        linesBefore: count(original),
        linesAfter: after.bodies.length,
        brokenAtBefore: before.brokenAt,
        forkedAt: fixed.forkedAt,
        intactAfter: after.intact,
      },
      null,
      1,
    ),
  );
} finally {
  release();
}
