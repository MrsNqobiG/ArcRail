/**
 * Switches the two ArcRail apps on Nova's staging (Railway) from view-only to live: real books, real testnet sends.
 * Staging then becomes the only sender, so it refuses to run while the Render copies still answer (suspend them first).
 * Takes DATABASE_URL*, CIRCLE_* and kit-app's own wallet address from .env (then .env.circle), and the optional
 * StableFX test key from .env.stablefx. Every value goes to Railway on standard input: none is printed or put on a
 * command line. The local signing keys (ARC_DESK_KEY, ARC_RECEIVER_KEY, ARC_KEY_PASSPHRASE) are never sent.
 * Run from the project folder: node scripts/railway-live.mjs
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const PROJECT = "b6f7831e-084a-41fc-89cc-7cf7d6a9f506"; // fulfilling-emotion
const ENV = "staging";
const RENDER = { "arcrail-desk": "https://arcrail-desk-test.onrender.com/healthz", "arcrail-kit": "https://arcrail-kit-test.onrender.com/healthz" };

const exe = join(process.env.APPDATA ?? "", "npm", "node_modules", "@railway", "cli", "bin", "railway.exe");
const RAILWAY = existsSync(exe) ? exe : "railway";

function readEnv(files) {
  const out = new Map();
  for (const f of files) {
    if (!existsSync(f)) continue;
    for (const line of readFileSync(f, "utf8").split(/\r?\n/)) {
      const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
      if (!m || out.has(m[1])) continue;
      const v = m[2].trim().replace(/^(["'])(.*)\1$/, "$2");
      if (v) out.set(m[1], v);
    }
  }
  return out;
}
const fail = (msg) => { console.error(`${msg} Nothing was changed.`); process.exit(1); };

const env = readEnv([".env", ".env.circle"]);
const fx = readEnv([".env.stablefx"]);
for (const need of ["DATABASE_URL", "CIRCLE_API_KEY", "CIRCLE_ENTITY_SECRET", "KIT_APP_CLOUD_ADDRESS"]) if (!env.has(need)) fail(`Missing ${need} in .env / .env.circle.`);
if (!env.get("CIRCLE_API_KEY").startsWith("TEST_API_KEY:")) fail("The Circle API key is not a testnet key. Testnet only.");
const kitWallet = env.get("KIT_APP_CLOUD_ADDRESS");
if (!/^0x[0-9a-fA-F]{40}$/.test(kitWallet)) fail("KIT_APP_CLOUD_ADDRESS is not a wallet address.");
for (const k of ["CIRCLE_KIT_ADDRESS", "CIRCLE_DESK_ADDRESS", "CIRCLE_RECEIVER_ADDRESS"]) if (env.get(k)?.toLowerCase() === kitWallet.toLowerCase()) fail(`kit-app's wallet is the same as ${k}. It must have its own.`);

// One sender per wallet: the Render copies must be suspended before staging takes over.
if (!process.argv.includes("--render-is-off")) {
  for (const [name, url] of Object.entries(RENDER)) {
    let status = 0;
    try { status = (await fetch(url, { signal: AbortSignal.timeout(90_000) })).status; } catch { status = 0; }
    if (status === 200) fail(`The Render copy of ${name} is still running. Suspend it in Render first (Settings, then Suspend Web Service).`);
  }
}

const desk = new Map([...env].filter(([k]) => /^(DATABASE_URL(_UNPOOLED)?|CIRCLE_[A-Z_]+)$/.test(k) && k !== "CIRCLE_STABLEFX_API_KEY"));
desk.set("ARC_INSTANCE", "staging");
desk.set("ARC_SIGNER_HOME", "1"); // staging becomes the one copy that may send
desk.set("ARC_VIEW_ONLY", "0"); // last, and it starts the redeploy

const kit = new Map([["CIRCLE_API_KEY", env.get("CIRCLE_API_KEY")], ["CIRCLE_ENTITY_SECRET", env.get("CIRCLE_ENTITY_SECRET")], ["CIRCLE_KIT_ADDRESS", kitWallet]]);
if (env.has("CIRCLE_ONRAMP_API_KEY")) kit.set("CIRCLE_ONRAMP_API_KEY", env.get("CIRCLE_ONRAMP_API_KEY"));
const fxKey = fx.get("CIRCLE_STABLEFX_API_KEY") ?? env.get("CIRCLE_STABLEFX_API_KEY");
if (fxKey && /^TEST_API_KEY:/.test(fxKey)) kit.set("CIRCLE_STABLEFX_API_KEY", fxKey);
kit.set("ARC_VIEW_ONLY", "0");

function send(service, vars) {
  const names = [...vars.keys()];
  names.forEach((name, i) => {
    const last = i === names.length - 1; // only the last one triggers a deploy
    const r = spawnSync(RAILWAY, ["variables", "-p", PROJECT, "-e", ENV, "-s", service, ...(last ? [] : ["--skip-deploys"]), "--set-from-stdin", name], { input: vars.get(name), encoding: "utf8", stdio: ["pipe", "ignore", "pipe"] });
    if (r.status !== 0) { console.error(`Railway did not accept ${name} for ${service}: ${String(r.stderr).replace(/\s+/g, " ").slice(0, 200)}`); process.exit(1); }
  });
  console.log(`${service}: sent ${names.length} settings (names only): ${names.sort().join(", ")}`);
}
send("arcrail-desk", desk);
send("arcrail-kit", kit);
console.log("\nBoth are redeploying on staging (a few minutes). The staging links and their keys are unchanged.");
