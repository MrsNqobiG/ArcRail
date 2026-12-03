import assert from "node:assert/strict";
import { test } from "node:test";
import { PARTS, fileOf } from "../../desk/parts.ts";
import { indexSource, maskEnv, quoteSource } from "./source.server.ts";

test("every function's quote starts on the line that defines it", () => {
  for (const p of PARTS) {
    for (const fn of p.fns) {
      const r = quoteSource(p.id, fn.name);
      assert.ok(r.ok, `${p.id}: ${fn.name}`);
      const q = r.quote;
      assert.equal(q.file, fileOf(p, fn));
      assert.equal(q.lines[0]!.n, q.start);
      assert.match(q.lines[0]!.text, new RegExp(`\\b${fn.name.replace("$", "\\$")}\\b`));
      assert.ok(q.url.endsWith(`#L${q.start}${q.end > q.start ? `-L${q.end}` : ""}`));
    }
  }
});

test("the index gives every function a line", () => {
  for (const p of PARTS) {
    const r = indexSource(p.id);
    assert.ok(r.ok);
    assert.deepEqual(
      r.index.fns.map((x) => x.name),
      p.fns.map((x) => x.name),
    );
  }
});

test("nothing off the map can be read", () => {
  const refused = [
    quoteSource("keystore", null, ".env"),
    quoteSource("keystore", null, "../.env"),
    quoteSource("keystore", null, ".data/arc-keys.json"),
    quoteSource("api", null, "src/lib/arcrail/keystore.server.ts"),
    quoteSource("nope", "run"),
    quoteSource("engine", "notAFunction"),
    quoteSource("engine", null, null),
  ];
  for (const r of refused) assert.equal(r.ok, false);
  assert.equal(indexSource("../.env").ok, false);
});

test("a .env shown on the map never carries a value", () => {
  const key = "0x" + "ab12".repeat(16);
  const text = [
    "# keys",
    `ARC_DESK_KEY=${key}`,
    "ARC_RECEIVER_KEY=",
    `export ARC_KEY_PASSPHRASE = "hunter2 with spaces"`,
    `# pasted by mistake: ${key}`,
    "ARC_DATA_DIR=./.data",
  ].join("\r\n");
  const masked = maskEnv(text);
  const out = JSON.stringify(masked);
  for (const leak of ["ab12ab12ab12ab12", "hunter2", "./.data"])
    assert.ok(!out.includes(leak), leak);
  assert.deepEqual(masked.keys, [
    { name: "ARC_DESK_KEY", line: 2, set: true },
    { name: "ARC_RECEIVER_KEY", line: 3, set: false },
    { name: "ARC_KEY_PASSPHRASE", line: 4, set: true },
    { name: "ARC_DATA_DIR", line: 6, set: true },
  ]);
  assert.equal(masked.lines.length, 6);
});

test("secret files are shown only masked, and only for the key vault", () => {
  assert.deepEqual(
    PARTS.filter((p) => p.secrets?.length).map((p) => p.id),
    ["keystore"],
  );
  for (const p of PARTS) for (const s of p.secrets ?? []) assert.ok(!p.files.includes(s), s);
  assert.equal(quoteSource("keystore", null, ".env").ok, false);
  const ix = indexSource("keystore");
  assert.ok(ix.ok);
  assert.equal(ix.index.secrets[0]!.file, ".env");
  const engine = indexSource("engine");
  assert.ok(engine.ok);
  assert.equal(engine.index.secrets.length, 0);
});
