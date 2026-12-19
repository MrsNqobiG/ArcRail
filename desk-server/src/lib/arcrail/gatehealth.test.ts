/**
 * The host's health check must be answered by the gate itself, even with the app down: when /healthz went through to
 * the app (which has no such page), every Render deploy failed its health check. Starts the real gate script.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { test } from "node:test";

test("the gate answers /healthz itself, with no app behind it; other paths still need the key", async () => {
  const port = 18_000 + Math.floor(Math.random() * 1000);
  const gate = spawn(process.execPath, ["scripts/test-link.ts"], {
    env: { ...process.env, ARC_LINK_KEY: "k".repeat(32), ARC_LINK_HOST: "127.0.0.1", ARC_LINK_PORT: String(port), ARC_APP_PORT: "1" },
    stdio: "ignore",
  });
  try {
    let health = 0;
    for (let i = 0; i < 50 && health !== 200; i++) {
      await new Promise((r) => setTimeout(r, 100));
      health = await fetch(`http://127.0.0.1:${port}/healthz`).then((r) => r.status, () => 0);
    }
    assert.equal(health, 200);
    assert.equal((await fetch(`http://127.0.0.1:${port}/app`)).status, 401);
  } finally {
    gate.kill();
  }
});
