/**
 * A throwaway TEST CUSTOMER for Arc testnet. Not part of the app: it plays the person who pays a request,
 * so the "Paid" flow can be seen without a browser wallet. Its key is made on first use and kept in
 * .data/kit-app-test-customer.json (never committed, never printed). Testnet only; hold only pocket change.
 *
 *   node scripts/test-customer.ts address        show the test customer's address
 *   node scripts/test-customer.ts pay <id> [secret] [app address]
 *        pay request <id> exactly as the pay page's wallet button would. The secret is the one in the pay link.
 *        The app address defaults to this computer; give the cloud copy's address to pay a request made there.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { createPublicClient, createWalletClient, formatEther, http, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { arcTestnet } from "../src/shared/desk.ts";

const LOCAL = "http://127.0.0.1:3100";
const ROOT = basename(process.cwd()) === "kit-app" ? resolve(process.cwd(), "..") : process.cwd();
const FILE = join(ROOT, ".data", "kit-app-test-customer.json");

function account() {
  if (!existsSync(FILE)) {
    mkdirSync(join(ROOT, ".data"), { recursive: true });
    writeFileSync(FILE, JSON.stringify({ note: "Testnet-only throwaway customer wallet", key: generatePrivateKey() }), { mode: 0o600 });
  }
  return privateKeyToAccount((JSON.parse(readFileSync(FILE, "utf8")) as { key: Hex }).key);
}

const [command, id, secret, appUrl] = process.argv.slice(2);
const APP = (appUrl ?? LOCAL).replace(/\/$/, "");
if (!/^https?:\/\/[a-z0-9.:-]+$/i.test(APP)) throw new Error("The app address must look like https://name.example.com");
const me = account();
const reader = createPublicClient({ chain: arcTestnet, transport: http() });

if (command === "address") {
  console.log(me.address, "balance", formatEther(await reader.getBalance({ address: me.address })), "USDC");
} else if (command === "pay" && id) {
  const r = await fetch(APP + "/api/requestView", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id, s: secret ?? "" }),
  });
  const view = (await r.json()) as { request: { status: string; wei: string } | null; walletCall?: { to: Hex; data: Hex } };
  if (!view.request || !view.walletCall) throw new Error("No such request, or the app is not running.");
  if (view.request.status !== "open") throw new Error("That request is already " + view.request.status + ".");
  const wallet = createWalletClient({ account: me, chain: arcTestnet, transport: http() });
  const hash = await wallet.sendTransaction({ to: view.walletCall.to, data: view.walletCall.data, value: 0n });
  const receipt = await reader.waitForTransactionReceipt({ hash });
  console.log(receipt.status, hash);
} else {
  console.log("Usage: node scripts/test-customer.ts address | pay <requestId>");
}
