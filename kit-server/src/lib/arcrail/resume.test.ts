import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { resumePlan } from "./resume.ts";
import { acquireSendLock } from "./sendlock.ts";

/* ── what a retry does with each kind of record ───────────────── */

const base = { status: "pending", txHash: null, signer: "local" } as const;

test("a request already proven comes back as it was; one that ended stays ended", () => {
  assert.equal(
    resumePlan({ ...base, status: "success", txHash: "0xaa", proven: true }).kind,
    "replay",
  );
  assert.equal(resumePlan({ ...base, status: "reverted", txHash: "0xaa" }).kind, "ended");
  assert.equal(resumePlan({ ...base, status: "dropped", txHash: null }).kind, "ended");
});

test("a request with a hash is only ever followed on chain", () => {
  assert.equal(resumePlan({ ...base, status: "signed", txHash: "0xaa" }).kind, "settle");
  assert.equal(
    resumePlan({ ...base, status: "success", txHash: "0xaa", proven: false }).kind,
    "settle",
  );
});

test("a request written before signing re-derives the same bytes with its pinned nonce", () => {
  const p = resumePlan({
    ...base,
    status: "signing",
    nonce: 7,
    gas: "21000",
    maxFeeWei: "40000000000",
  });
  assert.deepEqual(p, { kind: "rederive", nonce: 7, gas: 21_000n, maxFeePerGas: 40_000_000_000n });
});

test("a request written before signing without a pinned nonce is never signed again", () => {
  assert.equal(resumePlan({ ...base, status: "signing" }).kind, "unsafe");
  assert.equal(resumePlan({ ...base, status: "signing", nonce: 7 }).kind, "unsafe");
});

test("a Circle request without a hash goes back to Circle with the same idempotency key", () => {
  assert.equal(resumePlan({ ...base, status: "submitted", signer: "circle" }).kind, "circle");
});

/* ── one send at a time, across module copies and processes ───── */

test("a second sender waits for the first, then gets the lock", async () => {
  const dir = mkdtempSync(join(tmpdir(), "arc-lock-"));
  try {
    const order: string[] = [];
    const release = await acquireSendLock(dir);
    const second = acquireSendLock(dir, { pollMs: 10 }).then((r) => {
      order.push("second");
      return r;
    });
    await new Promise((r) => setTimeout(r, 50));
    order.push("first done");
    release();
    (await second)();
    assert.deepEqual(order, ["first done", "second"]);
    assert.deepEqual(readdirSync(dir), [], "the lock file is gone after release");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a sender gives up after its timeout rather than signing alongside another", async () => {
  const dir = mkdtempSync(join(tmpdir(), "arc-lock-"));
  try {
    const release = await acquireSendLock(dir);
    await assert.rejects(acquireSendLock(dir, { pollMs: 10, timeoutMs: 60 }), /Another send/);
    release();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a lock left by a crashed process is taken over once it is stale", async () => {
  const dir = mkdtempSync(join(tmpdir(), "arc-lock-"));
  try {
    writeFileSync(join(dir, "send.lock"), JSON.stringify({ pid: 1, at: Date.now() - 10 * 60_000 }));
    const release = await acquireSendLock(dir, { pollMs: 10, timeoutMs: 200 });
    release();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/* ── the bug itself: a reload must not forget what is on disk ──── */

const engine = new URL("./treasury.server.ts", import.meta.url).href;
const journalModule = new URL("./journal.ts", import.meta.url).href;
const HASH = "0x" + "0115fbf5".repeat(8);

/**
 * In a fresh process: load the engine (it reads an empty journal), then write the request to the
 * journal behind its back, as another copy of the module would, then send the same request id.
 */
function sendAfterHiddenWrite(env: Record<string, string>, send: string) {
  const dir = mkdtempSync(join(tmpdir(), "arc-reload-"));
  const data = join(dir, ".data");
  mkdirSync(data);
  const script = `
    const eng = await import(${JSON.stringify(engine)});
    const { GENESIS, sealLine } = await import(${JSON.stringify(journalModule)});
    const { appendFileSync, readFileSync } = await import("node:fs");
    const first = {
      id: "settle-0xbd06", at: new Date().toISOString(), wallet: "receiver",
      from: "0x4d222AFef3d3D82C11B1c4e3A1ee0E8E77B7FcD4", to: "0x5c75FCBa47664aAc738eceCc113bCBfC10032fd8",
      amount: "0.093147", amountWei: "93147000000000000", txHash: ${JSON.stringify(HASH)},
      status: "success", blockNumber: "1", blockHash: null, gasUsed: null, gasUsdc: null,
      explorerUrl: "", proven: true, final: true, operators: ["circle", "drpc"], checks: [],
    };
    appendFileSync(${JSON.stringify(join(data, "journal.jsonl"))}, sealLine(GENESIS, first) + "\\n");
    const before = readFileSync(${JSON.stringify(join(data, "journal.jsonl"))}, "utf8");
    const r = await ${send};
    const after = readFileSync(${JSON.stringify(join(data, "journal.jsonl"))}, "utf8");
    console.log(JSON.stringify({ ok: r.ok, replay: r.replay ?? false, code: r.code ?? null,
      hash: r.settlement?.txHash ?? null, journalUnchanged: before === after }));
    process.exit(0);`;
  const clean = Object.fromEntries(
    Object.entries(process.env).filter(
      ([k]) => !k.startsWith("ARC_") && !k.startsWith("CIRCLE_") && k !== "NETLIFY",
    ),
  );
  try {
    const raw = execFileSync(process.execPath, ["--input-type=module", "-e", script], {
      cwd: dir,
      env: { ...clean, ARC_DATA_DIR: data, ...env },
      encoding: "utf8",
    });
    return {
      out: JSON.parse(raw.trim().split("\n").at(-1)!) as Record<string, unknown>,
      keyFile: existsSync(join(data, "arc-keys.json")),
      files: readdirSync(data),
      journal: readFileSync(join(data, "journal.jsonl"), "utf8"),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const SEND = `eng.sendTestnet({ requestId: "settle-0xbd06", amount: "0.093147", from: "receiver", ack: true })`;
const MEMO = `eng.sendTestnetMemo({ requestId: "settle-0xbd06", amount: "0.093147", from: "receiver", memoId: "inv_1", ack: true })`;
const CIRCLE = {
  CIRCLE_API_KEY: "TEST_API_KEY:abc:def",
  CIRCLE_ENTITY_SECRET: "ab".repeat(32),
  CIRCLE_DESK_WALLET_ID: "11111111-1111-4111-8111-111111111111",
  CIRCLE_DESK_ADDRESS: "0x5c75FCBa47664aAc738eceCc113bCBfC10032fd8",
  CIRCLE_RECEIVER_WALLET_ID: "22222222-2222-4222-8222-222222222222",
  CIRCLE_RECEIVER_ADDRESS: "0x4d222AFef3d3D82C11B1c4e3A1ee0E8E77B7FcD4",
};

for (const [name, env, send] of [
  ["local keys, sendTestnet", {}, SEND],
  ["local keys, sendTestnetMemo", {}, MEMO],
  ["Circle wallets, sendTestnet", CIRCLE, SEND],
  ["Circle wallets, sendTestnetMemo", CIRCLE, MEMO],
] as const) {
  test(`after a reload, the same request id replays the first result and signs nothing (${name})`, () => {
    const r = sendAfterHiddenWrite(env, send);
    assert.equal(r.out.ok, true);
    assert.equal(r.out.replay, true);
    assert.equal(r.out.hash, HASH, "the first transaction comes back");
    assert.equal(r.out.journalUnchanged, true, "nothing new was written");
    assert.equal(r.keyFile, false, "no key was even loaded");
  });
}
