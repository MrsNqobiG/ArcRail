/**
 * Treasury flows through Circle App Kit (@circle-fin/app-kit) on Arc Testnet.
 *
 * - Unified Balance (Gateway) read: works with an address only, no key.
 * - Swap USDC<->EURC, Bridge (CCTP via the kit; Circle's forwarder mints on the destination) and
 *   Gateway deposit are signed by a dedicated kit wallet:
 *     1. a Circle developer-controlled wallet via @circle-fin/adapter-circle-wallets (Arc Testnet is on
 *        its supported list: https://www.npmjs.com/package/@circle-fin/adapter-circle-wallets), or
 *     2. ARC_KIT_KEY via the viem adapter, only when Circle isn't configured for kits.
 *   The desk's own signer stays limited to desk<->receiver transfers.
 * - Caps: the engine's per-transfer cap per action, and its hourly cap from a ledger on disk
 *   (.data/poc-kit-ledger.json) so a restart cannot reset it.
 * Never hand-rolls CCTP or swaps: every write goes through the kit.
 */
import { join } from "node:path";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { DATA_DIR, VIEW_ONLY } from "@/lib/arcrail/keystore.server";
import type { Books } from "./books.ts";
import { BRIDGE_DESTINATIONS, fileLedger, HourWindow, KIT_DOCS, kitAmount, kitSigner, parseKitRequest, SWAP_LADDER, swapFloor } from "./kits.ts";
import { maySign } from "../db/signerhome.server.ts";

const hour = new HourWindow(fileLedger(join(DATA_DIR, "poc-kit-ledger.json")));
const signer = () => kitSigner(process.env);

async function kit() {
  const { AppKit } = await import("@circle-fin/app-kit");
  return new AppKit({ disableAnalytics: true, disableErrorReporting: true });
}

/** The signing adapter and the address it acts for. */
async function signing() {
  const s = signer();
  if (s.mode === "circle") {
    const { createCircleWalletsAdapter } = await import("@circle-fin/adapter-circle-wallets");
    return { adapter: createCircleWalletsAdapter({ apiKey: s.apiKey, entitySecret: s.entitySecret }), address: s.address, circle: true };
  }
  if (s.mode === "key") {
    const { createViemAdapterFromPrivateKey } = await import("@circle-fin/adapter-viem-v2");
    return { adapter: createViemAdapterFromPrivateKey({ privateKey: s.key }), address: privateKeyToAccount(s.key as `0x${string}`).address, circle: false };
  }
  throw new Error(s.mode === "none" ? `Kit wallet not configured. ${s.reason}` : `Kit wallet settings are wrong: ${s.problems.join("; ")}`);
}

/** Smallest swap the testnet pools route right now, per direction. Quotes only, from a throwaway unfunded address. */
let floorCache: { at: number; value: Record<string, { min: string | null; aboveCap: boolean }> } | null = null;
async function swapFloors() {
  if (floorCache && Date.now() - floorCache.at < 10 * 60_000) return floorCache.value;
  const k = await kit();
  const { createViemAdapterFromPrivateKey } = await import("@circle-fin/adapter-viem-v2");
  const quoter = createViemAdapterFromPrivateKey({ privateKey: generatePrivateKey() });
  const value: Record<string, { min: string | null; aboveCap: boolean }> = {};
  for (const [i, o] of [["USDC", "EURC"], ["EURC", "USDC"]] as const) {
    const tried: [string, boolean][] = [];
    for (const amt of SWAP_LADDER) {
      const routed = await k.estimateSwap({ from: { adapter: quoter, chain: "Arc_Testnet" }, tokenIn: i, tokenOut: o, amountIn: amt }).then(() => true, () => false);
      tried.push([amt, routed]);
      if (routed) break;
    }
    value[`${i}-${o}`] = swapFloor(tried);
  }
  floorCache = { at: Date.now(), value };
  return value;
}

export async function kitStatus(b: Books) {
  const s = signer();
  const kitAddr = s.mode === "circle" ? s.address : s.mode === "key" ? privateKeyToAccount(s.key as `0x${string}`).address : null;
  const signerProblem = VIEW_ONLY ? "View-only copy: signing is off." : s.mode === "none" ? s.reason : s.mode === "broken" ? `Kit wallet settings are wrong: ${s.problems.join("; ")}` : null;
  let unified: unknown = null, unifiedError: string | null = null;
  try {
    const k = await kit();
    const sources = [b.org.collectionWallet, ...(kitAddr ? [kitAddr] : [])].map((address) => ({ address }));
    unified = await k.unifiedBalance.getBalances({ token: "USDC", sources, networkType: "testnet" });
  } catch (e) {
    unifiedError = e instanceof Error ? e.message : "Gateway unavailable";
  }
  const floors = await swapFloors().catch(() => null);
  return {
    kitAddress: kitAddr, signerMode: s.mode, signer: signerProblem, unified, unifiedError, bridgeDestinations: BRIDGE_DESTINATIONS,
    swapFloors: floors, perActionCap: "1", hourSpent: hour.spent().toString(),
    flows: [
      { id: "unified", title: "Unified balance (Gateway)", supported: true, source: KIT_DOCS.gatewayChains, note: "Arc Testnet is Gateway domain 26. Read needs no key; deposit needs the kit wallet." },
      { id: "swap", title: "Swap USDC ↔ EURC", supported: true, source: KIT_DOCS.swap, note: "App Kit Swap runs on mainnets plus Arc Testnet. StableFX is permissioned and not used." },
      { id: "bridge", title: "Bridge (CCTP via App Kit)", supported: true, source: KIT_DOCS.bridge, note: "Arc Testnet to an EVM testnet. Circle's forwarder mints on the destination, so no destination gas." },
      { id: "onramp", title: "Onramp", supported: false, source: KIT_DOCS.appKit, note: "Not wired in this PoC: Arc testnet onramp support was not confirmed in the docs." },
    ],
  };
}

/** Circle SDK error text can carry request headers, so in Circle mode only a safe summary leaves the server. */
export async function kitAction(body: Record<string, unknown>) {
  try {
    return await runKit(body);
  } catch (e) {
    if (signer().mode !== "circle" || !(e instanceof Error) || /^(Kit |Amount|Not an amount|Swap pair|Bridge destination|Unknown kit|This copy)/.test(e.message)) throw e;
    const code = (e as { code?: unknown }).code;
    throw new Error(`Circle refused or failed the kit action (${e.name}${typeof code === "string" || typeof code === "number" ? `, code ${code}` : ""})`);
  }
}

async function runKit(body: Record<string, unknown>) {
  const req = parseKitRequest(body);
  const amt = kitAmount(req.amount);
  if (req.execute && VIEW_ONLY) throw new Error("This copy is view-only: signing is off.");
  if (req.execute) { const home = await maySign(); if (!home.ok) throw new Error(home.detail); }
  const { adapter, address, circle } = await signing();
  const k = await kit();
  // Developer-controlled wallets name their address; a private-key adapter resolves its own and rejects one.
  const from = circle ? { adapter, chain: "Arc_Testnet" as const, address } : { adapter, chain: "Arc_Testnet" as const };
  // Circle wallets may be smart-contract accounts; plain approve works for both account types.
  const approve = circle ? { allowanceStrategy: "approve" as const } : {};
  if (req.op === "swap") {
    // CIRCLE_API_KEY is optional for swap (requests without it share a rate limit).
    const apiKey = process.env.CIRCLE_API_KEY?.trim();
    const config = { ...approve, ...(apiKey ? { apiKey } : {}) };
    const p = { from, tokenIn: req.tokenIn, tokenOut: req.tokenOut, amountIn: amt.kit, config };
    if (!req.execute) { const e = await k.estimateSwap(p); return { estimate: { out: e.estimatedOutput, min: e.stopLimit, fees: e.fees ?? [] } }; }
    hour.take(amt.wei);
    const r = await k.swap(p);
    return { txHash: r.txHash, explorerUrl: r.explorerUrl, amountOut: r.amountOut };
  }
  if (req.op === "bridge") {
    const p = { from, to: { chain: req.to, recipientAddress: address, useForwarder: true as const }, amount: amt.kit };
    if (!req.execute) return { estimate: await k.estimateBridge(p) };
    hour.take(amt.wei);
    const r = await k.bridge(p);
    return { state: r.state, steps: r.steps.map((s) => ({ name: s.name, state: s.state, txHash: s.txHash, explorerUrl: s.explorerUrl, error: s.errorMessage })) };
  }
  const p = { from, amount: amt.kit, token: "USDC" as const, ...approve };
  if (!req.execute) return { estimate: await k.unifiedBalance.estimateDeposit(p) };
  hour.take(amt.wei);
  const r = await k.unifiedBalance.deposit(p);
  return { txHash: r.txHash, explorerUrl: r.explorerUrl };
}
