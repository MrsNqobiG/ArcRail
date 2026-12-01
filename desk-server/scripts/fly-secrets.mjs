/**
 * Sends this desk's settings to the Fly.io app as secrets, without printing any value.
 * Takes DATABASE_URL*, every CIRCLE_* setting and the public wallet addresses from .env (then .env.circle for any
 * still missing), and makes a new ARC_LINK_KEY for the test link. The local signing keys (ARC_DESK_KEY,
 * ARC_RECEIVER_KEY, ARC_KEY_PASSPHRASE) are never sent: the cloud copy signs with Circle wallets only.
 * Run from the project folder after `fly auth login`: node scripts/fly-secrets.mjs
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const APP = process.argv[2] || "arcrail-desk-test";
if (!/^[a-z0-9-]{1,63}$/.test(APP)) { console.error("The app name may only hold lowercase letters, digits and dashes. Nothing was sent."); process.exit(1); }
const wanted = (k) => /^(DATABASE_URL(_UNPOOLED)?|CIRCLE_[A-Z_]+|ARC_(DESK|RECEIVER)_ADDRESS)$/.test(k);
const out = new Map();
for (const f of [".env", ".env.circle"]) {
  if (!existsSync(f)) continue;
  for (const line of readFileSync(f, "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (!m || !wanted(m[1]) || out.has(m[1])) continue;
    const v = m[2].trim().replace(/^(["'])(.*)\1$/, "$2");
    if (v) out.set(m[1], v);
  }
}
for (const need of ["DATABASE_URL", "CIRCLE_API_KEY", "CIRCLE_ENTITY_SECRET"]) {
  if (!out.has(need)) { console.error(`Missing ${need} in .env / .env.circle. Nothing was sent.`); process.exit(1); }
}
if (/LIVE_API_KEY|^LIVE/i.test(out.get("CIRCLE_API_KEY"))) { console.error("The Circle API key looks like a live (mainnet) key. Testnet only. Nothing was sent."); process.exit(1); }
const linkKey = randomBytes(24).toString("base64url");
out.set("ARC_LINK_KEY", linkKey);
// The Fly tool: on PATH, or where its installer puts it (a window opened before the install does not have it on PATH).
const installed = join(homedir(), ".fly", "bin", process.platform === "win32" ? "flyctl.exe" : "flyctl");
const FLY = existsSync(installed) ? installed : "fly";
const r = spawnSync(FLY, ["secrets", "import", "--app", APP, "--stage"], { input: [...out].map(([k, v]) => `${k}=${v}`).join("\n") + "\n", encoding: "utf8", stdio: ["pipe", "ignore", "inherit"] });
if (r.status !== 0) { console.error("Fly did not accept the secrets. Nothing changed."); process.exit(1); }
console.log(`Sent ${out.size} settings to ${APP} (names only): ${[...out.keys()].sort().join(", ")}`);
console.log(`\nYour test link will be:\nhttps://${APP}.fly.dev/app?key=${linkKey}\n(Keep it private. Run this script again to retire it and make a new one.)`);
