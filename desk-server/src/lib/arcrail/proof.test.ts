import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { keccak256, type Hex } from "viem";
import {
  EMPTY_ROOT,
  encodeReceipt,
  headerHash,
  orderedTrieRoot,
  verifyEvidence,
  type Evidence,
  type RawHeader,
  type RawReceipt,
} from "./proof.ts";

/** A real Arc testnet block (72347073), captured from a public operator. */
const fx = JSON.parse(readFileSync(new URL("./proof.fixture.json", import.meta.url), "utf8")) as {
  header: RawHeader;
  txHashes: Hex[];
  raws: Hex[];
  receipts: RawReceipt[];
};

const OTHER_BLOCK = ("0x" + "11".repeat(32)) as Hex;

const evidence = (over: Partial<Evidence> = {}): Evidence => ({
  version: 1,
  chainId: 5042002,
  txHash: fx.txHashes[0]!,
  blockTransactions: fx.raws,
  blockReceipts: fx.receipts,
  header: fx.header,
  index: 0,
  attestations: [
    { provider: "circle", ok: true, blockHash: fx.header.hash },
    { provider: "drpc", ok: true, blockHash: fx.header.hash },
    { provider: "quicknode", ok: false, error: "timeout" },
  ],
  finalizedBlock: BigInt(fx.header.number).toString(),
  gatheredAt: "2026-11-14T00:00:00.000Z",
  ...over,
});

test("empty trie root is the well-known constant", () => {
  assert.equal(
    orderedTrieRoot([]),
    "0x56e81f171bcc55a6ff8345e692c0f86e5b48e01b996cadc001622fb5e363b421",
  );
  assert.equal(orderedTrieRoot([]), EMPTY_ROOT);
});

test("a real block: both roots and the block hash are recomputed exactly", () => {
  assert.deepEqual(
    fx.raws.map((r) => keccak256(r)),
    fx.txHashes,
  );
  assert.equal(orderedTrieRoot(fx.raws), fx.header.transactionsRoot);
  assert.equal(orderedTrieRoot(fx.receipts.map(encodeReceipt)), fx.header.receiptsRoot);
  assert.equal(headerHash(fx.header), fx.header.hash);
});

test("honest evidence is proven and final", async () => {
  const v = await verifyEvidence(evidence());
  assert.equal(v.proven, true);
  assert.equal(v.final, true);
  assert.deepEqual(v.agreeing, ["circle", "drpc"]);
});

test("a swapped transaction breaks the proof", async () => {
  const raws = [...fx.raws];
  [raws[0], raws[1]] = [raws[1]!, raws[0]!];
  const v = await verifyEvidence(evidence({ blockTransactions: raws }));
  assert.equal(v.proven, false);
  assert.equal(v.checks.find((c) => c.id === "tx-root")?.ok, false);
});

test("a forged receipt status breaks the proof", async () => {
  const receipts = fx.receipts.map((r, i) => (i === 0 ? { ...r, status: "0x0" } : r));
  const v = await verifyEvidence(evidence({ blockReceipts: receipts }));
  assert.equal(v.proven, false);
  assert.equal(v.status, "unknown");
});

test("a tampered header no longer hashes to the block hash", async () => {
  const v = await verifyEvidence(evidence({ header: { ...fx.header, gasUsed: "0x1" } }));
  assert.equal(v.checks.find((c) => c.id === "header")?.ok, false);
  assert.equal(v.proven, false);
});

test("one operator is not enough, and any dissent refuses", async () => {
  const one = await verifyEvidence(
    evidence({ attestations: [{ provider: "circle", ok: true, blockHash: fx.header.hash }] }),
  );
  assert.equal(one.proven, false);
  const split = await verifyEvidence(
    evidence({
      attestations: [
        { provider: "circle", ok: true, blockHash: fx.header.hash },
        { provider: "drpc", ok: true, blockHash: fx.header.hash },
        { provider: "blockdaemon", ok: true, blockHash: OTHER_BLOCK },
      ],
    }),
  );
  assert.equal(split.proven, false);
  assert.deepEqual(split.dissenting, ["blockdaemon"]);
});

test("a transfer that differs from the signed intent is refused", async () => {
  const v = await verifyEvidence(evidence(), {
    from: "0x" + "22".repeat(20),
    to: "0x" + "33".repeat(20),
    valueWei: "1",
    chainId: 5042002,
  });
  assert.equal(v.checks.find((c) => c.id === "intent")?.ok, false);
  assert.equal(v.proven, false);
});

test("not final until the chain says so", async () => {
  const v = await verifyEvidence(evidence({ finalizedBlock: "1" }));
  assert.equal(v.proven, true);
  assert.equal(v.final, false);
});

test("a plain transfer cannot pass as a memo payment: the call and the receipt are both checked", async () => {
  const v = await verifyEvidence(evidence(), {
    from: "0x" + "22".repeat(20),
    to: "0x" + "33".repeat(20),
    valueWei: "10000000000000000",
    chainId: 5042002,
    call: {
      to: "0x5294E9927c3306DcBaDb03fe70b92e01cCede505",
      data: "0x12345678",
      memo: { memoId: ("0x" + "00".repeat(32)) as Hex, inner: "0x" },
    },
  });
  assert.equal(v.checks.find((c) => c.id === "intent")?.ok, false);
  assert.equal(v.checks.find((c) => c.id === "paid")?.ok, false);
  assert.equal(v.proven, false);
});
