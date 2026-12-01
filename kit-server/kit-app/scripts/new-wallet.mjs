/**
 * Creates kit-app's OWN cloud wallet: one Circle developer-controlled wallet (EOA) on Arc testnet, in a new wallet set
 * named "ArcRail kit-app cloud". Only the cloud copy of kit-app signs from it, so it never shares a wallet with the desk.
 *
 * You run it, from the project folder:   node kit-app/scripts/new-wallet.mjs
 * It reads CIRCLE_API_KEY and CIRCLE_ENTITY_SECRET from .env (then .env.circle) without printing them, refuses a live
 * (mainnet) key, and adds one line to .env:  KIT_APP_CLOUD_ADDRESS=<the new address>  (an address, not a secret).
 * Run it again and it only shows the address it already made.
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";

const settings = new Map();
for (const f of [".env", ".env.circle"]) {
  if (!existsSync(f)) continue;
  for (const line of readFileSync(f, "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (m && !settings.has(m[1])) settings.set(m[1], m[2].trim().replace(/^(["'])(.*)\1$/, "$2"));
  }
}
const done = settings.get("KIT_APP_CLOUD_ADDRESS");
if (done) {
  console.log(`kit-app already has its cloud wallet: ${done}\nFund it at https://faucet.circle.com (Arc Testnet).`);
  process.exit(0);
}
const apiKey = settings.get("CIRCLE_API_KEY");
const entitySecret = settings.get("CIRCLE_ENTITY_SECRET");
if (!apiKey || !entitySecret) {
  console.error("CIRCLE_API_KEY and CIRCLE_ENTITY_SECRET must be in .env. Nothing was created.");
  process.exit(1);
}
if (!apiKey.startsWith("TEST_API_KEY:")) {
  console.error("The Circle API key is not a testnet key. Testnet only. Nothing was created.");
  process.exit(1);
}

const { initiateDeveloperControlledWalletsClient } = await import("@circle-fin/developer-controlled-wallets");
const client = initiateDeveloperControlledWalletsClient({ apiKey, entitySecret });
try {
  const set = (await client.createWalletSet({ name: "ArcRail kit-app cloud" })).data?.walletSet;
  if (!set?.id) throw new Error("Circle returned no wallet set.");
  const wallet = (await client.createWallets({ walletSetId: set.id, blockchains: ["ARC-TESTNET"], accountType: "EOA", count: 1 }))
    .data?.wallets?.[0];
  if (!wallet?.address) throw new Error("Circle returned no wallet.");
  appendFileSync(".env", `\n# kit-app's own cloud wallet (Circle, ARC-TESTNET, EOA). Only the cloud copy signs from it.\nKIT_APP_CLOUD_ADDRESS=${wallet.address}\n`);
  console.log(`Created kit-app's cloud wallet: ${wallet.address}\nFund it at https://faucet.circle.com (Arc Testnet), then publish and run: node kit-app/scripts/render-deploy.mjs`);
} catch (e) {
  // Circle's error text can carry request details: show only a safe summary.
  const code = e?.response?.status ?? e?.code;
  console.error(`Circle did not create the wallet${code ? ` (code ${code})` : ""}. Nothing was added to .env.`);
  process.exit(1);
}
