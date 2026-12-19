/**
 * Rebuilds the ArcRail test apps on Render from the latest code in the public repo. Changes no settings and no keys,
 * so the test links keep working. Needed because a service built from a public repo address does not rebuild on push.
 * Asks once for a Render API key (typed, not shown) and keeps it in .env.render (git-ignored). Run from the project folder: node scripts/render-redeploy.mjs
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const NAMES = (process.argv[2] || "arcrail-desk-test,arcrail-kit-test").split(",");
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
        if (c === "\r" || c === "\n") { stdin.setRawMode?.(false); stdin.pause(); stdin.off("data", on); process.stdout.write("\n"); resolve(s.trim()); return; }
        if (c === "\u0003") process.exit(130);
        if (c === "\u0008" || c === "\u007f") s = s.slice(0, -1); else s += c;
      }
    };
    stdin.on("data", on);
  });
}

// Saved once in .env.render (git-ignored, never printed), so later rebuilds need nothing from the user.
const SAVED = ".env.render";
const saved = existsSync(SAVED) ? /^RENDER_API_KEY=(.+)$/m.exec(readFileSync(SAVED, "utf8"))?.[1]?.trim() : undefined;
const key = process.env.RENDER_API_KEY || saved || (await askHidden("Paste your Render API key (it won't show) and press Enter: "));
if (!/^rnd_[A-Za-z0-9]{10,}$/.test(key)) { console.error("That doesn't look like a Render API key (it starts with rnd_). Nothing was changed."); process.exit(1); }
const call = async (method, path, body) => {
  const r = await fetch(API + path, { method, headers: { authorization: `Bearer ${key}`, accept: "application/json", "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  if (!r.ok) throw new Error(`Render said ${r.status} to ${method} ${path.split("?")[0]}: ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
};
try {
  const owner = (await call("GET", "/owners?limit=20"))?.[0]?.owner;
  if (!owner) throw new Error("No Render workspace found for this key.");
  if (!saved && !process.env.RENDER_API_KEY) { writeFileSync(SAVED, `RENDER_API_KEY=${key}
`, { mode: 0o600 }); console.log("Key saved on this PC (.env.render, private). You won't be asked again."); }
  for (const name of NAMES) {
    const found = ((await call("GET", `/services?name=${encodeURIComponent(name)}&ownerId=${owner.id}&limit=20`)) ?? []).map((x) => x.service).find((s) => s?.name === name);
    if (!found) { console.log(`${name}: not found on Render, skipped.`); continue; }
    const d = await call("POST", `/services/${found.id}/deploys`, { clearCache: "do_not_clear" });
    console.log(`${name}: rebuild started (${d?.id ?? "ok"}). Takes about 5 to 10 minutes; the link keeps working meanwhile.`);
  }
} catch (e) {
  console.error(String(e instanceof Error ? e.message : e).replace(/rnd_[A-Za-z0-9]+/g, "rnd_…"));
  process.exit(1);
}
