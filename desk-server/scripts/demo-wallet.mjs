/**
 * A throwaway Arc testnet wallet to receive demo payouts. Made once and kept in .data/demo-payee.json (git-ignored,
 * readable by this user only). Prints only the address and its balance; the key is never printed.
 * Run from the project folder: node scripts/demo-wallet.mjs
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const FILE = ".data/demo-payee.json";
let key;
if (existsSync(FILE)) key = JSON.parse(readFileSync(FILE, "utf8")).key;
else {
  key = generatePrivateKey();
  mkdirSync(".data", { recursive: true });
  writeFileSync(FILE, JSON.stringify({ note: "Demo payee: Arc TESTNET only, valueless. Never fund with real money.", key }, null, 2), { mode: 0o600 });
}
const address = privateKeyToAccount(key).address;
const r = await fetch("https://rpc.quicknode.testnet.arc.io", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getBalance", params: [address, "latest"] }) });
const wei = BigInt((await r.json()).result);
const whole = wei / 10n ** 18n, frac = (wei % 10n ** 18n).toString().padStart(18, "0").slice(0, 6);
console.log(`Demo payee wallet: ${address}\nBalance: ${whole}.${frac} USDC (Arc testnet)\nExplorer: https://testnet.arcscan.app/address/${address}`);
