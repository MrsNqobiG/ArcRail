import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { HOUR_S, sumOutflows } from "./chaincap.ts";
import { readChainSpend, type SpendClient } from "./chaincap.server.ts";

const DESK = "0x5c75FCBa47664aAc738eceCc113bCBfC10032fd8";
const RECEIVER = "0x4d222AFef3d3D82C11B1c4e3A1ee0E8E77B7FcD4";
const STRANGER = "0x3333333333333333333333333333333333333333";
const CENT = 10_000_000_000_000_000n;
const NOW = 1_800_000_000; // seconds

/* ── what counts ─────────────────────────────────────────────── */

test("everything that left either desk wallet in the last hour counts; incoming and strangers do not", () => {
  const spent = sumOutflows(
    [
      { from: DESK, to: RECEIVER, value: CENT, ts: NOW - 10 },
      { from: RECEIVER.toLowerCase(), to: DESK, value: 2n * CENT, ts: NOW - 20 }, // address case ignored
      { from: STRANGER, to: DESK, value: 99n * CENT, ts: NOW - 30 }, // incoming: not ours to cap
      { from: STRANGER, to: STRANGER, value: 99n * CENT, ts: NOW - 40 },
    ],
    [DESK, RECEIVER],
    NOW,
  );
  assert.equal(spent, 3n * CENT);
});

test("the window edge: exactly one hour old has rolled off, one second younger still counts", () => {
  const at = (ts: number) =>
    sumOutflows([{ from: DESK, to: RECEIVER, value: CENT, ts }], [DESK, RECEIVER], NOW);
  assert.equal(at(NOW - HOUR_S), 0n);
  assert.equal(at(NOW - HOUR_S + 1), CENT);
  assert.equal(at(NOW - HOUR_S - 1), 0n);
  assert.equal(at(NOW), CENT);
});

/* ── reading it from the chain ───────────────────────────────── */

/** A fake operator: one block per second, logs placed at given blocks, optional failures. */
function fakeClient(
  logs: { block: bigint; from: string; value: bigint }[],
  o: {
    head?: bigint;
    failRange?: (from: bigint, to: bigint) => boolean;
    noTimestamps?: boolean;
  } = {},
): SpendClient & { ranges: [bigint, bigint][] } {
  const head = o.head ?? 100_000n;
  const tsOf = (n: bigint) => NOW - Number(head - n); // block `head` is at NOW, one block per second
  const ranges: [bigint, bigint][] = [];
  return {
    ranges,
    async getBlockNumber() {
      return head;
    },
    async getBlock({ blockNumber }) {
      return { number: blockNumber, timestamp: BigInt(tsOf(blockNumber)) };
    },
    async getLogs({ fromBlock, toBlock, args }) {
      ranges.push([fromBlock, toBlock]);
      if (o.failRange?.(fromBlock, toBlock)) throw new Error("operator refused");
      const who = (args.from as string[]).map((a) => a.toLowerCase());
      return logs
        .filter(
          (l) => l.block >= fromBlock && l.block <= toBlock && who.includes(l.from.toLowerCase()),
        )
        .map((l) => ({
          blockNumber: l.block,
          blockTimestamp: o.noTimestamps ? undefined : BigInt(tsOf(l.block)),
          args: { from: l.from, to: RECEIVER, value: l.value },
        }));
    },
  };
}

test("the chain read covers the whole hour in operator-sized chunks and sums our outflows", async () => {
  const c = fakeClient([
    { block: 100_000n - 10n, from: DESK, value: CENT },
    { block: 100_000n - 3000n, from: RECEIVER, value: 2n * CENT },
    { block: 100_000n - 3700n, from: DESK, value: 50n * CENT }, // older than an hour
  ]);
  const spent = await readChainSpend([DESK, RECEIVER], { client: c, nowS: NOW, chunk: 1000 });
  assert.equal(spent, 3n * CENT);
  // Contiguous, no gaps, and reaching back at least one hour.
  for (let i = 1; i < c.ranges.length; i++) assert.equal(c.ranges[i]![0], c.ranges[i - 1]![1] + 1n);
  assert.ok(c.ranges[0]![0] <= 100_000n - 3600n);
  assert.equal(c.ranges.at(-1)![1], 100_000n);
  assert.ok(c.ranges.every(([a, b]) => b - a + 1n <= 1000n));
});

test("missing log timestamps are read from the block", async () => {
  const c = fakeClient([{ block: 100_000n - 5n, from: DESK, value: CENT }], { noTimestamps: true });
  assert.equal(await readChainSpend([DESK, RECEIVER], { client: c, nowS: NOW, chunk: 1000 }), CENT);
});

test("any part of the hour that cannot be read fails the whole read (never a partial sum)", async () => {
  const c = fakeClient([{ block: 100_000n - 10n, from: DESK, value: CENT }], {
    failRange: (a) => a < 99_000n,
  });
  await assert.rejects(readChainSpend([DESK, RECEIVER], { client: c, nowS: NOW, chunk: 1000 }));
});

test("a chain read that hangs times out instead of waiting forever", async () => {
  const hang: SpendClient = {
    getBlockNumber: () => new Promise(() => undefined),
    getBlock: () => new Promise(() => undefined),
    getLogs: () => new Promise(() => undefined),
  };
  await assert.rejects(
    readChainSpend([DESK, RECEIVER], { client: hang, nowS: NOW, timeoutMs: 50 }),
    /time/,
  );
});

test("a slow or hanging first operator does not use up the budget: the first complete read wins", async () => {
  // Live audit 27 Nov: operators were tried one after another in one 15 s budget, so a slow first
  // operator left a payout queued with "Couldn't confirm this hour's spending".
  const hang: SpendClient = {
    getBlockNumber: () => new Promise(() => undefined),
    getBlock: () => new Promise(() => undefined),
    getLogs: () => new Promise(() => undefined),
  };
  const good = fakeClient([{ block: 100_000n - 10n, from: DESK, value: CENT }]);
  const spent = await readChainSpend([DESK, RECEIVER], { clients: [hang, good], nowS: NOW, chunk: 1000, timeoutMs: 500, hedgeMs: 50 });
  assert.equal(spent, CENT);
});

test("operators are hedged: the next starts only when the one before is slow, and losers stop once one wins", async () => {
  const first = fakeClient([{ block: 100_000n - 10n, from: DESK, value: CENT }]);
  const second = fakeClient([{ block: 100_000n - 10n, from: DESK, value: CENT }]);
  // A fast first operator: the second is never asked.
  assert.equal(await readChainSpend([DESK, RECEIVER], { clients: [first, second], nowS: NOW, chunk: 1000, hedgeMs: 200 }), CENT);
  assert.ok(first.ranges.length > 0);
  assert.equal(second.ranges.length, 0, "a healthy first operator must not cost the others any requests");
  // A slow first operator: the second starts after the hedge delay and wins; the first stops reading.
  let slowCalls = 0;
  const slow: SpendClient = {
    getBlockNumber: async () => 100_000n,
    getBlock: async ({ blockNumber }) => { slowCalls++; await new Promise((r) => setTimeout(r, 40)); return { number: blockNumber, timestamp: BigInt(NOW - Number(100_000n - blockNumber)) }; },
    getLogs: async () => { slowCalls++; await new Promise((r) => setTimeout(r, 40)); return []; },
  };
  const fast = fakeClient([{ block: 100_000n - 10n, from: DESK, value: 2n * CENT }]);
  assert.equal(await readChainSpend([DESK, RECEIVER], { clients: [slow, fast], nowS: NOW, chunk: 1000, hedgeMs: 20 }), 2n * CENT);
  const atWin = slowCalls;
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(slowCalls <= atWin + 1, `the losing operator kept reading (${atWin} → ${slowCalls})`);
});

test("racing operators still never returns a partial hour: a failing one is skipped, not summed", async () => {
  const partial = fakeClient([{ block: 100_000n - 10n, from: DESK, value: CENT }], { failRange: (a) => a < 99_000n });
  const full = fakeClient([
    { block: 100_000n - 10n, from: DESK, value: CENT },
    { block: 100_000n - 3000n, from: RECEIVER, value: 2n * CENT },
  ]);
  assert.equal(await readChainSpend([DESK, RECEIVER], { clients: [partial, full], nowS: NOW, chunk: 1000 }), 3n * CENT);
  await assert.rejects(readChainSpend([DESK, RECEIVER], { clients: [partial], nowS: NOW, chunk: 1000 }));
});

/* ── the engine: the cap now sees the chain ──────────────────── */

const engine = new URL("./treasury.server.ts", import.meta.url).href;
const capReader = new URL("./chaincap.server.ts", import.meta.url).href;

/** In a fresh process with an empty journal, set what the chain says, then try to send 0.01. */
function sendWithChain(reader: string) {
  const dir = mkdtempSync(join(tmpdir(), "arc-chaincap-"));
  const data = join(dir, ".data");
  const script = `
    const cap = await import(${JSON.stringify(capReader)});
    cap.setChainSpendReader(${reader});
    const eng = await import(${JSON.stringify(engine)});
    const r = await eng.sendTestnet({ requestId: "cap-1", amount: "0.01", ack: true });
    const fail = r.trace.find((s) => s.level === "fail");
    console.log(JSON.stringify({ ok: r.ok, code: r.code ?? null, stage: fail?.stage ?? null, detail: fail?.detail ?? null }));
    process.exit(0);`;
  const clean = Object.fromEntries(
    Object.entries(process.env).filter(
      ([k]) => !k.startsWith("ARC_") && !k.startsWith("CIRCLE_") && k !== "NETLIFY",
    ),
  );
  try {
    const raw = execFileSync(process.execPath, ["--input-type=module", "-e", script], {
      cwd: dir,
      env: { ...clean, ARC_DATA_DIR: data },
      encoding: "utf8",
    });
    return {
      out: JSON.parse(raw.trim().split("\n").at(-1)!) as Record<string, unknown>,
      journal: existsSync(join(data, "journal.jsonl")),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a transfer made outside the journal counts against the cap (the chain says 4.995 spent: 0.01 more is refused)", () => {
  const r = sendWithChain(`async () => 4_995_000_000_000_000_000n`);
  assert.equal(r.out.ok, false);
  assert.equal(r.out.code, "HOUR_CAP");
  assert.equal(r.out.stage, "policy");
  assert.equal(r.journal, false, "nothing was written, so nothing was signed");
});

test("if the chain cannot be read, the send is refused in plain words and never falls back to the journal", () => {
  const r = sendWithChain(`async () => { throw new Error("operator down") }`);
  assert.equal(r.out.ok, false);
  assert.equal(r.out.code, "CHAIN_CAP_UNREAD");
  assert.equal(r.out.detail, "Couldn't confirm this hour's spending on chain. Nothing was sent.");
  assert.equal(r.journal, false);
});

test("an operator that refuses wide ranges is read in smaller chunks, still covering the whole hour", async () => {
  const c = fakeClient(
    [
      { block: 100_000n - 10n, from: DESK, value: CENT },
      { block: 100_000n - 3000n, from: RECEIVER, value: 2n * CENT },
    ],
    { failRange: (a, b) => b - a + 1n > 100n }, // like dRPC on Arc: at most 100 blocks
  );
  assert.equal(await readChainSpend([DESK, RECEIVER], { client: c, nowS: NOW, chunk: 2000 }), 3n * CENT);
  const ok = c.ranges.filter(([a, b]) => b - a + 1n <= 100n);
  for (let i = 1; i < ok.length; i++) assert.equal(ok[i]![0], ok[i - 1]![1] + 1n);
});

test("when one operator cannot read the hour, the next one is tried", async () => {
  const broken = fakeClient([], { failRange: () => true });
  const good = fakeClient([{ block: 100_000n - 10n, from: DESK, value: CENT }]);
  assert.equal(
    await readChainSpend([DESK, RECEIVER], { clients: [broken, good], nowS: NOW, chunk: 1000 }),
    CENT,
  );
  await assert.rejects(readChainSpend([DESK, RECEIVER], { clients: [broken, broken], nowS: NOW, chunk: 1000 }));
});
