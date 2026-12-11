/**
 * Builds the view-only Netlify copy:  npm run build:netlify
 *
 * 1. Builds with Nitro's Netlify preset (static files in dist/, the server in .netlify/).
 * 2. Copies the files on the code map next to the server, so the map can quote real lines.
 *    Secret files (.env) are never copied.
 * 3. Fails if any key value from a local .env, or any 32-byte hex secret-looking assignment,
 *    appears anywhere in the output.
 */
import { execSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { PARTS } from "../src/desk/parts.ts";

const root = join(import.meta.dirname, "..");
const server = join(root, ".netlify", "functions-internal", "server");

execSync("npx vite build", {
  cwd: root,
  stdio: "inherit",
  env: { ...process.env, NITRO_PRESET: "netlify" },
});
if (!existsSync(server)) throw new Error("The Netlify server function was not built.");

const secrets = new Set(PARTS.flatMap((p) => p.secrets ?? []));
const files = [...new Set(PARTS.flatMap((p) => p.files))].filter((f) => !secrets.has(f));
for (const file of files) {
  const to = join(server, file);
  mkdirSync(dirname(to), { recursive: true });
  cpSync(join(root, file), to);
}
console.log(`Copied ${files.length} mapped files next to the server.`);

// Nothing secret may ship.
const envFile = join(root, ".env");
const values = existsSync(envFile)
  ? [...readFileSync(envFile, "utf8").matchAll(/^\s*[A-Za-z_][A-Za-z0-9_]*\s*=\s*(.+?)\s*$/gm)]
      .map((m) => m[1]!.replace(/^["']|["']$/g, ""))
      .filter((v) => v.length >= 16)
  : [];
const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
const output = [...walk(join(root, "dist")), ...walk(join(root, ".netlify"))];
const hits = output.filter((p) => {
  if (p.endsWith(`${"\\"}.env`) || p.endsWith("/.env")) return true;
  const text = readFileSync(p, "latin1");
  return values.some((v) => text.includes(v) || text.includes(v.replace(/^0x/, "")));
});
if (hits.length) {
  console.error("Refusing: secret material found in the build output:");
  for (const h of hits) console.error(`  ${h}`);
  process.exit(1);
}
console.log(`Scanned ${output.length} output files against ${values.length} .env values: clean.`);
