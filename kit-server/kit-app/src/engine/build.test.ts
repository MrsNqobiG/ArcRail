/** The production build must load Circle's SDKs as installed: bundled, they fail with "exports is not defined". */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("build: Circle's app kit and wallets SDK stay unbundled (traced as installed packages)", () => {
  const cfg = readFileSync(new URL("../../vite.config.ts", import.meta.url), "utf8");
  assert.match(cfg, /nitro\(\{ traceDeps: CIRCLE_UNBUNDLED \}\)/);
  for (const pkg of ["@circle-fin/app-kit*", "@circle-fin/developer-controlled-wallets*", "@circle-fin/adapter-solana-kit*"]) assert.ok(cfg.includes(`"${pkg}"`), `${pkg} is unbundled`);
});
