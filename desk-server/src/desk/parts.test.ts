import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { test } from "node:test";
import { LAYERS, PARTS, fileOf, locate, partsFor } from "./parts.ts";
import { STAGE_META } from "./stages.ts";

const root = join(import.meta.dirname, "..", "..");

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : [relative(root, full).split(sep).join("/")];
  });
}

test("every source file is on the map", () => {
  const mapped = new Set(PARTS.flatMap((p) => p.files));
  const missing = [...walk(join(root, "src")), ...walk(join(root, "scripts"))].filter(
    (f) => !mapped.has(f),
  );
  assert.deepEqual(missing, [], `Add these files to src/desk/parts.ts: ${missing.join(", ")}`);
});

test("every file on the map exists", () => {
  for (const p of PARTS)
    for (const f of p.files) assert.ok(existsSync(join(root, f)), `${p.id}: ${f}`);
});

test("every function on the map has exactly one definition in its file", () => {
  for (const p of PARTS) {
    for (const fn of p.fns) {
      const file = fileOf(p, fn);
      assert.ok(
        p.files.includes(file),
        `${p.id}: ${fn.name} names ${file}, which is not one of its files`,
      );
      const spans = locate(readFileSync(join(root, file), "utf8"), fn.name);
      assert.equal(
        spans.length,
        1,
        `${p.id}: ${fn.name} has ${spans.length} definitions in ${file}`,
      );
      assert.ok(spans[0]!.end >= spans[0]!.start);
    }
  }
});

test("locate finds where a definition starts and ends", () => {
  const text = [
    "import x from 'y';", // 1
    "export async function sendIt(", // 2
    "  input: { a: number },", // 3
    "  onStep?: (n: number) => void,", // 4
    "): Promise<void> {", // 5
    "  const inner = () => {};", // 6
    "}", // 7
    "  const load = useCallback(async () => {", // 8
    "    await go();", // 9
    "  }, []);", // 10
    "export const Route = createFileRoute('/')({ component: Desk });", // 11
    "const handle = ({ request }: { request: Request }) => run(request);", // 12
    "const sendItLater = 1;", // 13
  ].join("\n");
  assert.deepEqual(locate(text, "sendIt"), [{ start: 2, end: 7 }]);
  assert.deepEqual(locate(text, "load"), [{ start: 8, end: 10 }]);
  assert.deepEqual(locate(text, "Route"), [{ start: 11, end: 11 }]);
  assert.deepEqual(locate(text, "handle"), [{ start: 12, end: 12 }]);
  assert.deepEqual(locate(text, "inner"), [{ start: 6, end: 6 }]);
  assert.deepEqual(locate(text, "missing"), []);
});

test("links, layers and stages all point at real things", () => {
  const ids = new Set(PARTS.map((p) => p.id));
  const layers = new Set(LAYERS.map((l) => l.id));
  const stages = new Set(STAGE_META.map((s) => s.id));
  assert.equal(ids.size, PARTS.length, "part ids are unique");
  for (const p of PARTS) {
    assert.ok(layers.has(p.layer), `${p.id}: layer ${p.layer}`);
    for (const c of p.calls) assert.ok(ids.has(c), `${p.id} calls unknown ${c}`);
    for (const s of p.stages) assert.ok(stages.has(s), `${p.id}: stage ${s}`);
  }
});

test("every stage lights at least one part, and only the engine acts in all eight", () => {
  for (const s of STAGE_META) assert.ok(partsFor(s.id).size > 0, s.id);
  const everywhere = PARTS.filter((p) => p.stages.length === STAGE_META.length).map((p) => p.id);
  assert.deepEqual(everywhere, ["engine"]);
  assert.equal(partsFor(null).size, 0);
});

/** The part each source file belongs to. */
const owner = new Map(PARTS.flatMap((p) => p.files.map((f) => [f, p.id] as const)));

/** Local runtime imports of a file, resolved to repo paths. Type-only imports are skipped. */
function localImports(file: string): string[] {
  const text = readFileSync(join(root, file), "utf8");
  const out: string[] = [];
  for (const m of text.matchAll(/^import\s+(type\s+)?(?:[\s\S]*?\s+from\s+)?"([^"]+)";/gm)) {
    if (m[1]) continue;
    let spec = m[2]!.replace(/\?.*$/, "");
    if (spec.startsWith("@/")) spec = `src/${spec.slice(2)}`;
    else if (spec.startsWith(".")) spec = join(file, "..", spec).split(sep).join("/");
    else continue;
    const hit = [spec, `${spec}.ts`, `${spec}.tsx`].find((c) => owner.has(c));
    if (hit) out.push(hit);
  }
  return out;
}

test("every part's 'Calls' list includes everything its code imports", () => {
  const gaps: string[] = [];
  for (const p of PARTS) {
    for (const file of p.files) {
      for (const dep of localImports(file)) {
        const to = owner.get(dep)!;
        if (to !== p.id && !p.calls.includes(to))
          gaps.push(`${p.id} → ${to} (${file} imports ${dep})`);
      }
    }
  }
  assert.deepEqual(gaps, []);
});

test("only the key vault is marked as holding keys", () => {
  assert.deepEqual(
    PARTS.filter((p) => p.key).map((p) => p.id),
    ["keystore"],
  );
});

test("the map stays out of server code", () => {
  const text = readFileSync(join(root, "src/desk/parts.ts"), "utf8");
  const runtimeImports = text.match(/^import (?!type).*$/gm) ?? [];
  assert.deepEqual(runtimeImports, []);
});
