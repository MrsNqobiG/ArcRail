/**
 * Gets kit-app's CLOUD wallet ready for loans and for bridging out. Approved by the founder on 3 Dec 2026.
 * Works only on kit-app's own cloud wallet (KIT_APP_CLOUD_ADDRESS in .env), never the desk's wallets.
 *
 *  1. Loan wallet: Circle's lending needs a smart-contract wallet. Creates ONE in the cloud wallet's own wallet set,
 *     on Arc testnet, unless one is already there. The app finds it by itself (same wallet set), so no setting is
 *     needed; KIT_LOAN_SCA can still name it.
 *  2. Base Sepolia: switches the cloud wallet on for Base Sepolia at Circle (same address), so money bridged out of
 *     Arc lands where the app can move it again.
 *
 * Run from the project folder:   node kit-app/scripts/cloud-wallets.mjs
 * Reads CIRCLE_API_KEY and CIRCLE_ENTITY_SECRET from .env (then .env.circle) without printing them, and refuses a
 * live (mainnet) key. Prints addresses only. Safe to run again: it creates nothing that already exists.
 */
import { existsSync, readFileSync } from "node:fs";

const settings = new Map();
for (const f of [".env", ".env.circle"]) {
  if (!existsSync(f)) continue;
  for (const line of readFileSync(f, "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (m && !settings.has(m[1])) settings.set(m[1], m[2].trim().replace(/^(["'])(.*)\1$/, "$2"));
  }
}
const apiKey = settings.get("CIRCLE_API_KEY");
const entitySecret = settings.get("CIRCLE_ENTITY_SECRET");
const address = settings.get("KIT_APP_CLOUD_ADDRESS");
if (!apiKey || !entitySecret || !address) {
  console.error("CIRCLE_API_KEY, CIRCLE_ENTITY_SECRET and KIT_APP_CLOUD_ADDRESS must be in .env. Nothing was created.");
  process.exit(1);
}
if (!apiKey.startsWith("TEST_API_KEY:")) {
  console.error("The Circle API key is not a testnet key. Testnet only. Nothing was created.");
  process.exit(1);
}
for (const desk of ["CIRCLE_KIT_ADDRESS", "CIRCLE_DESK_ADDRESS", "ARC_DESK_ADDRESS", "ARC_RECEIVER_ADDRESS"]) {
  if (settings.get(desk)?.toLowerCase() === address.toLowerCase()) {
    console.error(`KIT_APP_CLOUD_ADDRESS is the same wallet as ${desk}. Nothing was created.`);
    process.exit(1);
  }
}

const { initiateDeveloperControlledWalletsClient } = await import("@circle-fin/developer-controlled-wallets");
const client = initiateDeveloperControlledWalletsClient({ apiKey, entitySecret });
try {
  const mine = (await client.listWallets({ address })).data?.wallets ?? [];
  const arc = mine.find((w) => w.blockchain === "ARC-TESTNET");
  if (!arc?.walletSetId) throw new Error("The cloud wallet was not found at Circle on Arc testnet.");
  console.log(`Cloud wallet: ${address} (on ${mine.map((w) => w.blockchain).join(", ")})`);

  const inSet = (await client.listWallets({ walletSetId: arc.walletSetId, blockchain: "ARC-TESTNET" })).data?.wallets ?? [];
  let sca = inSet.find((w) => w.accountType === "SCA" && w.state === "LIVE");
  if (sca) console.log(`Loan wallet already there: ${sca.address}`);
  else {
    sca = (await client.createWallets({ walletSetId: arc.walletSetId, blockchains: ["ARC-TESTNET"], accountType: "SCA", count: 1 })).data?.wallets?.[0];
    if (!sca?.address) throw new Error("Circle returned no loan wallet.");
    console.log(`Loan wallet created: ${sca.address}`);
  }

  if (mine.some((w) => w.blockchain === "BASE-SEPOLIA")) console.log("Already switched on for Base Sepolia.");
  else {
    const made = (await client.deriveWalletByAddress({ sourceBlockchain: "ARC-TESTNET", walletAddress: address, targetBlockchain: "BASE-SEPOLIA" })).data?.wallet;
    if (!made?.address) throw new Error("Circle did not switch the wallet on for Base Sepolia.");
    console.log(`Switched on for Base Sepolia: ${made.address} (${made.address.toLowerCase() === address.toLowerCase() ? "same address" : "DIFFERENT address"})`);
  }
} catch (e) {
  // Circle's error text can carry request details: show only a safe summary.
  const status = e?.response?.status ?? e?.code;
  const circle = e?.response?.data?.message;
  console.error(`Circle refused${status ? ` (code ${status})` : ""}: ${typeof circle === "string" ? circle.slice(0, 160) : (e?.response ? "no reason given" : String(e?.message ?? e).slice(0, 160))}`);
  process.exit(1);
}
process.exit(0);
