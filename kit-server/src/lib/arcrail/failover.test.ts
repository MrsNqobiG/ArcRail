import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { HttpRequestError, TimeoutError } from "viem";
import {
  ArcUnavailableError,
  UNREADABLE,
  isRangeLimit,
  plainError,
  sanitize,
  transientFailure,
} from "./plainerror.ts";
import { OperatorHealth, failoverRequest, type Operator } from "./rpc.ts";

/** What viem actually throws for a rate limit, URL and request body included. */
const rateLimited = (url = "https://rpc.quicknode.testnet.arc.io/", retryAfter?: string) =>
  new HttpRequestError({
    url,
    status: 429,
    body: {
      method: "eth_getBalance",
      params: ["0x5c75FCBa47664aAc738eceCc113bCBfC10032fd8", "latest"],
    },
    details: "rate limit exceeded",
    headers: retryAfter ? new Headers({ "retry-after": retryAfter }) : undefined,
  });

/* ── what counts as "this operator is busy" ───────────────────── */

test("429, 5xx, timeouts and rate-limit codes are an operator problem; a revert is a real answer", () => {
  assert.ok(transientFailure(rateLimited()));
  assert.equal(transientFailure(rateLimited(undefined, "7"))?.retryAfterMs, 7_000);
  assert.ok(transientFailure(new HttpRequestError({ url: "https://x", status: 503 })));
  assert.ok(transientFailure(new TimeoutError({ body: {}, url: "https://x" })));
  assert.ok(transientFailure(Object.assign(new Error("rate limit exceeded"), { code: -32005 })));
  assert.ok(transientFailure(new Error("Request exceeds defined limit")));
  assert.ok(transientFailure(new Error("fetch failed")));
  assert.equal(transientFailure(new Error("execution reverted: nope")), null);
  assert.equal(transientFailure(new HttpRequestError({ url: "https://x", status: 400 })), null);
});

test("a log range an operator will not serve is a capability limit, not an outage", () => {
  assert.ok(isRangeLimit(new Error("ranges over 100 blocks are not supported on free plan")));
  assert.equal(isRangeLimit(rateLimited()), false);
});

/* ── cooldowns ───────────────────────────────────────────────── */

test("a failed operator cools down: Retry-After if given, else 30 s doubling to 5 min; success resets it", () => {
  let now = 0;
  const h = new OperatorHealth(() => now);
  h.fail("a", 7_000);
  assert.equal(h.coolingUntil("a"), 7_000);
  h.fail("b");
  assert.equal(h.coolingUntil("b"), 30_000);
  now = 30_000;
  h.fail("b");
  assert.equal(h.coolingUntil("b"), 90_000);
  for (let i = 0; i < 6; i++) h.fail("b");
  assert.equal(h.coolingUntil("b") - now, 300_000);
  h.ok("b");
  assert.equal(h.coolingUntil("b"), 0);
  h.fail("b");
  assert.equal(h.coolingUntil("b") - now, 30_000);
});

/* ── routing ─────────────────────────────────────────────────── */

type Handler = (method: string) => unknown;
function op(provider: string, handle: Handler, calls: string[]): Operator {
  const url = `https://rpc.${provider}.testnet.arc.io/`;
  return {
    provider,
    url,
    request: async ({ method }) => {
      calls.push(`${provider}:${method}`);
      return handle(method);
    },
  };
}
const answers: Handler = (m) =>
  m === "eth_chainId" ? "0x4cef52" : m === "eth_getBalance" ? "0x2386f26fc10000" : "0x1";

test("a 429 on the first operator moves the read to the next, which answers", async () => {
  const calls: string[] = [];
  const now = 0;
  const health = new OperatorHealth(() => now);
  const ops = [
    op(
      "quicknode",
      (m) => {
        if (m === "eth_chainId") return "0x4cef52";
        throw rateLimited();
      },
      calls,
    ),
    op("circle", answers, calls),
  ];
  const got = await failoverRequest(ops, health, { method: "eth_getBalance", params: [] });
  assert.equal(got, "0x2386f26fc10000");
  assert.ok(health.coolingUntil(ops[0]!.url) > now, "the busy operator is cooling down");
  // While it cools, the next read goes straight to the healthy one.
  calls.length = 0;
  await failoverRequest(ops, health, { method: "eth_getBalance", params: [] });
  assert.deepEqual(calls, ["circle:eth_getBalance"]);
});

test("a real answer (a revert) is returned at once, not retried elsewhere", async () => {
  const calls: string[] = [];
  const ops = [
    op(
      "circle",
      (m) => {
        if (m === "eth_chainId") return "0x4cef52";
        throw new Error("execution reverted");
      },
      calls,
    ),
    op("quicknode", answers, calls),
  ];
  await assert.rejects(
    failoverRequest(ops, new OperatorHealth(), { method: "eth_estimateGas", params: [] }),
    /reverted/,
  );
  assert.ok(!calls.includes("quicknode:eth_estimateGas"));
});

test("an operator on another chain is never used", async () => {
  const calls: string[] = [];
  const ops = [
    op("bad", (m) => (m === "eth_chainId" ? "0x13b2" : "0xdead"), calls),
    op("circle", answers, calls),
  ];
  assert.equal(
    await failoverRequest(ops, new OperatorHealth(), { method: "eth_getBalance", params: [] }),
    "0x2386f26fc10000",
  );
  assert.ok(!calls.includes("bad:eth_getBalance"));
});

test("only when every operator fails does the read fail, and then in plain words", async () => {
  const calls: string[] = [];
  const ops = ["circle", "drpc", "blockdaemon", "quicknode"].map((p) =>
    op(
      p,
      (m) => {
        if (m === "eth_chainId") return "0x4cef52";
        throw rateLimited(`https://rpc.${p}.testnet.arc.io/`);
      },
      calls,
    ),
  );
  const err = await failoverRequest(ops, new OperatorHealth(), {
    method: "eth_getBalance",
    params: [],
  }).catch((e) => e);
  assert.ok(err instanceof ArcUnavailableError);
  assert.equal(calls.filter((c) => c.endsWith("eth_getBalance")).length, 4, "all four were tried");
  assert.equal(plainError(err), UNREADABLE);
});

/* ── plain words only ────────────────────────────────────────── */

test("nothing from viem's message reaches people: no URL, no request body, no version", () => {
  const out = plainError(rateLimited());
  assert.doesNotMatch(out, /https?:|Request body|eth_getBalance|Version|viem|\{/);
  assert.match(out, /busy/);
  const generic = plainError(
    new Error(
      'Something odd.\n\nURL: https://rpc.x.io/\nRequest body: {"method":"eth_call"}\nDetails: boom\nVersion: viem@2.57.19',
    ),
  );
  assert.equal(generic, "Something odd.");
  assert.equal(
    sanitize("signer failed for 0x" + "ab".repeat(32) + " today"),
    "signer failed for 0x[redacted] today",
  );
});

/* ── GUARD: the real status read, operator 1 rate-limited ────── */

const rpcModule = new URL("./rpc.ts", import.meta.url).href;
const engine = new URL("./treasury.server.ts", import.meta.url).href;
const viemUrl = import.meta.resolve("viem");

function statusWith(firstOperator: "rate-limited" | "all-rate-limited") {
  const dir = mkdtempSync(join(tmpdir(), "arc-failover-"));
  const script = `
    const { HttpRequestError } = await import(${JSON.stringify(viemUrl)});
    const rpc = await import(${JSON.stringify(rpcModule)});
    const limited = (url) => new HttpRequestError({ url, status: 429,
      body: { method: "eth_getBalance", params: ["0x5c75FCBa47664aAc738eceCc113bCBfC10032fd8", "latest"] },
      details: "rate limit exceeded" });
    const block = { number: "0x10", hash: "0x" + "11".repeat(32), parentHash: "0x" + "00".repeat(32),
      timestamp: "0x" + Math.floor(Date.now() / 1000).toString(16), baseFeePerGas: "0x4a817c800",
      transactions: [], gasLimit: "0x1", gasUsed: "0x0", logsBloom: "0x" + "00".repeat(256),
      miner: "0x" + "00".repeat(20), extraData: "0x", nonce: "0x0000000000000000", size: "0x1",
      stateRoot: "0x" + "00".repeat(32), receiptsRoot: "0x" + "00".repeat(32), transactionsRoot: "0x" + "00".repeat(32),
      sha3Uncles: "0x" + "00".repeat(32), uncles: [], difficulty: "0x0", mixHash: "0x" + "00".repeat(32) };
    const healthy = async ({ method }) => method === "eth_chainId" ? "0x4cef52"
      : method === "eth_getBalance" ? "0x2386f26fc10000"
      : method === "eth_blockNumber" ? "0x10"
      : method === "eth_getBlockByNumber" ? block
      : method === "eth_getLogs" ? [] : null;
    const busy = (url) => async ({ method }) => { if (method === "eth_chainId") return "0x4cef52"; throw limited(url); };
    const names = ["quicknode", "circle", "blockdaemon", "drpc"];
    rpc.setOperatorsForTests(names.map((p, i) => {
      const url = "https://rpc." + p + ".testnet.arc.io/";
      const allBusy = ${JSON.stringify(firstOperator)} === "all-rate-limited";
      return { provider: p, url, request: (i === 0 || allBusy) ? busy(url) : healthy };
    }));
    const { treasuryStatus } = await import(${JSON.stringify(engine)});
    const st = await treasuryStatus(true);
    console.log(JSON.stringify({ error: st.error ?? null, block: st.chain?.blockNumber ?? null, balance: st.desk.balance, json: JSON.stringify(st) }));
    process.exit(0);`;
  const clean = Object.fromEntries(
    Object.entries(process.env).filter(
      ([k]) => !k.startsWith("ARC_") && !k.startsWith("CIRCLE_") && k !== "NETLIFY",
    ),
  );
  try {
    const raw = execFileSync(process.execPath, ["--input-type=module", "-e", script], {
      cwd: dir,
      env: { ...clean, ARC_DATA_DIR: join(dir, ".data") },
      encoding: "utf8",
    });
    return JSON.parse(raw.trim().split("\n").at(-1)!) as {
      error: string | null;
      block: string | null;
      balance: string;
      json: string;
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("GUARD: a 429 on the first operator: the status reads on the second, and no URL or body reaches the response", () => {
  const r = statusWith("rate-limited");
  assert.equal(r.error, null, "no 'could not be read' while another operator answers");
  assert.equal(r.block, "16");
  assert.equal(r.balance, "0.010000");
  assert.doesNotMatch(r.json, /Request body|eth_getBalance|Version: viem|rate limit exceeded/);
});

test("GUARD: every operator rate-limited: the status says so in plain words only", () => {
  const r = statusWith("all-rate-limited");
  assert.equal(r.error, UNREADABLE);
  assert.doesNotMatch(r.json, /https?:\/\/rpc\.|Request body|eth_getBalance|Version: viem/);
});
