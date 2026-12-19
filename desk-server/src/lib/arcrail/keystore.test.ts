import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const vault = new URL("./keystore.server.ts", import.meta.url).href;

/** Runs the key vault in a fresh process, in an empty folder, with only the given settings. */
function inViewOnly(env: Record<string, string>): { out: Record<string, unknown>; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), "arc-view-only-"));
  const script = `
    const k = await import(${JSON.stringify(vault)});
    const out = { viewOnly: k.VIEW_ONLY, store: k.keyStore() };
    try { out.addresses = k.addresses(); } catch (e) { out.addressError = String(e.message); }
    try { await k.signTransfer({ from: "desk", valueWei: 1n, gas: 21000n, maxFeePerGas: 1n, nonce: 0 }); out.signed = true; }
    catch (e) { out.signError = String(e.message); }
    console.log(JSON.stringify(out));`;
  const clean = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("ARC_") && k !== "NETLIFY"),
  );
  const raw = execFileSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: dir,
    env: { ...clean, ARC_DATA_DIR: join(dir, ".data"), ...env },
    encoding: "utf8",
  });
  return { out: JSON.parse(raw.trim().split("\n").at(-1)!) as Record<string, unknown>, dir };
}

const DESK = "0x" + "1".repeat(40);
const RECEIVER = "0x" + "2".repeat(40);

test("a view-only copy shows the wallets, holds no key and refuses to sign", () => {
  const { out, dir } = inViewOnly({
    ARC_VIEW_ONLY: "1",
    ARC_DESK_ADDRESS: DESK,
    ARC_RECEIVER_ADDRESS: RECEIVER,
  });
  try {
    assert.equal(out.viewOnly, true);
    assert.equal(out.store, "none");
    assert.deepEqual(out.addresses, { desk: DESK, receiver: RECEIVER });
    assert.equal(out.signed, undefined);
    assert.match(String(out.signError), /view-only/);
    // Nothing was generated or written.
    assert.equal(existsSync(join(dir, ".data")), false);
    assert.deepEqual(readdirSync(dir), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a serverless host is view-only even if nobody said so", () => {
  const { out, dir } = inViewOnly({
    NETLIFY: "true",
    ARC_DESK_ADDRESS: DESK,
    ARC_RECEIVER_ADDRESS: RECEIVER,
  });
  rmSync(dir, { recursive: true, force: true });
  assert.equal(out.viewOnly, true);
  assert.equal(out.store, "none");
});

test("a view-only copy without addresses says so instead of inventing wallets", () => {
  const { out, dir } = inViewOnly({ ARC_VIEW_ONLY: "1" });
  rmSync(dir, { recursive: true, force: true });
  assert.match(String(out.addressError), /no wallet addresses/);
  assert.equal(out.addresses, undefined);
});

const CIRCLE = {
  CIRCLE_API_KEY: "TEST_API_KEY:abc:def",
  CIRCLE_ENTITY_SECRET: "ab".repeat(32),
  CIRCLE_DESK_WALLET_ID: "11111111-1111-4111-8111-111111111111",
  CIRCLE_DESK_ADDRESS: DESK,
  CIRCLE_RECEIVER_WALLET_ID: "22222222-2222-4222-8222-222222222222",
  CIRCLE_RECEIVER_ADDRESS: RECEIVER,
};

test("with Circle wallets set, the desk uses their addresses and never makes or uses a local key", () => {
  const { out, dir } = inViewOnly({ ...CIRCLE });
  try {
    assert.equal(out.viewOnly, false);
    assert.equal(out.store, "circle");
    assert.deepEqual(out.addresses, { desk: DESK, receiver: RECEIVER });
    assert.match(String(out.signError), /Circle/);
    assert.deepEqual(readdirSync(dir), [], "no key file was generated");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("half-set Circle settings refuse instead of quietly using local keys", () => {
  const { CIRCLE_RECEIVER_WALLET_ID: _gone, ...partial } = CIRCLE;
  const { out, dir } = inViewOnly(partial);
  try {
    assert.match(String(out.addressError), /CIRCLE_RECEIVER_WALLET_ID/);
    assert.equal(out.addresses, undefined);
    assert.match(String(out.signError), /Circle/);
    assert.deepEqual(readdirSync(dir), [], "no key file was generated");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("view-only wins over Circle settings", () => {
  const { out, dir } = inViewOnly({
    ...CIRCLE,
    ARC_VIEW_ONLY: "1",
    ARC_DESK_ADDRESS: DESK,
    ARC_RECEIVER_ADDRESS: RECEIVER,
  });
  rmSync(dir, { recursive: true, force: true });
  assert.equal(out.store, "none");
  assert.match(String(out.signError), /view-only/);
});

test("the local signer signs only the exact approved Memo call, value 0, paying our other wallet", () => {
  const dir = mkdtempSync(join(tmpdir(), "arc-memo-sign-"));
  const memo = new URL("./memo.ts", import.meta.url).href;
  const script = `
    const k = await import(${JSON.stringify(vault)});
    const m = await import(${JSON.stringify(memo)});
    const { parseTransaction, recoverTransactionAddress } = await import(${JSON.stringify(import.meta.resolve("viem"))});
    const own = k.addresses();
    const id = m.memoIdFrom("inv_1");
    const r = await k.signMemoPayment({ from: "desk", valueWei: 10n ** 16n, gas: 90000n, maxFeePerGas: 40n * 10n ** 9n, nonce: 0, memoId: id, memoText: "INV-1" });
    const tx = parseTransaction(r.raw);
    const signer = await recoverTransactionAddress({ serializedTransaction: r.raw });
    const review = m.reviewMemoCall({ to: tx.to, value: tx.value ?? 0n, data: tx.data }, [own.receiver]);
    const out = {
      to: tx.to, value: String(tx.value ?? 0n), chainId: tx.chainId,
      signerIsDesk: signer.toLowerCase() === own.desk.toLowerCase(),
      ok: review.ok, paysReceiver: review.ok && review.recipient.toLowerCase() === own.receiver.toLowerCase(),
      amount: review.ok ? String(review.valueWei) : null,
    };
    for (const bad of [{ valueWei: 2n * 10n ** 18n }, { gas: 500000n }]) {
      try { await k.signMemoPayment({ from: "desk", valueWei: 10n ** 16n, gas: 90000n, maxFeePerGas: 1n, nonce: 0, memoId: id, ...bad }); out.refusedBad = false; }
      catch { out.refusedBad = out.refusedBad ?? true; }
    }
    console.log(JSON.stringify(out));`;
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
    const out = JSON.parse(raw.trim().split("\n").at(-1)!);
    assert.equal(out.to.toLowerCase(), "0x5294e9927c3306dcbadb03fe70b92e01ccede505");
    assert.equal(out.value, "0");
    assert.equal(out.chainId, 5042002);
    assert.equal(out.signerIsDesk, true);
    assert.equal(out.ok, true);
    assert.equal(out.paysReceiver, true);
    assert.equal(out.amount, "10000000000000000");
    assert.equal(out.refusedBad, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the same pinned nonce, gas and fee re-derive byte-identical signed bytes (what a resume relies on)", () => {
  const dir = mkdtempSync(join(tmpdir(), "arc-determinism-"));
  const script = `
    const k = await import(${JSON.stringify(vault)});
    const t = { from: "receiver", valueWei: 93147000000000000n, gas: 21000n, maxFeePerGas: 40n * 10n ** 9n, nonce: 12 };
    const a = await k.signTransfer(t);
    const b = await k.signTransfer({ ...t });
    const c = await k.signTransfer({ ...t, nonce: 13 });
    console.log(JSON.stringify({ same: a.raw === b.raw && a.hash === b.hash, differs: a.hash !== c.hash }));`;
  const clean = Object.fromEntries(
    Object.entries(process.env).filter(
      ([n]) => !n.startsWith("ARC_") && !n.startsWith("CIRCLE_") && n !== "NETLIFY",
    ),
  );
  try {
    const raw = execFileSync(process.execPath, ["--input-type=module", "-e", script], {
      cwd: dir,
      env: { ...clean, ARC_DATA_DIR: join(dir, ".data") },
      encoding: "utf8",
    });
    assert.deepEqual(JSON.parse(raw.trim().split("\n").at(-1)!), { same: true, differs: true });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
