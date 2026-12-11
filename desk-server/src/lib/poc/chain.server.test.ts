import assert from "node:assert/strict";
import { test } from "node:test";
import { emptyBooks, observe, type Books } from "./books.ts";
import {
  MEMO_CONTRACT, NATIVE_USDC_EMITTER, OPENING_REF, explorerTransfers, syncWallet, toTransfer, type ChainClient, type ExplorerTx, type SyncDeps,
} from "./chain.server.ts";

// Live addresses come back checksummed; the books store them lowercase.
const WALLET_CS = "0x0E9F6855d543fBfE90B03C5599aa8FD47cf6dbd6";
const WALLET = WALLET_CS.toLowerCase();
const PAYER = "0x363cC75a89aE5673b427a1Fa98AFc48FfDE7Ba43";
const OTHER = "0x2222222222222222222222222222222222222222";
const E18 = 10n ** 18n;
const h = (n: number) => `0x${n.toString(16).padStart(64, "0")}`;

/* ---------- stubs ---------- */
/** An explorer item as /api/v2/addresses/:a/transactions returns it (fields trimmed to the ones we read). */
const item = (n: number, block: number | null, o: Partial<ExplorerTx> = {}): ExplorerTx => ({
  hash: h(n), block_number: block, timestamp: "2026-11-27T13:38:49.000000Z", status: "ok", result: "success",
  value: (E18 / 2n).toString(), from: { hash: PAYER }, to: { hash: WALLET_CS }, fee: { type: "actual", value: "21000" }, ...o,
});

type Page = { items: ExplorerTx[]; next_page_params: Record<string, unknown> | null };
function explorer(pages: Page[] | Error) {
  const urls: string[] = [];
  const fetch = (async (url: string | URL, init?: RequestInit) => {
    urls.push(String(url));
    assert.ok(init?.signal, "every explorer call carries a timeout signal");
    if (pages instanceof Error) throw pages;
    const p = pages[urls.length - 1];
    if (!p) throw new Error(`unexpected page ${urls.length}`);
    return new Response(JSON.stringify(p), { status: 200 });
  }) as typeof globalThis.fetch;
  return { fetch, urls };
}
const noExplorer = () => explorer(new Error("explorer must not be called"));

/** A native USDC Transfer log from the system emitter. `from` is the event's from: the original sender, whatever routed it. */
interface Log { hash: string; logIndex: number; block: number; from: string; to: string; value: bigint; ts?: boolean; gas?: bigint }
/** A Memo event from the Memo contract: emitted after the inner call's Transfer, in the same tx. */
interface MemoLog { hash: string; logIndex: number; block: number; memoId: string; sender?: string }
const b32 = (s: string) => `0x${Buffer.from(s, "utf8").toString("hex").padEnd(64, "0")}`;
function chain(o: { head: number; balance?: bigint; logs?: Log[]; memos?: MemoLog[]; failBlock?: number; failStatus?: number; receiptThrows?: string; logsThrow?: boolean; balanceGate?: Promise<void>; balanceThrows?: boolean }) {
  const calls = { balance: [] as (bigint | undefined)[], ranges: [] as [number, number, "from" | "to"][], memoRanges: [] as [number, number][], receipts: [] as string[], blocks: [] as number[], emitter: new Set<string>() };
  const client: ChainClient = {
    getBlockNumber: async () => BigInt(o.head),
    getBalance: async ({ blockNumber }) => {
      calls.balance.push(blockNumber);
      if (o.balanceGate) await o.balanceGate;
      if (o.balanceThrows) throw new Error("rpc down");
      return o.balance ?? 0n;
    },
    getLogs: async ({ address, args = {}, fromBlock, toBlock }) => {
      const lo = Number(fromBlock), hi = Number(toBlock);
      if (address === MEMO_CONTRACT) {
        calls.memoRanges.push([lo, hi]);
        return (o.memos ?? []).filter((m) => m.block >= lo && m.block <= hi).map((m) => ({
          args: { sender: m.sender ?? PAYER, target: "0x3600000000000000000000000000000000000000", memoId: m.memoId.startsWith("0x") ? m.memoId : b32(m.memoId), memo: "0x", memoIndex: 1n },
          transactionHash: m.hash, logIndex: m.logIndex, blockNumber: BigInt(m.block), blockTimestamp: 1_800_000_000n + BigInt(m.block),
        }));
      }
      calls.emitter.add(address);
      calls.ranges.push([lo, hi, args.from ? "from" : "to"]);
      if (o.logsThrow || (o.failBlock !== undefined && lo <= o.failBlock && o.failBlock <= hi)) {
        throw Object.assign(new Error(`getLogs ${lo}-${hi} failed`), o.failStatus ? { status: o.failStatus } : {});
      }
      return (o.logs ?? [])
        .filter((l) => l.block >= lo && l.block <= hi)
        .filter((l) => (args.from ? l.from.toLowerCase() === String(args.from).toLowerCase() : l.to.toLowerCase() === String(args.to).toLowerCase()))
        .map((l) => ({ args: { from: l.from, to: l.to, value: l.value }, transactionHash: l.hash, logIndex: l.logIndex, blockNumber: BigInt(l.block), blockTimestamp: l.ts === false ? undefined : 1_800_000_000n + BigInt(l.block) }));
    },
    getBlock: async ({ blockNumber }) => { calls.blocks.push(Number(blockNumber)); return { timestamp: 1_900_000_000n + blockNumber }; },
    getTransactionReceipt: async ({ hash }) => {
      calls.receipts.push(hash);
      if (hash === o.receiptThrows) throw Object.assign(new Error("rate limit exceeded"), { status: 429 });
      const l = (o.logs ?? []).find((x) => x.hash === hash);
      return { status: "success", gasUsed: l?.gas ?? 7n, effectiveGasPrice: 3n };
    },
  };
  return { client: async () => client, calls };
}

const deps = (x: Partial<SyncDeps>): Partial<SyncDeps> => ({ explorerTimeoutMs: 50, maxPages: 5, logChunk: 10, minChunk: 10, maxChunks: 50, tipLag: 0, ...x });
const started = (cursor: number): Books => { const b = emptyBooks(WALLET); b.cursor = cursor; return b; };
const isoOf = (block: number, base = 1_800_000_000) => new Date((base + block) * 1000).toISOString();

/* ---------- system-emitter log scan (primary) ---------- */
test("log scan reads the system emitter in chunks from cursor + 1 to head, both directions", async () => {
  const b = started(100);
  const c = chain({ head: 125 });
  const r = await syncWallet(b, deps({ fetch: noExplorer().fetch, client: c.client }));
  assert.equal(r.path, "logs");
  assert.equal(r.complete, true);
  assert.equal(b.cursor, 125);
  assert.deepEqual([...c.calls.emitter], [NATIVE_USDC_EMITTER]);
  assert.deepEqual(c.calls.ranges, [[101, 110, "from"], [101, 110, "to"], [111, 120, "from"], [111, 120, "to"], [121, 125, "from"], [121, 125, "to"]]);
});

test("log scan records event sender, amount, block time; gas from the receipt only for outbound", async () => {
  const b = started(100);
  const c = chain({
    head: 130,
    logs: [
      // Routed payment (ERC-20 interface, Memo or Multicall3From): the tx went to a contract, the event names the payer.
      { hash: h(1), logIndex: 0, block: 103, from: PAYER, to: WALLET_CS, value: 3n },
      { hash: h(2), logIndex: 0, block: 107, from: WALLET_CS, to: OTHER, value: E18, gas: 10n },
    ],
  });
  const r = await syncWallet(b, deps({ fetch: noExplorer().fetch, client: c.client }));
  assert.equal(r.added, 2);
  assert.deepEqual(b.observed.map((o) => [o.txHash, o.direction, o.from, o.to, o.amount, o.block, o.at, o.gas]), [
    [h(1), "in", PAYER.toLowerCase(), WALLET, "3", 103, isoOf(103), undefined],
    [h(2), "out", WALLET, OTHER, E18.toString(), 107, isoOf(107), "30"],
  ]);
  assert.deepEqual(c.calls.receipts, [h(2)], "no receipt for inbound: a log means the tx succeeded, and Arc is final at inclusion");
});

test("several transfers in one tx: first keeps the bare hash, the rest are hash#logIndex; re-runs add nothing", async () => {
  const logs: Log[] = [
    { hash: h(5), logIndex: 0, block: 104, from: PAYER, to: WALLET_CS, value: 1n },
    { hash: h(5), logIndex: 3, block: 104, from: OTHER, to: WALLET_CS, value: 2n },
  ];
  const b = started(100);
  const c = chain({ head: 110, logs });
  await syncWallet(b, deps({ fetch: noExplorer().fetch, client: c.client }));
  assert.deepEqual(b.observed.map((o) => [o.txHash, o.amount]), [[h(5), "1"], [`${h(5)}#3`, "2"]]);
  b.cursor = 100;
  const again = await syncWallet(b, deps({ fetch: noExplorer().fetch, client: c.client }));
  assert.equal(again.added, 0);
});

test("a transfer already recorded by the app (bare tx hash) is not observed twice", async () => {
  const b = started(100);
  observe(b, { txHash: h(9), block: 102, from: PAYER, to: WALLET, amount: "5", at: isoOf(102), direction: "in" });
  const c = chain({ head: 110, logs: [{ hash: h(9), logIndex: 0, block: 102, from: PAYER, to: WALLET_CS, value: 5n }] });
  const r = await syncWallet(b, deps({ fetch: noExplorer().fetch, client: c.client }));
  assert.equal(r.added, 0);
  assert.equal(b.observed.length, 1);
});

/* ---------- Memo references ---------- */
test("an inbound transfer sent through Memo carries the memoId, and the payer as from", async () => {
  const b = started(100);
  const c = chain({
    head: 130,
    // Memo.memo(...): BeforeMemo (idx 0), the USDC Transfer (idx 1), then Memo (idx 3).
    logs: [{ hash: h(1), logIndex: 1, block: 104, from: PAYER, to: WALLET_CS, value: 7n }],
    memos: [{ hash: h(1), logIndex: 3, block: 104, memoId: "pi_00007" }],
  });
  await syncWallet(b, deps({ fetch: noExplorer().fetch, client: c.client }));
  assert.equal(b.observed[0].memoId, "pi_00007");
  assert.equal(b.observed[0].from, PAYER.toLowerCase());
  assert.deepEqual(c.calls.memoRanges, [[104, 104]], "Memo events read only for blocks with inbound transfers");
});

test("Memo events are paired by tx and order: other txs, earlier frames and outbound transfers get none", async () => {
  const b = started(100);
  const c = chain({
    head: 130,
    logs: [
      { hash: h(1), logIndex: 4, block: 104, from: PAYER, to: WALLET_CS, value: 1n }, // memo for this tx came before it
      { hash: h(2), logIndex: 0, block: 104, from: PAYER, to: WALLET_CS, value: 2n }, // plain send, no memo in its tx
      { hash: h(3), logIndex: 1, block: 105, from: WALLET_CS, to: OTHER, value: 3n }, // outbound
    ],
    memos: [
      { hash: h(1), logIndex: 2, block: 104, memoId: "pi_00001" },
      { hash: h(9), logIndex: 1, block: 104, memoId: "pi_00009" },
      { hash: h(3), logIndex: 2, block: 105, memoId: "pi_00003" },
    ],
  });
  await syncWallet(b, deps({ fetch: noExplorer().fetch, client: c.client }));
  assert.deepEqual(b.observed.map((o) => [o.txHash, o.memoId]), [[h(2), undefined], [h(1), undefined], [h(3), undefined]]);
});

test("two memo frames in one tx: each transfer takes the nearest Memo after it", async () => {
  const b = started(100);
  const c = chain({
    head: 130,
    logs: [
      { hash: h(1), logIndex: 1, block: 104, from: PAYER, to: WALLET_CS, value: 1n },
      { hash: h(1), logIndex: 4, block: 104, from: OTHER, to: WALLET_CS, value: 2n },
    ],
    memos: [{ hash: h(1), logIndex: 2, block: 104, memoId: "pi_00001" }, { hash: h(1), logIndex: 5, block: 104, memoId: "pi_00002" }],
  });
  await syncWallet(b, deps({ fetch: noExplorer().fetch, client: c.client }));
  assert.deepEqual(b.observed.map((o) => [o.txHash, o.memoId]), [[h(1), "pi_00001"], [`${h(1)}#4`, "pi_00002"]]);
});

test("a memoId that is not UTF-8 text is kept as its bytes32 hex", async () => {
  const raw = `0x${"ab".repeat(32)}`;
  const b = started(100);
  const c = chain({ head: 130, logs: [{ hash: h(1), logIndex: 1, block: 104, from: PAYER, to: WALLET_CS, value: 1n }], memos: [{ hash: h(1), logIndex: 2, block: 104, memoId: raw }] });
  await syncWallet(b, deps({ fetch: noExplorer().fetch, client: c.client }));
  assert.equal(b.observed[0].memoId, raw);
});

test("a log without blockTimestamp takes its time from the block", async () => {
  const b = started(100);
  const c = chain({ head: 110, logs: [{ hash: h(1), logIndex: 0, block: 104, from: PAYER, to: WALLET_CS, value: 1n, ts: false }] });
  await syncWallet(b, deps({ fetch: noExplorer().fetch, client: c.client }));
  assert.equal(b.observed[0].at, isoOf(104, 1_900_000_000));
});

test("log scan is bounded per run and resumes where it stopped", async () => {
  const b = started(0);
  const c = chain({ head: 1000, logs: [{ hash: h(1), logIndex: 0, block: 37, from: PAYER, to: WALLET_CS, value: 1n }] });
  const d = deps({ fetch: noExplorer().fetch, client: c.client, maxChunks: 3 });
  const r = await syncWallet(b, d);
  assert.equal(r.complete, false);
  assert.equal(b.cursor, 30);
  await syncWallet(b, d);
  assert.equal(b.cursor, 60);
  assert.equal(b.observed.length, 1);
});

test("a failing chunk is retried in halves; the cursor stops just before the block that keeps failing", async () => {
  const b = started(100);
  const c = chain({ head: 150, failBlock: 125, logs: [
    { hash: h(1), logIndex: 0, block: 122, from: PAYER, to: WALLET_CS, value: 1n },
    { hash: h(2), logIndex: 0, block: 128, from: PAYER, to: WALLET_CS, value: 1n },
  ] });
  const ex = noExplorer();
  const r = await syncWallet(b, deps({ fetch: ex.fetch, client: c.client, minChunk: 1 }));
  assert.equal(r.path, "logs");
  assert.equal(r.complete, false);
  assert.equal(b.cursor, 124, "121-124 read in smaller pieces; 125 is read again next time");
  assert.deepEqual(b.observed.map((o) => o.txHash), [h(1)], "nothing past the gap");
  assert.equal(ex.urls.length, 0, "progress was made, so no explorer fallback");
});

test("a rate limit (429) stops the run at once, keeping progress: halving would only spend more calls", async () => {
  const b = started(100);
  const c = chain({ head: 150, failBlock: 125, failStatus: 429 });
  const r = await syncWallet(b, deps({ fetch: noExplorer().fetch, client: c.client, minChunk: 1 }));
  assert.equal(r.complete, false);
  assert.equal(b.cursor, 120);
  assert.equal(c.calls.ranges.filter(([lo]) => lo === 121).length, 2, "one attempt (two queries) at 121-130, no retries");
});

test("a failed receipt keeps earlier transfers and stops the cursor before that block", async () => {
  const b = started(100);
  const c = chain({ head: 130, receiptThrows: h(2), logs: [
    { hash: h(1), logIndex: 0, block: 103, from: PAYER, to: WALLET_CS, value: 1n },
    { hash: h(2), logIndex: 0, block: 107, from: WALLET_CS, to: OTHER, value: 1n },
    { hash: h(3), logIndex: 0, block: 109, from: PAYER, to: WALLET_CS, value: 1n },
  ] });
  const r = await syncWallet(b, deps({ fetch: noExplorer().fetch, client: c.client }));
  assert.equal(r.complete, false);
  assert.equal(b.cursor, 106);
  assert.deepEqual(b.observed.map((o) => o.txHash), [h(1)]);
});

test("the scan stays tipLag blocks behind head (operators' heads differ by a few blocks)", async () => {
  const b = started(100);
  const c = chain({ head: 125 });
  const r = await syncWallet(b, deps({ fetch: noExplorer().fetch, client: c.client, tipLag: 5 }));
  assert.equal(b.cursor, 120);
  assert.equal(r.complete, true);
});

/* ---------- explorer (fallback) ---------- */
test("if the log scan cannot start, the explorer is the fallback", async () => {
  const b = started(100);
  const pages: Page[] = [{ items: [item(3, 130, { from: { hash: WALLET_CS }, to: { hash: PAYER }, fee: undefined }), item(2, 120), item(1, 100)], next_page_params: null }];
  const c = chain({ head: 500, logsThrow: true });
  const r = await syncWallet(b, deps({ fetch: explorer(pages).fetch, client: c.client }));
  assert.equal(r.path, "explorer");
  assert.match(r.logsError ?? "", /getLogs/);
  assert.equal(r.added, 2);
  assert.equal(b.cursor, 130, "never past what the explorer has indexed");
  assert.deepEqual(b.observed.map((o) => [o.txHash, o.direction]), [[h(2), "in"], [h(3), "out"]]);
  assert.equal(b.observed[1].gas, "21", "no explorer fee: gas from the receipt (7 x 3)");
});

test("both paths down: the sync fails and the books are untouched", async () => {
  const b = started(100);
  await assert.rejects(syncWallet(b, deps({ fetch: explorer(new Error("ECONNRESET")).fetch, client: chain({ head: 500, logsThrow: true }).client })));
  assert.equal(b.cursor, 100);
  assert.equal(b.observed.length, 0);
});

test("maps an inbound explorer item: block, lowercase addresses, ISO time, wei string", () => {
  const t = toTransfer(item(1, 74384541), WALLET)!;
  assert.deepEqual(t, { txHash: h(1), block: 74384541, from: PAYER.toLowerCase(), to: WALLET, amount: (E18 / 2n).toString(), at: "2026-11-27T13:38:49.000Z", direction: "in", gas: undefined });
});

test("maps an outbound explorer item with its fee as gas", () => {
  const t = toTransfer(item(2, 10, { from: { hash: WALLET_CS }, to: { hash: PAYER }, value: "5" }), WALLET)!;
  assert.equal(t.direction, "out");
  assert.equal(t.gas, "21000");
});

test("explorer mapping skips pending, failed, unrelated and zero-value inbound items", () => {
  assert.equal(toTransfer(item(1, null), WALLET), null, "pending: no block yet");
  assert.equal(toTransfer(item(1, 5, { status: "error", result: "Reverted" }), WALLET), null);
  assert.equal(toTransfer(item(1, 5, { status: null }), WALLET), null, "status unknown is not ok");
  assert.equal(toTransfer(item(1, 5, { to: { hash: PAYER } }), WALLET), null);
  assert.equal(toTransfer(item(1, 5, { value: "0" }), WALLET), null);
  assert.equal(toTransfer(item(1, 5, { to: null }), WALLET), null, "contract creation");
});

test("explorer follows next_page_params and stops at the cursor", async () => {
  const next = { block_number: 72644018, index: 0, inserted_at: "2026-11-17T05:41:46.317488Z", value: "0", hash: h(99), fee: "1" };
  const ex = explorer([
    { items: [item(4, 130), item(3, 120)], next_page_params: next },
    { items: [item(2, 110), item(1, 100), item(0, 90)], next_page_params: { block_number: 1, index: 0 } },
  ]);
  const r = await explorerTransfers(WALLET, 100, deps({ fetch: ex.fetch }));
  assert.deepEqual(r.map((t) => t.block), [110, 120, 130], "oldest first, nothing at or below the cursor");
  assert.equal(ex.urls.length, 2, "no third page once the cursor is reached");
  const q = new URL(ex.urls[1]).searchParams;
  assert.equal(q.get("inserted_at"), next.inserted_at);
  assert.equal(q.get("block_number"), "72644018");
  assert.ok(ex.urls[0].endsWith(`/addresses/${WALLET}/transactions`));
});

test("explorer keeps same-block transfers in chain order", async () => {
  const ex = explorer([{ items: [item(3, 120), item(2, 110), item(1, 110)], next_page_params: null }]);
  const r = await explorerTransfers(WALLET, 100, deps({ fetch: ex.fetch }));
  assert.deepEqual(r.map((t) => t.txHash), [h(1), h(2), h(3)]);
});

test("an explorer history longer than the page cap fails instead of missing transfers", async () => {
  const pages = Array.from({ length: 6 }, (_, i) => ({ items: [item(100 - i, 1000 - i)], next_page_params: { index: i } }));
  await assert.rejects(explorerTransfers(WALLET, 0, deps({ fetch: explorer(pages).fetch, maxPages: 3 })), /page/);
});

test("a bad explorer answer fails", async () => {
  const bad = (async () => new Response("busy", { status: 503 })) as typeof fetch;
  await assert.rejects(explorerTransfers(WALLET, 0, deps({ fetch: bad })), /503/);
  const odd = (async () => new Response(JSON.stringify({ message: "x" }), { status: 200 })) as typeof fetch;
  await assert.rejects(explorerTransfers(WALLET, 0, deps({ fetch: odd })), /shape/);
});

test("a hanging explorer times out", async () => {
  const hang = ((_u: string, init?: RequestInit) => new Promise((_r, rej) => init?.signal?.addEventListener("abort", () => rej(init.signal!.reason)))) as typeof fetch;
  await assert.rejects(explorerTransfers(WALLET, 0, deps({ fetch: hang, explorerTimeoutMs: 20 })));
});

/* ---------- opening balance ---------- */
test("first sync posts the opening balance at a fixed block and sets the cursor to it", async () => {
  const b = emptyBooks(WALLET);
  const c = chain({ head: 5000, balance: 3n * E18 });
  const ex = explorer([]);
  const r = await syncWallet(b, deps({ fetch: ex.fetch, client: c.client }));
  assert.equal(r.path, "opening");
  assert.equal(r.opening, (3n * E18).toString());
  assert.equal(b.cursor, 5000);
  assert.deepEqual(c.calls.balance, [5000n], "balance read at the same block as the cursor");
  assert.equal(ex.urls.length + c.calls.ranges.length, 0, "history before the opening is not fetched");
  const open = b.entries.filter((e) => e.ref === OPENING_REF);
  assert.deepEqual(open.map((e) => [e.account, e.amount]), [["1000", (3n * E18).toString()], ["3000", (-3n * E18).toString()]]);
});

test("two concurrent first syncs post exactly one opening", async () => {
  const b = emptyBooks(WALLET);
  let release!: () => void;
  const c = chain({ head: 5000, balance: E18, balanceGate: new Promise<void>((r) => (release = r)) });
  const d = deps({ fetch: explorer([]).fetch, client: c.client });
  const both = Promise.all([syncWallet(b, d), syncWallet(b, d)]);
  release();
  await both;
  assert.equal(b.entries.filter((e) => e.ref === OPENING_REF).length, 2, "one transaction: two lines");
  assert.equal(new Set(b.entries.filter((e) => e.ref === OPENING_REF).map((e) => e.txn)).size, 1);
});

test("a sync that starts after another's opening landed does not post again", async () => {
  const b = emptyBooks(WALLET);
  const c = chain({ head: 5000, balance: E18 });
  await syncWallet(b, deps({ fetch: explorer([]).fetch, client: c.client }));
  b.cursor = null; // e.g. a stale copy or a manual reset of the cursor only
  await syncWallet(b, deps({ fetch: explorer([]).fetch, client: c.client }));
  assert.equal(new Set(b.entries.filter((e) => e.ref === OPENING_REF).map((e) => e.txn)).size, 1);
  assert.equal(b.cursor, 5000);
});

test("a failed balance read leaves the books untouched and the next sync opens once", async () => {
  const b = emptyBooks(WALLET);
  await assert.rejects(syncWallet(b, deps({ fetch: explorer([]).fetch, client: chain({ head: 5000, balanceThrows: true }).client })));
  assert.equal(b.cursor, null);
  assert.equal(b.entries.length, 0);
  await syncWallet(b, deps({ fetch: explorer([]).fetch, client: chain({ head: 5001, balance: E18 }).client }));
  assert.equal(b.cursor, 5001);
  assert.equal(new Set(b.entries.filter((e) => e.ref === OPENING_REF).map((e) => e.txn)).size, 1);
});
