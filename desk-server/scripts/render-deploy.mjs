/**
 * Puts the desk on Render's free tier (no card): builds from the public GitHub repo, one free web service behind the key gate.
 * Asks for a Render API key (typed, not shown), takes DATABASE_URL*, CIRCLE_* and the public wallet addresses from .env
 * (then .env.circle), makes a new ARC_LINK_KEY, and creates or updates the service. No value is ever printed.
 * The local signing keys (ARC_DESK_KEY, ARC_RECEIVER_KEY, ARC_KEY_PASSPHRASE) are never sent: the cloud copy signs with Circle.
 * Run from the project folder: node scripts/render-deploy.mjs
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

const NAME = process.env.RENDER_SERVICE || "arcrail-desk-test";
const REPO = "https://github.com/MrsNqobiG/ArcRail";
const BRANCH = process.env.RENDER_BRANCH || "mvp/merchant-app";
const ROOT = process.env.RENDER_ROOT || "desk-server";
const API = "https://api.render.com/v1";

/** Reads a line without echoing it. */
function askHidden(prompt) {
  return new Promise((resolve) => {
    process.stdout.write(prompt);
    const stdin = process.stdin;
    stdin.setRawMode?.(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    let s = "";
    const on = (ch) => {
      for (const c of ch) {
        if (c === "\r" || c === "\n") { stdin.setRawMode?.(false); stdin.pause(); stdin.off("data", on); process.stdout.write("\n"); resolve(s.trim()); return; }
        if (c === "\u0003") process.exit(130);
        if (c === "\u0008" || c === "\u007f") s = s.slice(0, -1); else s += c;
      }
    };
    stdin.on("data", on);
  });
}

const wanted = (k) => /^(DATABASE_URL(_UNPOOLED)?|CIRCLE_[A-Z_]+|ARC_(DESK|RECEIVER)_ADDRESS)$/.test(k);
const vars = new Map();
for (const f of [".env", ".env.circle"]) {
  if (!existsSync(f)) continue;
  for (const line of readFileSync(f, "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (!m || !wanted(m[1]) || vars.has(m[1])) continue;
    const v = m[2].trim().replace(/^(["'])(.*)\1$/, "$2");
    if (v) vars.set(m[1], v);
  }
}
for (const need of ["DATABASE_URL", "CIRCLE_API_KEY", "CIRCLE_ENTITY_SECRET"]) {
  if (!vars.has(need)) { console.error(`Missing ${need} in .env / .env.circle. Nothing was sent.`); process.exit(1); }
}
if (/^LIVE/i.test(vars.get("CIRCLE_API_KEY"))) { console.error("The Circle API key looks like a live (mainnet) key. Testnet only. Nothing was sent."); process.exit(1); }
const linkKey = randomBytes(24).toString("base64url");
vars.set("ARC_LINK_KEY", linkKey);
// The Render copy is the one that sends (signer_home); the Fly copy, stopped, was "cloud".
vars.set("ARC_INSTANCE", "render");
vars.set("ARC_SIGNER_HOME", "1");
vars.set("ARC_DATA_DIR", "/data"); // wiped on every sleep: the journal is restored from the database at start

const key = process.env.RENDER_API_KEY || (await askHidden("Paste your Render API key (it won't show) and press Enter: "));
if (!/^rnd_[A-Za-z0-9]{10,}$/.test(key)) { console.error("That doesn't look like a Render API key (it starts with rnd_). Nothing was sent."); process.exit(1); }
const call = async (method, path, body) => {
  const r = await fetch(API + path, { method, headers: { authorization: `Bearer ${key}`, accept: "application/json", "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  if (!r.ok) throw new Error(`Render said ${r.status} to ${method} ${path.split("?")[0]}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
};
const envVars = [...vars].map(([k, value]) => ({ key: k, value }));

try {
  const owners = await call("GET", "/owners?limit=20");
  const owner = owners?.[0]?.owner;
  if (!owner) throw new Error("No Render workspace found for this key.");
  const found = (await call("GET", `/services?name=${encodeURIComponent(NAME)}&ownerId=${owner.id}&limit=20`)) ?? [];
  let service = found.map((x) => x.service).find((s) => s?.name === NAME);
  if (!service) {
    const base = { type: "web_service", name: NAME, ownerId: owner.id, repo: REPO, branch: BRANCH, rootDir: ROOT, autoDeploy: "yes", envVars };
    const details = { plan: "free", region: "frankfurt", healthCheckPath: "/healthz", envSpecificDetails: { dockerfilePath: "./Dockerfile", dockerContext: "." } };
    try {
      service = (await call("POST", "/services", { ...base, serviceDetails: { ...details, runtime: "docker" } })).service;
    } catch (e) {
      if (!/runtime/i.test(String(e))) throw e;
      service = (await call("POST", "/services", { ...base, serviceDetails: { ...details, env: "docker" } })).service;
    }
    console.log(`Created ${NAME} on Render (free). The first build takes several minutes.`);
  } else {
    await call("PUT", `/services/${service.id}/env-vars`, envVars);
    await call("POST", `/services/${service.id}/deploys`, { clearCache: "do_not_clear" });
    console.log(`Updated ${NAME}'s settings and started a new deploy.`);
  }
  const url = service.serviceDetails?.url || `https://${NAME}.onrender.com`;
  console.log(`Sent ${vars.size} settings (names only): ${[...vars.keys()].sort().join(", ")}`);
  console.log(`\nYour test link (keep it private; run this again to make a new one):\n${url}/app?key=${linkKey}`);
} catch (e) {
  console.error(String(e instanceof Error ? e.message : e).replace(/rnd_[A-Za-z0-9]+/g, "rnd_…"));
  process.exit(1);
}
