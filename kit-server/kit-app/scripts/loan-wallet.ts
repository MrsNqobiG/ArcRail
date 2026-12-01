/**
 * The app's LOAN WALLET for Arc testnet. A wallet held by Circle cannot open a loan, so, with the founder's yes on
 * 1 Dec 2026, the app holds one extra testnet key used only for loans. This script makes it once and shows its
 * address. The key is kept in .data/kit-app-loan-wallet.json (never committed) and is never printed.
 *
 *   node scripts/loan-wallet.ts        create it if missing, then show its address
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import type { Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const ROOT = basename(process.cwd()) === "kit-app" ? resolve(process.cwd(), "..") : process.cwd();
const DIR = resolve(process.env.ARC_DATA_DIR?.trim() || join(ROOT, ".data"));
const FILE = join(DIR, "kit-app-loan-wallet.json");

if (!existsSync(FILE)) {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(FILE, JSON.stringify({ note: "Testnet-only loan wallet for kit-app. Never commit.", key: generatePrivateKey() }), { mode: 0o600 });
  console.log("Created.");
}
console.log("Loan wallet address:", privateKeyToAccount((JSON.parse(readFileSync(FILE, "utf8")) as { key: Hex }).key).address);
