/**
 * Re-check an evidence file with no network and no trust in the desk that produced it.
 *   npm run verify-evidence -- path/to/arcrail-evidence-0x….json
 */
import { readFileSync } from "node:fs";
import { verifyEvidence, type Evidence } from "../src/lib/arcrail/proof.ts";

const file = process.argv[2];
if (!file) {
  console.error("Usage: npm run verify-evidence -- <evidence.json>");
  process.exit(2);
}
const evidence = JSON.parse(readFileSync(file, "utf8")) as Evidence;
const verdict = await verifyEvidence(evidence);
for (const c of verdict.checks) {
  console.log(`${c.ok ? "PASS" : "FAIL"}  ${c.label.padEnd(24)} ${c.detail}`);
}
console.log(
  `\n${verdict.proven ? "PROVEN" : "NOT PROVEN"} · ${verdict.status} · block ${verdict.blockNumber} · ${verdict.from} -> ${verdict.to} · ${verdict.valueWei} wei`,
);
process.exit(verdict.proven ? 0 : 1);
