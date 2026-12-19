/**
 * Puts the current Neon connection strings for the arcrail project into .env (DATABASE_URL pooled, DATABASE_URL_UNPOOLED direct).
 * Backs up .env first and never prints the strings. Needs `npx neonctl auth` done once, signed in to the account that owns the project.
 * Run from the project folder: node scripts/neon-env.mjs
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";

const PROJECT = process.argv[2] || "young-morning-59669253";
const cs = (pooled) => execFileSync("npx", ["--no-install", "neonctl", "connection-string", "--project-id", PROJECT, ...(pooled ? ["--pooled"] : [])], { encoding: "utf8", shell: true, stdio: ["ignore", "pipe", "ignore"] }).trim();
const want = { DATABASE_URL: cs(true), DATABASE_URL_UNPOOLED: cs(false) };
for (const [k, v] of Object.entries(want)) if (!/^postgres(ql)?:\/\//.test(v)) throw new Error(`${k}: neonctl did not return a connection string. Run: npx neonctl auth`);

if (existsSync(".env")) copyFileSync(".env", ".env.bak-before-neon-claim");
const lines = existsSync(".env") ? readFileSync(".env", "utf8").split(/\r?\n/) : [];
const done = new Set();
const out = lines.map((l) => { const k = l.split("=")[0]; if (k in want) { done.add(k); return `${k}=${want[k]}`; } return l; });
for (const k of Object.keys(want)) if (!done.has(k)) out.push(`${k}=${want[k]}`);
writeFileSync(".env", out.join("\n"));
console.log(`Done. ${Object.keys(want).map((k) => `${k} ${done.has(k) ? "replaced" : "added"}`).join(", ")}. Old file saved as .env.bak-before-neon-claim.`);
