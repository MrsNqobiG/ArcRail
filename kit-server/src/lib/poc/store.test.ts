import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const store = new URL("./store.server.ts", import.meta.url).href;

/** Runs the books store in a fresh process, in an empty folder, with only the given settings. */
function run(env: Record<string, string>, script: string) {
  const dir = mkdtempSync(join(tmpdir(), "poc-store-"));
  const clean = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("ARC_") && k !== "NETLIFY"),
  );
  try {
    const raw = execFileSync(
      process.execPath,
      ["--input-type=module", "-e", `const s = await import(${JSON.stringify(store)});\n${script}`],
      { cwd: dir, env: { ...clean, ARC_DATA_DIR: join(dir, ".data"), ...env }, encoding: "utf8" },
    );
    return {
      out: JSON.parse(raw.trim().split("\n").at(-1)!) as Record<string, unknown>,
      files: readdirSync(dir),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const VIEW_ONLY = {
  ARC_VIEW_ONLY: "1",
  ARC_DESK_ADDRESS: "0x" + "1".repeat(40),
  ARC_RECEIVER_ADDRESS: "0x" + "2".repeat(40),
};

test("a view-only copy serves the demo books from memory and writes nothing", () => {
  const { out, files } = run(
    VIEW_ONLY,
    `const b = s.load();
     const before = b.sales.length;
     await s.mutate((x) => { x.contacts.push({ id: "c_tmp", name: "t", kind: "customer" }); });
     const again = s.load();
     console.log(JSON.stringify({ sales: before, wallet: b.org.collectionWallet, contacts: again.contacts.length, same: again === b }));`,
  );
  assert.ok(Number(out.sales) > 0, "seeded demo invoices");
  assert.equal(out.wallet, VIEW_ONLY.ARC_RECEIVER_ADDRESS);
  assert.equal(out.same, true);
  assert.deepEqual(files, [], "no .data folder and no books file");
});

test("a view-only copy can reset its in-memory books without touching disk", () => {
  const { out, files } = run(
    VIEW_ONLY,
    `const b = await s.resetBooks(); console.log(JSON.stringify({ sales: b.sales.length }));`,
  );
  assert.ok(Number(out.sales) > 0);
  assert.deepEqual(files, []);
});

test("a reset waits for a change in flight, so disk and memory end on the same books", () => {
  const { out } = run(
    {},
    `import("node:fs").then(async (fs) => {
  const slow = s.mutate(async (b) => { await new Promise((r) => setTimeout(r, 50)); b.contacts.push({ id: "c_late", name: "Late", kind: "customer" }); });
  const reset = s.resetBooks();
  await Promise.all([slow, reset]);
  const disk = JSON.parse(fs.readFileSync(process.env.ARC_DATA_DIR + "/poc-books.json", "utf8"));
  console.log(JSON.stringify({ same: JSON.stringify(disk.contacts.map((c) => c.id)) === JSON.stringify(s.load().contacts.map((c) => c.id)), late: s.load().contacts.some((c) => c.id === "c_late") }));
});`,
  );
  assert.equal(out.same, true, "disk matches memory");
  assert.equal(out.late, false, "the reset is the last word");
});
