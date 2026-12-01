/**
 * The app's LOAN WALLET at Circle: a smart-contract wallet on Arc testnet, in the same wallet set as the main wallet.
 * Circle's lending needs a wallet that can do a combined step, which a plain wallet cannot. Approved by the founder
 * on 1 Dec 2026. Created once; its address (not a secret) is kept in .data/kit-app-loan-sca.json. Prints no secrets.
 *
 *   node scripts/loan-sca.ts        create it if missing, then show its address
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { kitSigner } from "../../src/lib/poc/kits.ts";

const ROOT = basename(process.cwd()) === "kit-app" ? resolve(process.cwd(), "..") : process.cwd();
const DIR = resolve(process.env.ARC_DATA_DIR?.trim() || join(ROOT, ".data"));
const FILE = join(DIR, "kit-app-loan-sca.json");

if (!existsSync(FILE)) {
  process.loadEnvFile(join(ROOT, ".env"));
  const s = kitSigner(process.env);
  if (s.mode !== "circle") throw new Error("This needs the Circle wallet settings; found mode " + s.mode);
  const { initiateDeveloperControlledWalletsClient } = await import("@circle-fin/developer-controlled-wallets");
  const client = initiateDeveloperControlledWalletsClient({ apiKey: s.apiKey, entitySecret: s.entitySecret });
  try {
    const mine = (await client.listWallets({ address: s.address })).data?.wallets ?? [];
    const walletSetId = mine.find((w) => w.blockchain === "ARC-TESTNET")?.walletSetId;
    if (!walletSetId) throw new Error("The main wallet's wallet set was not found.");
    const made = (await client.createWallets({ walletSetId, blockchains: ["ARC-TESTNET"], accountType: "SCA", count: 1 } as never)).data?.wallets?.[0];
    if (!made?.address) throw new Error("Circle returned no wallet.");
    mkdirSync(DIR, { recursive: true });
    writeFileSync(FILE, JSON.stringify({ note: "kit-app loan wallet: Circle smart-contract account on ARC-TESTNET", address: made.address, accountType: made.accountType }));
    console.log("Created. Type:", made.accountType, "state:", made.state);
  } catch (e) {
    const x = e as { name?: string; message?: string; response?: { status?: number; data?: { code?: unknown; message?: string } } };
    console.log("FAILED", JSON.stringify({ name: x.name, status: x.response?.status, circleCode: x.response?.data?.code, circleMessage: x.response?.data?.message?.slice(0, 200), message: x.response ? undefined : x.message?.slice(0, 200) }));
    process.exit(1);
  }
}
console.log("Loan wallet address:", (JSON.parse(readFileSync(FILE, "utf8")) as { address: string }).address);
process.exit(0);
