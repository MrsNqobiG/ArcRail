/**
 * The host's health check must be answered by the gate itself, even with the app down: when /healthz went through to
 * the app (which has no such page), every Render deploy failed its health check. Starts the real gate script.
 * The same real gate must put the browser protections on every response it sends: its own and the app's.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

const KEY = "k".repeat(32);

async function startGate(appPort: number, extraEnv: Record<string, string> = {}) {
  const port = 18_000 + Math.floor(Math.random() * 1000);
  const proc = spawn(process.execPath, ["scripts/test-link.ts"], {
    env: { ...process.env, ARC_LINK_KEY: KEY, ARC_LINK_HOST: "127.0.0.1", ARC_LINK_PORT: String(port), ARC_APP_PORT: String(appPort), ...extraEnv },
    stdio: "ignore",
  });
  let health = 0;
  for (let i = 0; i < 50 && health !== 200; i++) {
    await new Promise((r) => setTimeout(r, 100));
    health = await fetch(`http://127.0.0.1:${port}/healthz`).then((r) => r.status, () => 0);
  }
  return { url: `http://127.0.0.1:${port}`, health, stop: () => proc.kill() };
}

function assertProtected(r: Response, what: string) {
  assert.equal(r.headers.get("strict-transport-security"), "max-age=63072000; includeSubDomains", what);
  assert.equal(r.headers.get("x-content-type-options"), "nosniff", what);
  assert.equal(r.headers.get("referrer-policy"), "no-referrer", what);
  assert.equal(r.headers.get("x-frame-options"), "DENY", what);
  assert.equal(r.headers.get("cross-origin-opener-policy"), "same-origin", what);
  assert.match(r.headers.get("permissions-policy") ?? "", /camera=\(\).*payment=\(\)/, what);
  assert.match(r.headers.get("content-security-policy") ?? "", /^default-src 'self'; .*frame-ancestors 'none'/, what);
}

test("the gate answers /healthz itself, with no app behind it; other paths still need the key", async () => {
  const gate = await startGate(1);
  try {
    assert.equal(gate.health, 200);
    const health = await fetch(`${gate.url}/healthz`);
    assertProtected(health, "/healthz");
    const denied = await fetch(`${gate.url}/app`);
    assert.equal(denied.status, 401);
    assertProtected(denied, "401");
    assert.equal(denied.headers.get("cache-control"), "no-store");
    const redirect = await fetch(`${gate.url}/app?key=${KEY}`, { redirect: "manual" });
    assert.equal(redirect.status, 302);
    assertProtected(redirect, "302");
    assert.equal(redirect.headers.get("cache-control"), "no-store");
    const down = await fetch(`${gate.url}/app`, { headers: { cookie: `arc_link=${KEY}` } });
    assert.equal(down.status, 502);
    assertProtected(down, "502");
  } finally {
    gate.stop();
  }
});

test("the gate's protections replace the app's own on proxied pages and API responses; extra CSP sources come from the environment", async () => {
  const app: Server = createServer((req, res) => {
    const api = (req.url ?? "").startsWith("/api/");
    res.writeHead(200, { "content-type": api ? "application/json" : "text/html", "content-security-policy": "default-src *", "cache-control": api ? "max-age=60" : "private" });
    res.end(api ? "{}" : "<p>hi</p>");
  });
  await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
  const gate = await startGate((app.address() as AddressInfo).port, { ARC_CSP_EXTRA: "frame-src https://onramp-sandbox.arc.io" });
  try {
    const page = await fetch(`${gate.url}/app`, { headers: { cookie: `arc_link=${KEY}` } });
    assert.equal(page.status, 200);
    assert.equal(await page.text(), "<p>hi</p>");
    assertProtected(page, "proxied page");
    assert.match(page.headers.get("content-security-policy") ?? "", /frame-src 'self' https:\/\/onramp-sandbox\.arc\.io/);
    assert.equal(page.headers.get("cache-control"), "private", "a page keeps the app's own caching");
    const api = await fetch(`${gate.url}/api/poc/books`, { headers: { cookie: `arc_link=${KEY}` } });
    assertProtected(api, "proxied api");
    assert.equal(api.headers.get("cache-control"), "no-store");
    const pub = await fetch(`${gate.url}/pay/pi_00153`);
    assert.equal(pub.status, 200, "a public pay page passes without the key");
    assertProtected(pub, "public page");
  } finally {
    gate.stop();
    app.close();
  }
});
