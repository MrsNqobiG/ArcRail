/**
 * Puts kit-app on Render's free tier (no card): builds from the public repo (branch mvp/kit-app, folder kit-server),
 * one free web service behind the key gate. Sleeps after 15 minutes idle and wakes on the next visit.
 * Asks for a Render API key (typed, not shown). From .env (then .env.circle) it sends only CIRCLE_API_KEY,
 * CIRCLE_ENTITY_SECRET, the optional CIRCLE_ONRAMP_API_KEY (sandbox card top-up) and KIT_APP_CLOUD_ADDRESS as
 * CIRCLE_KIT_ADDRESS, so the cloud copy signs only from kit-app's own wallet. Never sent: ARC_KIT_KEY or any
 * local key, the desk's wallets, the database. Makes a new ARC_LINK_KEY each run. No value is ever printed.
 * Run from the project folder after publishing:  node kit-app/scripts/render-deploy.mjs
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

const NAME = "arcrail-kit-test";
const REPO = "https://github.com/MrsNqobiG/ArcRail";
const BRANCH = "mvp/kit-app";
const ROOT = "kit-server";
const API = "https://api.render.com/v1";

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
        if (c === "\r" || c === "\n") {
          stdin.setRawMode?.(false);
          stdin.pause();
          stdin.off("data", on);
          process.stdout.write("\n");
          resolve(s.trim());
          return;
        }
        if (c === "\u0003") process.exit(130);
        if (c === "\u0008" || c === "\u007f") s = s.slice(0, -1);
        else s += c;
      }
    };
    stdin.on("data", on);
  });
}

const read = new Map();
for (const f of [".env", ".env.circle"]) {
  if (!existsSync(f)) continue;
  for (const line of readFileSync(f, "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (!m || read.has(m[1])) continue;
    const v = m[2].trim().replace(/^(["'])(.*)\1$/, "$2");
    if (v) read.set(m[1], v);
  }
}
for (const need of ["CIRCLE_API_KEY", "CIRCLE_ENTITY_SECRET", "KIT_APP_CLOUD_ADDRESS"]) {
  if (!read.has(need)) {
    console.error(`Missing ${need} in .env.${need === "KIT_APP_CLOUD_ADDRESS" ? " Run node kit-app/scripts/new-wallet.mjs first." : ""} Nothing was sent.`);
    process.exit(1);
  }
}
if (!read.get("CIRCLE_API_KEY").startsWith("TEST_API_KEY:")) {
  console.error("The Circle API key is not a testnet key. Testnet only. Nothing was sent.");
  process.exit(1);
}
const address = read.get("KIT_APP_CLOUD_ADDRESS");
if (!/^0x[0-9a-fA-F]{40}$/.test(address)) {
  console.error("KIT_APP_CLOUD_ADDRESS is not a wallet address. Nothing was sent.");
  process.exit(1);
}
for (const desk of ["CIRCLE_KIT_ADDRESS", "CIRCLE_DESK_ADDRESS", "ARC_DESK_ADDRESS", "ARC_RECEIVER_ADDRESS"]) {
  if (read.get(desk)?.toLowerCase() === address.toLowerCase()) {
    console.error(`KIT_APP_CLOUD_ADDRESS is the same wallet as ${desk}. kit-app must have its own wallet. Nothing was sent.`);
    process.exit(1);
  }
}
const linkKey = randomBytes(24).toString("base64url");
const vars = new Map([
  ["CIRCLE_API_KEY", read.get("CIRCLE_API_KEY")],
  ["CIRCLE_ENTITY_SECRET", read.get("CIRCLE_ENTITY_SECRET")],
  ["CIRCLE_KIT_ADDRESS", address],
  ["ARC_LINK_KEY", linkKey],
  ["ARC_DATA_DIR", "/data"], // wiped on every sleep: limits count from the chain (core/wipe.ts)
  ["ARC_BEHIND_GATE", "1"],
]);
if (read.has("CIRCLE_ONRAMP_API_KEY")) vars.set("CIRCLE_ONRAMP_API_KEY", read.get("CIRCLE_ONRAMP_API_KEY"));

const key = process.env.RENDER_API_KEY || (await askHidden("Paste your Render API key (it won't show) and press Enter: "));
if (!/^rnd_[A-Za-z0-9]{10,}$/.test(key)) {
  console.error("That doesn't look like a Render API key (it starts with rnd_). Nothing was sent.");
  process.exit(1);
}
const call = async (method, path, body) => {
  const r = await fetch(API + path, {
    method,
    headers: { authorization: `Bearer ${key}`, accept: "application/json", "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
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
  console.log(`\nYour kit-app test link (keep it private; run this again to make a new one):\n${url}/?key=${linkKey}`);
} catch (e) {
  console.error(String(e instanceof Error ? e.message : e).replace(/rnd_[A-Za-z0-9]+/g, "rnd_…"));
  process.exit(1);
}
