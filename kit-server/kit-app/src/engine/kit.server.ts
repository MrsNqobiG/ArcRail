/**
 * The engine. Every action that signs or moves money goes through Circle's App Kit, here and only here.
 * This is the one file allowed to import @circle-fin/*, hold the key or build a signer (guard.test.ts).
 *
 * Order for a money action: the caller reviews the request, reserves it against the shared hour ledger
 * (takeCap), then calls the kit. The key comes from the repo's .env at run time and never leaves this file.
 * Arc testnet only.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import type { Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { batchCall } from "../core/batch.ts";
import { allowedCall, approveBudgetCall, fundJobCall, type Call } from "../core/calls.ts";
import { allowedOwnCall, TEMPLATES, type Owned, type Template } from "../core/templates.ts";
import { fxFeeBps, parseStableFxQuote, type StableFxPrice } from "../core/fx.ts";
import { checkFundingSign, checkTradeSign, PERMIT2, permit2ApproveCall, STABLEFX_TOKENS, tradeState, tradeToFund, units6, type FxToken } from "../core/stablefx.ts";
import { allowanceOf } from "../chain/read.server.ts";
import { capCheck, IN_FLIGHT_MS } from "../core/wipe.ts";
import { bridgeFees, classifyBridge, type BridgeEstimate, type BridgeOutcome, type ChainInfo, type FeeLine } from "../core/bridge.ts";
import { classifyLoan, type LoanOutcome, type LoanQuote } from "../core/borrow.ts";
import { pickVaults, positionWei, weiFees, type KitVault, type VaultInfo } from "../core/earn.ts";
import { loanAddressFrom, parseLoanKey, pickLoanSca, swapFee, walletChains } from "../core/more.ts";
import { classifySend, type SendOutcome } from "../core/outcome.ts";
import { weiToDecimal } from "../core/rates.ts";
import type { SharedBalances } from "../core/shared.ts";
import { classifySwap, type SwapOutcome, type SwapToken } from "../core/swap.ts";
import { withLock } from "../core/store.ts";
import { ARC_EXPLORER, fileLedger, HOUR_CAP_WEI, HourWindow, kitSigner } from "../shared/desk.ts";

const CHAIN = "Arc_Testnet" as const;

/** The repo root: this app lives in kit-app/ and shares the desk's .env and .data. */
const ROOT = basename(process.cwd()) === "kit-app" ? resolve(process.cwd(), "..") : process.cwd();
const ENV_FILE = join(ROOT, ".env");
if (existsSync(ENV_FILE)) {
  try {
    process.loadEnvFile(ENV_FILE);
  } catch {
    // An unreadable .env means no key: the app runs view-only.
  }
}

export const DATA_DIR = resolve(process.env.ARC_DATA_DIR?.trim() || join(ROOT, ".data"));

/** One ledger for every kit action on this wallet, shared with the desk's Treasury panel. */
const LEDGER = join(DATA_DIR, "poc-kit-ledger.json");
const hour = new HourWindow(fileLedger(LEDGER));

const VIEW_ONLY = process.env.ARC_VIEW_ONLY?.trim() === "1";
/** Who signs: the Circle developer-controlled kit wallet when it is set up, else the testnet key. Same rule as the desk. */
const signer = () => kitSigner(process.env);

export type KitWallet = { ok: true; address: `0x${string}` } | { ok: false; reason: string };

export function kitWallet(): KitWallet {
  if (VIEW_ONLY) return { ok: false, reason: "This copy is view-only." };
  const s = signer();
  if (s.mode === "circle") return { ok: true, address: s.address as `0x${string}` };
  if (s.mode === "key") return { ok: true, address: privateKeyToAccount(s.key as `0x${string}`).address };
  if (s.mode === "broken") return { ok: false, reason: `The wallet settings in .env are wrong: ${s.problems.join("; ")}.` };
  return { ok: false, reason: "No wallet is set up in the .env file yet." };
}

export function hourSpent(): bigint {
  return hour.spent();
}

/**
 * Reserves `wei` against the 5 USDC rolling hour before the kit is called. Throws when it would pass the cap.
 * `chainWei` is what the chain shows left the app's wallets this hour (null when it could not be read): the larger
 * of that and the ledger counts, so a wiped disk never resets the limit (see core/wipe.ts).
 */
export function takeCap(wei: bigint, chainWei: bigint | null): void {
  withLock(`${LEDGER}.lock`, () => {
    const now = Date.now();
    // The ledger counts entries younger than one hour; shifting "now" forward by (1 hour - 15 minutes) leaves only
    // the entries made in the last 15 minutes: the sends that may not be on chain yet.
    const recentWei = hour.spent(now + 3600_000 - IN_FLIGHT_MS);
    const r = capCheck({ ledgerWei: hour.spent(now), recentWei, chainWei, wei, capWei: HOUR_CAP_WEI });
    if (!r.ok) throw new Error(r.message);
    hour.take(wei);
  });
}

async function kit() {
  const { AppKit } = await import("@circle-fin/app-kit");
  return new AppKit({ disableAnalytics: true, disableErrorReporting: true });
}

const from = () => source(CHAIN);

/** The signer on a named chain. Only bridge quotes use a chain other than Arc. */
async function source<C extends string>(chain: C) {
  const s = VIEW_ONLY ? null : signer();
  if (s?.mode === "circle") {
    const { createCircleWalletsAdapter } = await import("@circle-fin/adapter-circle-wallets");
    const adapter = createCircleWalletsAdapter({ apiKey: s.apiKey, entitySecret: s.entitySecret });
    // A developer-controlled wallet names its address; a key adapter resolves its own.
    return { adapter, chain, address: s.address };
  }
  if (s?.mode === "key") {
    const { createViemAdapterFromPrivateKey } = await import("@circle-fin/adapter-viem-v2");
    return { adapter: createViemAdapterFromPrivateKey({ privateKey: s.key }), chain };
  }
  throw new Error("No wallet is set up, so nothing can be sent.");
}

/** The kit's fee estimate for a pay-out, in wei. */
export async function estimatePayout(to: `0x${string}`, amount: string, who: Who = "main"): Promise<{ feeWei: string }> {
  const k = await kit();
  const e = await k.estimateSend({ from: await signerFor(who), to, amount, token: "USDC" });
  return { feeWei: BigInt(e.fee).toString() };
}

/** Circle SDK error text can carry request details, so in Circle mode only the error's name and code leave the engine. */
function short(e: unknown): string {
  // A refusal the kit itself wrote about the input (not a network or Circle API error) is safe to show and says why.
  const k = e as { type?: unknown; recoverability?: unknown; name?: unknown; message?: unknown } | null;
  if (k && k.type === "INPUT" && typeof k.recoverability === "string" && typeof k.message === "string") {
    return String(k.name ?? "INPUT") + ": " + k.message.split(String.fromCharCode(10))[0]!.slice(0, 420);
  }
  if (signer().mode === "circle") {
    const code = (e as { code?: unknown } | null)?.code;
    const tail = typeof code === "string" || typeof code === "number" ? " (code " + code + ")" : "";
    return (e instanceof Error ? e.name : "Error") + tail;
  }
  return (e instanceof Error ? e.message : String(e)).split(/\r?\n/)[0]!.slice(0, 200);
}

/** Refused before anything reached the network: the kit says the input or the balance was wrong. */
async function refusedBeforeSending(e: unknown): Promise<boolean> {
  const { isKitError } = await import("@circle-fin/app-kit");
  return isKitError(e) && (e.type === "INPUT" || e.type === "BALANCE");
}

/**
 * Sends USDC with kit.send. Never retries. What the answer means is decided by classifySend (tested):
 * when it is not certain whether the payment went out, the answer is "checking".
 */
export async function sendPayout(to: Hex, amount: string, who: Who = "main"): Promise<SendOutcome> {
  let step;
  try {
    const k = await kit();
    step = await k.send({ from: await signerFor(who), to, amount, token: "USDC" });
  } catch (e) {
    return classifySend({ kind: "thrown", reason: short(e), refusedBeforeSending: await refusedBeforeSending(e) });
  }
  const failed = step.state === "error";
  const shown = signer().mode === "circle" ? "The payment failed." : (step.errorMessage ?? "The payment failed.").slice(0, 200);
  return classifySend({
    kind: "step",
    state: step.state,
    txHash: step.txHash,
    explorerUrl: step.explorerUrl,
    reason: failed ? shown : undefined,
    refusedBeforeSending: failed && (await refusedBeforeSending(step.error)),
  });
}

// ---- Direct contract calls -------------------------------------------------------------------------------------------
// The few calls the app signs itself instead of through the kit: Arc's batch contract, the agent identity register
// and the agent jobs contract. circleCall is the ONE place that does it, and it refuses any call that core/calls.ts
// does not recognise (guard.test.ts checks both). Nothing here is ever retried: `key` makes a repeat of the same
// action harmless at Circle.

async function circleCall(who: "main" | "loan", call: Call, key: string, failed: string, owned: readonly Owned[] = []): Promise<SendOutcome> {
  let id: string | undefined;
  try {
    if (!allowedCall(call) && !allowedOwnCall(call, owned)) throw new Error("This is not a contract call the app is allowed to make.");
    const s = signer();
    if (s.mode !== "circle") throw new Error("This needs the wallet held at Circle.");
    const walletAddress = who === "loan" ? loanSca() : s.address;
    if (!walletAddress) throw new Error("The app's second wallet has not been created yet.");
    const { initiateDeveloperControlledWalletsClient } = await import("@circle-fin/developer-controlled-wallets");
    const client = initiateDeveloperControlledWalletsClient({ apiKey: s.apiKey, entitySecret: s.entitySecret });
    const made = await client.createContractExecutionTransaction({ walletAddress, blockchain: "ARC-TESTNET", contractAddress: call.to, callData: call.data, fee: { type: "level", config: { feeLevel: "MEDIUM" } }, idempotencyKey: key } as never);
    id = made.data?.id;
    if (!id) throw new Error("Circle did not accept this.");
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 1500));
      const t = (await client.getTransaction({ id })).data?.transaction;
      const state = String(t?.state ?? "");
      const txHash = t?.txHash || undefined;
      const explorerUrl = txHash ? ARC_EXPLORER.replace(/\/$/, "") + "/tx/" + txHash : undefined;
      if (state === "COMPLETE" || state === "CONFIRMED") return classifySend({ kind: "step", state: txHash ? "success" : "pending", txHash, explorerUrl, refusedBeforeSending: false });
      if (state === "FAILED" || state === "DENIED" || state === "CANCELLED") return classifySend({ kind: "step", state: "error", txHash, explorerUrl, reason: failed, refusedBeforeSending: !txHash });
    }
    return classifySend({ kind: "step", state: "pending", refusedBeforeSending: false });
  } catch (e) {
    // Once Circle has taken the call, an error is not proof that nothing went out.
    return classifySend({ kind: "thrown", reason: short(e), refusedBeforeSending: id === undefined && (await refusedBeforeSending(e)) });
  }
}

/** Pays several people in ONE Arc transaction through Arc's batch contract. All of them go through or none. */
export async function batchSend(payments: readonly { to: Hex; wei: bigint }[], key: string): Promise<SendOutcome> {
  return circleCall("main", batchCall(payments), key, "The batch failed, so none of the payments went out.");
}

/**
 * Locks a job's pay in Arc's agent jobs contract: first lets the contract take exactly the budget, then funds the job.
 * This is money leaving the wallet, so the caller reserves it against the hour limit first.
 */
export async function jobFund(jobId: bigint, wei: bigint, key: string): Promise<SendOutcome> {
  const allowed = await circleCall("main", approveBudgetCall(wei), key, "The approval failed, so nothing was locked.");
  if (allowed.status !== "sent") return allowed;
  return circleCall("main", fundJobCall(jobId), key.slice(0, -1) + (key.endsWith("0") ? "1" : "0"), "Funding the job failed. The approval stays, but no money moved.");
}

/** Signs an agent or job step that moves no money out of the wallet. A call that moves money is refused here. */
export async function agentSign(who: "main" | "loan", call: Call, key: string): Promise<SendOutcome> {
  if (allowedCall(call)?.money !== false) return classifySend({ kind: "thrown", reason: "This step is not allowed here.", refusedBeforeSending: true });
  return circleCall(who, call, key, "The step failed on Arc. Nothing changed.");
}

/** A step on one of the app's own contracts that moves no money out of the wallet. A step that does is refused here. */
export async function ownSign(who: "main" | "loan", call: Call, owned: readonly Owned[], key: string): Promise<SendOutcome> {
  if (allowedOwnCall(call, owned)?.money !== false) return classifySend({ kind: "thrown", reason: "This step is not allowed here.", refusedBeforeSending: true });
  return circleCall(who, call, key, "The step failed on Arc. Nothing changed.", owned);
}

/** Puts a stake into one of the app's own markets. Money leaves the wallet, so the caller reserves it first. */
export async function ownStake(call: Call, owned: readonly Owned[], key: string): Promise<SendOutcome> {
  if (allowedOwnCall(call, owned)?.money !== true) return classifySend({ kind: "thrown", reason: "This step is not allowed here.", refusedBeforeSending: true });
  return circleCall("main", call, key, "The stake failed on Arc. No money moved.", owned);
}

/**
 * Puts one of ArcRail's own ready-made contracts on Arc from the main wallet. Only the four compiled templates can
 * be deployed: the code comes from src/contracts/built.json by name, never from the caller (guard.test.ts checks).
 */
export async function deployTemplate(kind: Template, args: unknown[], key: string): Promise<SendOutcome & { address?: string }> {
  let id: string | undefined;
  try {
    if (!TEMPLATES.includes(kind)) throw new Error("That is not one of the ready-made contracts.");
    const s = signer();
    if (s.mode !== "circle") throw new Error("This needs the wallet held at Circle.");
    const built = JSON.parse(readFileSync(join(ROOT, "kit-app", "src", "contracts", "built.json"), "utf8")) as { contracts: Record<string, { abi: unknown[]; bytecode: string }> };
    const code = built.contracts[kind];
    if (!code) throw new Error("The compiled contract is missing.");
    const { initiateDeveloperControlledWalletsClient } = await import("@circle-fin/developer-controlled-wallets");
    const { initiateSmartContractPlatformClient } = await import("@circle-fin/smart-contract-platform");
    const wallets = initiateDeveloperControlledWalletsClient({ apiKey: s.apiKey, entitySecret: s.entitySecret });
    const mine = (await wallets.listWallets({ address: s.address, blockchain: "ARC-TESTNET" } as never)).data?.wallets?.[0];
    if (!mine) throw new Error("The wallet was not found at Circle on Arc.");
    const scp = initiateSmartContractPlatformClient({ apiKey: s.apiKey, entitySecret: s.entitySecret });
    const made = await scp.deployContract({ name: "ArcRail " + kind, walletId: mine.id, blockchain: "ARC-TESTNET", abiJson: JSON.stringify(code.abi), bytecode: code.bytecode, constructorParameters: args, fee: { type: "level", config: { feeLevel: "MEDIUM" } }, idempotencyKey: key } as never);
    id = (made.data as { transactionId?: string } | undefined)?.transactionId;
    if (!id) throw new Error("Circle did not accept the contract.");
    for (let i = 0; i < 60; i++) {
      await new Promise((r) => setTimeout(r, 1500));
      const t = (await wallets.getTransaction({ id })).data?.transaction as { state?: string; txHash?: string; contractAddress?: string } | undefined;
      const state = String(t?.state ?? "");
      const txHash = t?.txHash || undefined;
      const explorerUrl = txHash ? ARC_EXPLORER.replace(/\/$/, "") + "/tx/" + txHash : undefined;
      if (state === "COMPLETE" || state === "CONFIRMED") return { ...classifySend({ kind: "step", state: txHash ? "success" : "pending", txHash, explorerUrl, refusedBeforeSending: false }), address: t?.contractAddress };
      if (state === "FAILED" || state === "DENIED" || state === "CANCELLED") return classifySend({ kind: "step", state: "error", txHash, explorerUrl, reason: "The contract could not be put on Arc.", refusedBeforeSending: !txHash });
    }
    return classifySend({ kind: "step", state: "pending", refusedBeforeSending: false });
  } catch (e) {
    return classifySend({ kind: "thrown", reason: short(e), refusedBeforeSending: id === undefined && (await refusedBeforeSending(e)) });
  }
}

/** The shared cross-chain balance (Circle Gateway) for this address, per chain, with money still arriving. */
export async function sharedBalances(address: string): Promise<SharedBalances> {
  const k = await kit();
  const r = await k.unifiedBalance.getBalances({ token: "USDC", sources: { address }, networkType: "testnet", includePending: true });
  return {
    breakdown: r.breakdown.map((d) => ({
      breakdown: d.breakdown.map((c) => ({ chain: String(c.chain), confirmedBalance: c.confirmedBalance, pendingBalance: c.pendingBalance })),
    })),
  };
}

// ---- Slice 2: swap, prices, shared balance, bridge quotes -------------------------------------------------------
// This file can swap, deposit, pay from the shared balance and bridge INTO Arc. It cannot bridge out, and
// guard.test.ts fails if a second bridge call or a bridge destination other than Arc appears here.

export function signerMode(): "circle" | "key" | "none" {
  const m = VIEW_ONLY ? "none" : signer().mode;
  return m === "circle" || m === "key" ? m : "none";
}

/** Circle wallets approve first, then act (a smart-contract wallet cannot sign a permit). A key uses the kit's default. */
/** The ArcRail swap fee, only when the owner has configured one. Otherwise no fee field is sent. */
const feeConfig = () => {
  const f = swapFee(process.env);
  return f ? { customFee: { percentageBps: f.bps, recipientAddress: f.recipientAddress } } : {};
};
const allowance = (who: Who = "main") => ((who === "main" && signer().mode === "circle") || (who === "loan" && loanKind() === "sca") ? { allowanceStrategy: "approve" as const } : {});

/** Chains the kit supports for bridging or for the shared balance. No network call. */
export async function supportedChains(op: "bridge" | "unifiedBalance"): Promise<ChainInfo[]> {
  const k = await kit();
  const defs = op === "bridge" ? k.getSupportedChains("bridge") : k.getSupportedChains("unifiedBalance");
  return defs.map((c) => ({ chain: String(c.chain), name: c.name, type: c.type, isTestnet: c.isTestnet }));
}

/** Where EURC and USDC live on Arc testnet, from the kit's own chain list. */
export async function arcTokens(): Promise<{ usdc: `0x${string}`; eurc: `0x${string}` }> {
  const k = await kit();
  const arc = k.getSupportedChains("swap").find((c) => c.chain === CHAIN) as { usdcAddress?: string | null; eurcAddress?: string | null } | undefined;
  if (!arc?.usdcAddress || !arc.eurcAddress) throw new Error("The kit does not list USDC and EURC on Arc testnet.");
  return { usdc: arc.usdcAddress as `0x${string}`, eurc: arc.eurcAddress as `0x${string}` };
}

/** Dollar prices from the kit. A missing price is null, never a guess. */
export async function tokenRates(): Promise<{ usdc: string | null; eurc: string | null }> {
  const k = await kit();
  const [t, r] = await Promise.all([arcTokens(), k.getTokenRates({ chain: CHAIN, tokens: ["USDC", "EURC"] })]);
  const onArc = (r.rates as Record<string, Record<string, { priceUSD: string }> | undefined>)[CHAIN] ?? {};
  const byAddress = new Map(Object.entries(onArc).map(([a, v]) => [a.toLowerCase(), v.priceUSD]));
  return { usdc: byAddress.get(t.usdc.toLowerCase()) ?? null, eurc: byAddress.get(t.eurc.toLowerCase()) ?? null };
}

const fee = (label: string, f: { token: string; amount: string | null }): FeeLine => ({ label, token: f.token, amount: f.amount });

export interface SwapQuote {
  estimatedOut: string;
  minOut: string;
  fees: FeeLine[];
  /** The network fee in USDC as the kit's decimal text, when it gave one. */
  gasUsdc: string | null;
  provider: string | null;
}

/** The kit's estimate for a swap on Arc. Sends nothing. */
export async function quoteSwap(tokenIn: SwapToken, tokenOut: SwapToken, amount: string, slippageBps: number, who: Who = "main"): Promise<SwapQuote> {
  const k = await kit();
  const e = await k.estimateSwap({ from: await signerFor(who), tokenIn, tokenOut, amountIn: amount, config: { slippageBps, ...allowance(who), ...feeConfig() } } as never);
  const fees = (e.fees ?? []) as readonly { token: string; amount: string | null; type?: string }[];
  const gas = fees.find((f) => f.type === "gas" && f.token === "USDC");
  return {
    estimatedOut: e.estimatedOutput.amount,
    minOut: e.stopLimit.amount,
    fees: fees.map((f) => fee(f.type === "gas" ? "Network fee (estimate)" : "Swap service fee", f)),
    gasUsdc: gas?.amount ?? null,
    provider: (e.route as { provider?: string } | undefined)?.provider ?? null,
  };
}

async function errorFacts(e: unknown): Promise<{ errorType?: string; errorName?: string }> {
  const { isKitError } = await import("@circle-fin/app-kit");
  return isKitError(e) ? { errorType: e.type, errorName: e.name } : {};
}

/**
 * Swaps with kit.swap. Never retries by itself: a retry is a new, separately confirmed call from the screen.
 * What the answer means is decided by classifySwap (tested).
 */
export async function swapTokens(tokenIn: SwapToken, tokenOut: SwapToken, amount: string, slippageBps: number, isRetry: boolean, who: Who = "main"): Promise<SwapOutcome> {
  try {
    const k = await kit();
    const r = await k.swap({ from: await signerFor(who), tokenIn, tokenOut, amountIn: amount, config: { slippageBps, ...allowance(who), ...feeConfig() } } as never);
    return classifySwap({ kind: "result", status: r.progress.status, txHash: r.txHash || undefined, explorerUrl: r.explorerUrl, amountOut: r.amountOut, slippageBps, isRetry });
  } catch (e) {
    return classifySwap({ kind: "thrown", reason: short(e), ...(await errorFacts(e)), slippageBps, isRetry });
  }
}

/** The kit's fee estimate for moving USDC from the Arc wallet into the shared balance. Sends nothing. */
export async function quoteDeposit(amount: string): Promise<FeeLine[]> {
  const k = await kit();
  const e = await k.unifiedBalance.estimateDeposit({ from: await from(), amount, ...allowance() });
  return e.fees.map((f) => fee(f.type === "gasFee" ? "Network fee (estimate)" : "Fee: " + f.type, f));
}

const DEPOSIT_EVENTS = [
  "unifiedBalance.gateway.deposit.started",
  "unifiedBalance.gateway.deposit.succeeded",
  "unifiedBalance.gateway.deposit.failed",
] as const;

/**
 * Deposits into the shared balance with the kit. `onEvent` gets the name of each kit step event as it happens
 * (kit.on); only the name leaves this file. Never retries.
 */
export async function depositShared(amount: string, onEvent: (name: string) => void): Promise<SendOutcome> {
  try {
    const k = await kit();
    for (const name of DEPOSIT_EVENTS) k.on(name, () => onEvent(name));
    const r = await k.unifiedBalance.deposit({ from: await from(), amount, ...allowance() });
    return classifySend({ kind: "step", state: r.txHash ? "success" : "pending", txHash: r.txHash || undefined, explorerUrl: r.explorerUrl, refusedBeforeSending: false });
  } catch (e) {
    return classifySend({ kind: "thrown", reason: short(e), refusedBeforeSending: await refusedBeforeSending(e) });
  }
}

/**
 * A payment from the shared balance. "direct": this wallet collects it on Arc and the recipient gets it there.
 * "forwarder": Circle delivers it on another chain, where this wallet does not exist.
 */
async function spendParams(to: `0x${string}`, chain: string, amount: string, delivery: "direct" | "forwarder") {
  const f = await from();
  const self = "address" in f ? { address: f.address } : {};
  const dest =
    delivery === "direct"
      ? { adapter: f.adapter, chain: CHAIN, ...self, recipientAddress: to }
      : { chain, recipientAddress: to, useForwarder: true };
  return { from: { adapter: f.adapter, ...self }, to: dest, amount } as never;
}

/** The kit's fee estimate for paying from the shared balance. Sends nothing. */
export async function quoteSpend(to: `0x${string}`, chain: string, amount: string, delivery: "direct" | "forwarder"): Promise<FeeLine[]> {
  const k = await kit();
  const e = await k.unifiedBalance.estimateSpend(await spendParams(to, chain, amount, delivery));
  return e.fees.map((x) => fee(x.type === "gasFee" ? "Network fee (estimate)" : /forward/i.test(x.type) ? "Circle delivery fee" : "Fee: " + x.type, x));
}

const SPEND_EVENTS = [
  "unifiedBalance.gateway.spend.step.buildBurnIntents",
  "unifiedBalance.gateway.spend.step.signBurnIntents",
  "unifiedBalance.gateway.spend.step.fetchAttestation",
  "unifiedBalance.gateway.spend.step.mint",
  "unifiedBalance.gateway.spend.failed",
] as const;

/** Pays from the shared balance with the kit. Only event names leave this file. Never retries. */
export async function spendShared(
  to: `0x${string}`,
  chain: string,
  amount: string,
  delivery: "direct" | "forwarder",
  onEvent: (name: string) => void,
): Promise<SendOutcome> {
  try {
    const k = await kit();
    for (const name of SPEND_EVENTS) k.on(name, () => onEvent(name));
    const r = await k.unifiedBalance.spend(await spendParams(to, chain, amount, delivery));
    return classifySend({ kind: "step", state: r.txHash ? "success" : "pending", txHash: r.txHash || undefined, explorerUrl: r.explorerUrl, refusedBeforeSending: false });
  } catch (e) {
    return classifySend({ kind: "thrown", reason: short(e), refusedBeforeSending: await refusedBeforeSending(e) });
  }
}

const BRIDGE_EVENTS = ["bridge.approve", "bridge.burn", "bridge.fetchAttestation", "bridge.mint"] as const;

/**
 * Bridges USDC from another chain INTO this wallet on Arc. The destination is fixed here and cannot be passed in,
 * so nothing can be bridged out (guard.test.ts checks this). A bridge that stops part-way is never started again.
 */
export async function bridgeIn(fromChain: string, amount: string, onEvent: (name: string) => void, key?: string): Promise<BridgeOutcome> {
  try {
    const me = kitWallet();
    if (!me.ok) throw new Error(me.reason);
    const k = await kit();
    // Only the name and whether the step failed leave this file, never the event's contents.
    for (const name of BRIDGE_EVENTS) {
      k.on(name, (p: unknown) => onEvent((p as { values?: { state?: string } } | null)?.values?.state === "error" ? name + ":error" : name));
    }
    const r = await k.bridge({ from: await source(fromChain), to: { chain: CHAIN, recipientAddress: me.address, useForwarder: true }, amount } as never);
    if (r.state !== "success") hold(key, { kind: "bridge", result: r, from: (await source(fromChain)).adapter });
    return classifyBridge({ kind: "result", state: r.state, steps: r.steps.map((s) => ({ name: s.name, state: s.state, txHash: s.txHash, explorerUrl: s.explorerUrl })) });
  } catch (e) {
    return classifyBridge({ kind: "thrown", reason: short(e), refusedBeforeSending: await refusedBeforeSending(e) });
  }
}

/** Circle's sandbox for card top-ups. Fixed here: this app has no production path. */
const ONRAMP_API = "https://api-test.circle.com";
export const ONRAMP_WIDGET = "https://onramp-sandbox.arc.io";

/** Whether a Circle key is present for card top-ups. Says nothing about whether Circle accepts it. */
export function onrampReady(): boolean {
  return !VIEW_ONLY && Boolean((process.env.CIRCLE_ONRAMP_API_KEY ?? process.env.CIRCLE_API_KEY)?.trim());
}

/**
 * Mints a 30-minute session for Circle's card top-up widget (sandbox). The key stays here; only the session goes
 * to the browser. The money always lands in this app's own wallet: the address is never taken from the screen.
 */
export async function onrampSession(appUserId: string): Promise<unknown> {
  const me = kitWallet();
  if (!me.ok) throw new Error(me.reason);
  const apiKey = (process.env.CIRCLE_ONRAMP_API_KEY ?? process.env.CIRCLE_API_KEY)?.trim();
  if (!apiKey) throw new Error("No Circle key for card top-ups is set up yet.");
  const { createAppServerKit } = await import("@circle-fin/app-kit/server");
  const server = createAppServerKit({ onramp: { apiKey, baseUrl: ONRAMP_API, widgetBaseUrl: ONRAMP_WIDGET, referrerDomain: "localhost" } });
  try {
    return await server.onramp.createSession({ appUserId, destinationAddress: me.address, assets: { tokens: ["USDC"], chains: ["arc"] } });
  } catch (e) {
    // Never pass Circle's own error text on: it can describe the request.
    const name = e instanceof Error ? e.name : "Error";
    throw new Error(
      name === "INPUT_INVALID_API_KEY"
        ? "Circle did not accept the key for card top-ups. A testnet key from the Onramp Kit page is needed."
        : "Circle could not start a card top-up just now (" + name + ").",
    );
  }
}

/** The kit's estimate for a bridge to or from Arc. Sends nothing. */
export async function quoteBridge(fromChain: string, toChain: string, amount: string): Promise<FeeLine[]> {
  const k = await kit();
  const recipient = kitWallet();
  if (!recipient.ok) throw new Error(recipient.reason);
  const params = { from: await source(fromChain), to: { chain: toChain, recipientAddress: recipient.address, useForwarder: true }, amount };
  return bridgeFees((await k.estimateBridge(params as never)) as BridgeEstimate);
}

// ---- Slice 3: earn (vaults) ---------------------------------------------------------------------------------------
// guard.test.ts lists the only earn and borrow calls this file may make.

/** Vaults the kit lists on Arc testnet right now. */
export async function earnVaults(): Promise<VaultInfo[]> {
  const k = await kit();
  const r = await k.earn.exploreVaults({ chain: CHAIN } as never);
  return pickVaults(r.vaults as unknown as KitVault[]);
}

/** What this wallet holds in a vault, in wei. null when it could not be read; zero only when the kit says it has none. */
export async function earnPosition(vault: string): Promise<bigint | null> {
  try {
    const k = await kit();
    const r = await k.earn.getPosition({ from: await from(), vaultAddress: vault } as never);
    return positionWei({ kind: "ok", balance: r.currentBalance });
  } catch (e) {
    return positionWei({ kind: "error", name: (await errorFacts(e)).errorName });
  }
}

export interface EarnQuote {
  fees: FeeLine[];
  /** Network fees added up, in wei. null when the kit gave none it could be sure of. */
  feeWei: bigint | null;
}
function earnQuote(q: { fees?: readonly { symbol?: string; amount: string }[]; gasFees?: readonly { name: string; fees: { fee: string } | null }[] }): EarnQuote {
  const gas = (q.gasFees ?? []).map((g) => ({
    label: "Network fee: " + g.name.toLowerCase() + " (estimate)",
    token: "USDC",
    amount: g.fees && /^\d+$/.test(g.fees.fee) ? weiToDecimal(BigInt(g.fees.fee)) : null,
  }));
  const other = (q.fees ?? []).map((f) => ({ label: "Vault fee", token: f.symbol ?? "USDC", amount: f.amount }));
  return { fees: [...gas, ...other], feeWei: weiFees(q.gasFees) };
}

/** The kit's preview of a vault deposit. Sends nothing. */
export async function quoteEarnDeposit(vault: string, amount: string): Promise<EarnQuote> {
  const k = await kit();
  return earnQuote(await k.earn.getDepositQuote({ from: await from(), vaultAddress: vault, amount } as never));
}

/** The kit's preview of taking money out of a vault. Sends nothing. */
export async function quoteEarnWithdraw(vault: string, amount: string): Promise<EarnQuote> {
  const k = await kit();
  return earnQuote(await k.earn.getWithdrawalQuote({ from: await from(), vaultAddress: vault, amount } as never));
}

type StepPayload = { method?: string; values?: { state?: string } } | null;
/** Vault step events as "<event>[.<method>]:<state>". Only names and states leave this file. */
function earnEvents(k: Awaited<ReturnType<typeof kit>>, op: "deposit" | "withdraw", onEvent: (name: string) => void) {
  const state = (p: unknown) => (p as StepPayload)?.values?.state ?? "unknown";
  // Literal names, so the typechecker confirms the kit really has these events.
  const step = (p: unknown) => onEvent("earn." + op + "." + ((p as StepPayload)?.method ?? "unknown") + ":" + state(p));
  k.on("earn.approve", (p) => onEvent("earn.approve:" + state(p)));
  if (op === "deposit") k.on("earn.deposit", step);
  else k.on("earn.withdraw", step);
}

/** Puts USDC into a vault with the kit. Never retries. */
export async function earnDeposit(vault: string, amount: string, onEvent: (name: string) => void, key?: string): Promise<SendOutcome> {
  try {
    const k = await kit();
    earnEvents(k, "deposit", onEvent);
    const r = await k.earn.deposit({ from: await from(), vaultAddress: vault, amount } as never);
    const txHash = (r as { txHash?: string }).txHash;
    return classifySend({ kind: "step", state: txHash ? "success" : "pending", txHash: txHash || undefined, explorerUrl: (r as { explorerUrl?: string }).explorerUrl, refusedBeforeSending: false });
  } catch (e) {
    await holdEarn(key, e);
    return classifySend({ kind: "thrown", reason: short(e), refusedBeforeSending: await refusedBeforeSending(e) });
  }
}

/** Takes USDC out of a vault with the kit. Never retries. */
export async function earnWithdraw(vault: string, amount: string, onEvent: (name: string) => void, key?: string): Promise<SendOutcome> {
  try {
    const k = await kit();
    earnEvents(k, "withdraw", onEvent);
    const r = await k.earn.withdraw({ from: await from(), vaultAddress: vault, amount } as never);
    return classifySend({ kind: "step", state: r.txHash ? "success" : "pending", txHash: r.txHash || undefined, explorerUrl: r.explorerUrl, refusedBeforeSending: false });
  } catch (e) {
    await holdEarn(key, e);
    return classifySend({ kind: "thrown", reason: short(e), refusedBeforeSending: await refusedBeforeSending(e) });
  }
}

// ---- Slice 3: borrow USDC against cirBTC --------------------------------------------------------------------------

type Amount = { amount: string; tokenAddress?: string } | null;
export interface MarketInfo {
  marketId: string;
  collateral: string;
  collateralAddress: `0x${string}`;
  /** Yearly borrowing rate as a fraction. */
  borrowApy: number | null;
  /** How much of the collateral's value can be borrowed before the loan can be sold off. */
  lltv: number | null;
}

/** Markets the kit lists on Arc testnet where USDC is borrowed against cirBTC. */
export async function borrowMarkets(): Promise<MarketInfo[]> {
  const k = await kit();
  const r = await k.borrow.exploreMarkets({ chain: CHAIN } as never);
  type M = { marketId: string; loanAsset?: { symbol?: string }; collateralAsset?: { symbol?: string; address?: string }; borrowApy?: number | null; lltv?: number | null };
  return (r.markets as unknown as M[])
    .filter((m) => m.loanAsset?.symbol === "USDC" && m.collateralAsset?.symbol === "cirBTC" && m.collateralAsset.address)
    .map((m) => ({
      marketId: m.marketId,
      collateral: "cirBTC",
      collateralAddress: m.collateralAsset!.address as `0x${string}`,
      borrowApy: typeof m.borrowApy === "number" ? m.borrowApy : null,
      lltv: typeof m.lltv === "number" ? m.lltv : null,
    }));
}

export interface LoanView {
  loanId: string;
  marketId: string;
  /** Decimal text from the kit; null when it did not say. */
  owed: string | null;
  collateral: string | null;
  band: string | null;
  healthFactor: number | null;
  ltv: number | null;
  liquidationPrice: string | null;
}

/** This wallet's open loans, with the kit's own health figures. */
export async function loans(address: string): Promise<LoanView[]> {
  const k = await kit();
  const r = await k.borrow.getLoans({ walletAddress: address, chain: CHAIN } as never);
  type L = { loanId: string; marketId: string; status?: string; borrowed?: Amount; collateral?: Amount; healthFactorBand?: string | null; healthFactor?: number | null; ltv?: number | null; liquidationPrice?: Amount };
  return (r.loans as unknown as L[])
    .filter((l) => l.status !== "closed")
    .map((l) => ({
      loanId: l.loanId,
      marketId: l.marketId,
      owed: l.borrowed?.amount ?? null,
      collateral: l.collateral?.amount ?? null,
      band: l.healthFactorBand ?? null,
      healthFactor: l.healthFactor ?? null,
      ltv: l.ltv ?? null,
      liquidationPrice: l.liquidationPrice?.amount ?? null,
    }));
}

type GasLine = { name: string; fees: { fee: string } | null };
const loanFees = (gasFees: readonly GasLine[] | undefined): FeeLine[] =>
  (gasFees ?? []).map((g) => ({
    label: "Network fee: " + g.name.toLowerCase() + " (estimate)",
    token: "USDC",
    amount: g.fees && /^\d+$/.test(g.fees.fee) ? weiToDecimal(BigInt(g.fees.fee)) : null,
  }));

/** The kit's quote for a new loan: the collateral it will lock and how safe the loan starts out. Sends nothing. */
export async function quoteBorrow(market: string, amount: string): Promise<{ quote: LoanQuote; fees: FeeLine[] }> {
  const me = kitWallet();
  if (!me.ok) throw new Error(me.reason);
  const k = await kit();
  const q = (await k.borrow.getBorrowQuote({ walletAddress: loanWallet() ?? me.address, chain: CHAIN, marketId: market, borrowAmount: amount } as never)) as unknown as {
    collateralAmount?: Amount;
    resultingBand?: string;
    resultingHealthFactor?: number | null;
    resultingLtv?: number | null;
    liquidationPrice?: Amount;
    gasFees?: GasLine[];
  };
  return {
    quote: {
      collateral: q.collateralAmount?.amount ?? "",
      band: q.resultingBand ?? "",
      healthFactor: q.resultingHealthFactor ?? null,
      ltv: q.resultingLtv ?? null,
      liquidationPrice: q.liquidationPrice?.amount ?? null,
      feeWei: weiFees(q.gasFees),
    },
    fees: loanFees(q.gasFees),
  };
}

/** What closing a loan would repay, in wei. null when the kit did not say. Sends nothing. */
export async function quoteClose(loanId: string): Promise<{ repaymentWei: bigint | null; fees: FeeLine[] }> {
  const k = await kit();
  const q = (await k.borrow.getCloseLoanQuote({ loanId, chain: CHAIN } as never)) as unknown as { bundledRepayment?: Amount; gasFees?: GasLine[] };
  const text = q.bundledRepayment?.amount;
  const m = /^(\d+)(?:\.(\d{1,18}))?$/.exec(text ?? "");
  return { repaymentWei: m ? BigInt(m[1]!) * 10n ** 18n + BigInt((m[2] ?? "").padEnd(18, "0")) : null, fees: loanFees(q.gasFees) };
}

/** The kit's fee estimate for a part repayment. Sends nothing. */
export async function quoteRepay(loanId: string, amount: string): Promise<FeeLine[]> {
  const k = await kit();
  const q = (await k.borrow.getRepayQuote({ loanId, chain: CHAIN, repayAmount: amount } as never)) as unknown as { gasFees?: GasLine[] };
  return loanFees(q.gasFees);
}

/** Loan step events as "<event>:<state>". Only names and states leave this file. */
function loanEvents(k: Awaited<ReturnType<typeof kit>>, onEvent: (name: string) => void) {
  // Literal names, so the typechecker confirms the kit really has these events.
  const send = (name: string) => (p: unknown) => onEvent(name + ":" + ((p as StepPayload)?.values?.state ?? "unknown"));
  k.on("borrow.approve", send("borrow.approve"));
  k.on("borrow.setAuthorization", send("borrow.setAuthorization"));
  k.on("borrow.execute", send("borrow.execute"));
}
async function loanAction(run: (k: Awaited<ReturnType<typeof kit>>) => Promise<unknown>, onEvent: (name: string) => void, key?: string): Promise<LoanOutcome> {
  try {
    const k = await kit();
    loanEvents(k, onEvent);
    const r = (await run(k)) as { status?: string; txHash?: string };
    return classifyLoan({ kind: "result", status: r.status ?? "", txHash: r.txHash || undefined });
  } catch (e) {
    const { isRetryableError } = await import("@circle-fin/app-kit");
    if (isRetryableError(e)) hold(key, { kind: "borrow", error: e });
    return classifyLoan({ kind: "thrown", reason: short(e), refusedBeforeSending: await refusedBeforeSending(e) });
  }
}

/** Opens a loan with the kit. `key` makes a repeat of the same action a no-op at Circle. Never retries. */
export async function openLoan(market: string, amount: string, key: string, onEvent: (name: string) => void): Promise<LoanOutcome> {
  return loanAction(async (k) => k.borrow.borrow({ from: await loanSigner(), marketId: market, borrowAmount: amount, idempotencyKey: key } as never), onEvent, key);
}

/** Repays part of a loan with the kit. Never retries. */
export async function repayLoan(loanId: string, amount: string, key: string, onEvent: (name: string) => void): Promise<LoanOutcome> {
  return loanAction(async (k) => k.borrow.repay({ from: await loanSigner(), loanId, repayAmount: amount, idempotencyKey: key } as never), onEvent, key);
}

/** Closes a loan with the kit: repays what is left and frees the collateral. Never retries. */
export async function closeLoan(loanId: string, key: string, onEvent: (name: string) => void): Promise<LoanOutcome> {
  return loanAction(async (k) => k.borrow.closeLoan({ from: await loanSigner(), loanId, idempotencyKey: key } as never), onEvent, key);
}

// ---- Later additions: bridge out, deposits from another chain, deposit-for, rewards, delegates, recovery ----------

// ---- The loan wallet ------------------------------------------------------------------------------------------------
// A wallet held by Circle cannot open a loan (the kit refused with INPUT_UNSUPPORTED_ACTION, code 1008). With the
// founder's yes on 1 Dec 2026 the app holds one extra testnet key, used only for loans: it buys the cirBTC, opens,
// repays and closes loans, and can send its USDC back to the main wallet. The key lives in .data (never committed),
// is read only here and is never printed. Everything it does passes the same caps and the same hour ledger.

const LOAN_FILE = join(DATA_DIR, "kit-app-loan-wallet.json");
function loanKey(): `0x${string}` | null {
  if (VIEW_ONLY) return null;
  try {
    return parseLoanKey(readFileSync(LOAN_FILE, "utf8"));
  } catch {
    return null;
  }
}

// The key wallet turned out not to be enough: Circle's lending needs a wallet that can settle a combined step.
// So the loan wallet is now a smart-contract wallet at Circle (created with the founder's yes, same wallet set as
// the main wallet). Its address, not a secret, is in .data. When it exists it is the loan wallet, signed for through
// Circle like the main wallet; the key wallet is then only reachable as "key", to send its leftover USDC back.
const LOAN_SCA_FILE = join(DATA_DIR, "kit-app-loan-sca.json");
function loanSca(): `0x${string}` | null {
  if (VIEW_ONLY || signer().mode !== "circle") return null;
  let file: string | null = null;
  try {
    file = readFileSync(LOAN_SCA_FILE, "utf8");
  } catch {
    // No saved file: a hosted copy relies on the setting instead.
  }
  return loanAddressFrom(process.env.KIT_LOAN_SCA, file);
}

/**
 * A hosted copy loses its saved files when it sleeps. If no loan wallet is known, this asks Circle (read only) for
 * the smart-contract wallet in the main wallet's own wallet set and saves its address again. Creates nothing.
 */
let lookedForLoanSca = 0;
export async function findLoanWallet(): Promise<void> {
  if (loanSca() || Date.now() - lookedForLoanSca < 60_000) return;
  lookedForLoanSca = Date.now();
  try {
    const s = VIEW_ONLY ? null : signer();
    if (s?.mode !== "circle") return;
    const { initiateDeveloperControlledWalletsClient } = await import("@circle-fin/developer-controlled-wallets");
    const client = initiateDeveloperControlledWalletsClient({ apiKey: s.apiKey, entitySecret: s.entitySecret });
    const walletSetId = (await client.listWallets({ address: s.address, blockchain: "ARC-TESTNET" } as never)).data?.wallets?.[0]?.walletSetId;
    if (!walletSetId) return;
    const address = pickLoanSca(((await client.listWallets({ walletSetId, blockchain: "ARC-TESTNET" } as never)).data?.wallets ?? []) as never);
    if (!address) return;
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(LOAN_SCA_FILE, JSON.stringify({ note: "kit-app loan wallet: found again at Circle", address }));
  } catch {
    // Not found this time: loans stay quote-only and the next look is in a minute.
  }
}

/** What kind of loan wallet there is: a smart-contract wallet at Circle, a plain key wallet, or none. */
export function loanKind(): "sca" | "key" | null {
  return loanSca() ? "sca" : loanKey() ? "key" : null;
}

/** The plain key wallet's address, when there is one. It cannot borrow; it is kept so its money can be sent back. */
export function keyWallet(): `0x${string}` | null {
  const k = loanKey();
  return k ? privateKeyToAccount(k).address : null;
}

/** The loan wallet's address. null when no loan wallet has been created. */
export function loanWallet(): `0x${string}` | null {
  return loanSca() ?? keyWallet();
}

async function keyFrom() {
  const k = loanKey();
  if (!k) throw new Error("No key wallet is set up.");
  const { createViemAdapterFromPrivateKey } = await import("@circle-fin/adapter-viem-v2");
  return { adapter: createViemAdapterFromPrivateKey({ privateKey: k }), chain: CHAIN };
}

async function loanFrom() {
  const sca = loanSca();
  const s = signer();
  if (sca && s.mode === "circle") {
    const { createCircleWalletsAdapter } = await import("@circle-fin/adapter-circle-wallets");
    return { adapter: createCircleWalletsAdapter({ apiKey: s.apiKey, entitySecret: s.entitySecret }), chain: CHAIN, address: sca };
  }
  const k = loanKey();
  if (!k) throw new Error("No loan wallet is set up.");
  const { createViemAdapterFromPrivateKey } = await import("@circle-fin/adapter-viem-v2");
  return { adapter: createViemAdapterFromPrivateKey({ privateKey: k }), chain: CHAIN };
}

/** Which of the app's two wallets acts: the main one, or the loan wallet. */
export type Who = "main" | "loan" | "key";
const signerFor = (who: Who) => (who === "loan" ? loanFrom() : who === "key" ? keyFrom() : from());
/** Loans are signed by the loan wallet when there is one. */
const loanSigner = () => (loanKind() ? loanFrom() : from());

// Borrow more, add collateral, take collateral back. Quotes send nothing; the actions never retry.
type LoanExtraQuote = { resultingBand?: string; resultingHealthFactor?: number | null; resultingLtv?: number | null; liquidationPrice?: Amount; collateralAmount?: Amount; bundledRepayment?: Amount; gasFees?: GasLine[] };
const extraQuote = (q: LoanExtraQuote) => ({
  quote: {
    collateral: q.collateralAmount?.amount ?? "0",
    band: q.resultingBand ?? "",
    healthFactor: q.resultingHealthFactor ?? null,
    ltv: q.resultingLtv ?? null,
    liquidationPrice: q.liquidationPrice?.amount ?? null,
    feeWei: weiFees(q.gasFees),
  } satisfies LoanQuote,
  repayment: q.bundledRepayment?.amount ?? null,
  fees: loanFees(q.gasFees),
});

export async function quoteBorrowMore(loanId: string, amount: string) {
  const k = await kit();
  return extraQuote((await k.borrow.getBorrowQuote({ loanId, borrowAmount: amount } as never)) as unknown as LoanExtraQuote);
}
export async function quoteAddCollateral(loanId: string, amount: string) {
  const k = await kit();
  return extraQuote((await k.borrow.getAddCollateralQuote({ loanId, chain: CHAIN, collateralAmount: amount } as never)) as unknown as LoanExtraQuote);
}
export async function quoteTakeCollateral(loanId: string, amount: string) {
  const k = await kit();
  return extraQuote((await k.borrow.getWithdrawCollateralRepayIfNeededQuote({ loanId, chain: CHAIN, collateralAmount: amount } as never)) as unknown as LoanExtraQuote);
}
export async function borrowMore(loanId: string, amount: string, key: string, onEvent: (name: string) => void): Promise<LoanOutcome> {
  return loanAction(async (k) => k.borrow.borrow({ from: await loanSigner(), loanId, borrowAmount: amount, idempotencyKey: key } as never), onEvent, key);
}
export async function addCollateral(loanId: string, amount: string, key: string, onEvent: (name: string) => void): Promise<LoanOutcome> {
  return loanAction(async (k) => k.borrow.addCollateral({ from: await loanSigner(), loanId, collateralAmount: amount, idempotencyKey: key } as never), onEvent, key);
}
export async function takeCollateral(loanId: string, amount: string, key: string, onEvent: (name: string) => void): Promise<LoanOutcome> {
  return loanAction(async (k) => k.borrow.withdrawCollateralRepayIfNeeded({ from: await loanSigner(), loanId, collateralAmount: amount, idempotencyKey: key } as never), onEvent, key);
}

// ---- Resume ---------------------------------------------------------------------------------------------------------
// When the kit says a half-done action can be picked up again, what it needs is kept here, in memory only, under the
// action's key. resumeHeld is the one function allowed to call the kit's retry (guard.test.ts checks this). It runs
// only when a person asks, once per action.

type Held = { kind: "bridge"; result: unknown; from: unknown } | { kind: "earn" | "borrow"; error: unknown };
const held = new Map<string, Held>();
const hold = (key: string | undefined, h: Held) => {
  if (!key) return;
  if (held.size > 20) held.delete(held.keys().next().value!);
  held.set(key, h);
};

/** Keeps a failed vault move only when the kit itself says it can be picked up again. */
async function holdEarn(key: string | undefined, e: unknown) {
  const { isRetryableError } = await import("@circle-fin/app-kit");
  if (isRetryableError(e)) hold(key, { kind: "earn", error: e });
}

/** Whether the kit left something for this action that can be picked up again. */
export const canResumeHeld = (key: string) => held.has(key);

/** Finishes a half-done bridge, vault move or loan action with the kit's own retry. Never called automatically. */
export async function resumeHeld(key: string): Promise<BridgeOutcome | LoanOutcome | SendOutcome> {
  const h = held.get(key);
  if (!h) throw new Error("There is nothing left to resume for this action. Check your wallet instead.");
  held.delete(key);
  const k = await kit();
  try {
    if (h.kind === "bridge") {
      const r = await k.retryBridge(h.result as never, { from: h.from, to: h.from } as never);
      return classifyBridge({ kind: "result", state: r.state, steps: r.steps.map((s) => ({ name: s.name, state: s.state, txHash: s.txHash, explorerUrl: s.explorerUrl })) });
    }
    if (h.kind === "earn") return depositOutcome((await k.earn.retry(h.error)) as { txHash?: string; explorerUrl?: string });
    const r = (await k.borrow.retry(h.error)) as { status?: string; txHash?: string };
    return classifyLoan({ kind: "result", status: r.status ?? "", txHash: r.txHash || undefined });
  } catch (e) {
    return classifyLoan({ kind: "thrown", reason: short(e), refusedBeforeSending: false });
  }
}

// ---- Circle StableFX (sandbox): prices and trades -------------------------------------------------------------------
// The key is read here and nowhere else, from the setting CIRCLE_STABLEFX_API_KEY or the git-ignored .env.stablefx.
// Only a test (sandbox) key is accepted and only the sandbox is called (guard.test.ts). Circle's API proposes what to
// sign; core/stablefx.ts checks every field first, and nothing unexpected is ever signed.
const STABLEFX_API = "https://api-sandbox.circle.com/v1/exchange/stablefx";
function stableFxKey(): string | null {
  let v = process.env.CIRCLE_STABLEFX_API_KEY?.trim() ?? "";
  if (!v) {
    try {
      v = /^\s*CIRCLE_STABLEFX_API_KEY\s*=\s*(.*)$/m.exec(readFileSync(join(ROOT, ".env.stablefx"), "utf8"))?.[1]?.trim() ?? "";
    } catch {
      v = "";
    }
  }
  v = v.replace(/^(["'])(.*)\1$/, "$2");
  return v.startsWith("TEST_API_KEY:") ? v : null;
}
export const stableFxReady = () => !VIEW_ONLY && stableFxKey() !== null;
/** Trading also needs the wallet held at Circle, which signs the two permits. */
export const stableFxTradeReady = () => stableFxReady() && signer().mode === "circle";

type SfxAnswer = { ok: true; status: number; data: unknown } | { ok: false; status: number; message: string };
/** The one door to StableFX. Circle's own refusal text is passed on, cut short; the key never is. */
async function sfx(method: "GET" | "POST", path: string, body?: unknown, tail = ""): Promise<SfxAnswer> {
  const key = stableFxKey();
  if (!key) return { ok: false, status: 0, message: "Needs a Circle StableFX key (Circle Hub sandbox)" };
  try {
    const res = await fetch(STABLEFX_API + path + tail, {
      method,
      headers: { authorization: "Bearer " + key, "content-type": "application/json", accept: "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(20_000),
    });
    const text = await res.text();
    let json: { data?: unknown; message?: unknown } | null;
    try {
      json = text ? (JSON.parse(text) as { data?: unknown; message?: unknown }) : null;
    } catch {
      json = null;
    }
    if (!res.ok) return { ok: false, status: res.status, message: (typeof json?.message === "string" ? json.message : "code " + res.status).replaceAll(key, "").slice(0, 200) };
    return { ok: true, status: res.status, data: json?.data ?? json };
  } catch {
    return { ok: false, status: 0, message: "Circle StableFX could not be reached just now." };
  }
}

/** A price-only StableFX quote from Circle's sandbox. Commits nothing. */
export async function stableFxQuote(ask: { sell: "USDC" | "EURC"; buy: "USDC" | "EURC"; amount: string }): Promise<({ ok: true } & StableFxPrice) | { ok: false; message: string }> {
  const r = await sfx("POST", "/quotes", { from: { currency: ask.sell, amount: ask.amount }, to: { currency: ask.buy }, tenor: "instant", type: "reference" });
  if (!r.ok) return { ok: false, message: "Circle StableFX did not give a price: " + r.message };
  const price = parseStableFxQuote(r.data, ask);
  return price ? { ok: true, ...price } : { ok: false, message: "Circle StableFX answered in a way the app could not read, so no price is shown." };
}

export interface TradableQuote extends StableFxPrice {
  typedData: unknown;
  /** What is bought and the fee, in 6-decimal units: exactly what the trade message says, and what the owner is shown. */
  bought6: bigint;
  fee6: bigint;
}
/**
 * A firm StableFX quote this wallet can accept: Circle holds the price for about 30 seconds. Its trade message is
 * checked here already, so a quote that could not safely be signed is never even shown.
 */
export async function stableFxTradableQuote(ask: { sell: FxToken; buy: FxToken; amount: string; sold6: bigint }): Promise<({ ok: true } & TradableQuote) | { ok: false; message: string }> {
  const s = signer();
  if (s.mode !== "circle") return { ok: false, message: "StableFX trades need the wallet held at Circle." };
  const r = await sfx("POST", "/quotes", { from: { currency: ask.sell, amount: ask.amount }, to: { currency: ask.buy }, tenor: "instant", type: "tradable", recipientAddress: s.address });
  if (!r.ok) return { ok: false, message: "Circle StableFX did not give a price: " + r.message };
  const price = parseStableFxQuote(r.data, ask);
  const typedData = (r.data as { typedData?: unknown } | null)?.typedData;
  const bought6 = price ? units6(price.bought) : null;
  const fee6 = price ? units6(price.fee) : null;
  if (!price || bought6 === null || fee6 === null) return { ok: false, message: "Circle StableFX answered in a way the app could not read, so no price is shown." };
  const problem = checkTradeSign(typedData, { recipient: s.address, sell: ask.sell, buy: ask.buy, sold6: ask.sold6, bought6, fee6, quoteId: price.quoteId, nowS: Math.floor(Date.now() / 1000) });
  if (problem) return { ok: false, message: problem + " Nothing was signed." };
  return { ok: true, ...price, typedData, bought6, fee6 };
}

/** Signs a StableFX permit with the wallet held at Circle. Callers check the message first (guard.test.ts). */
async function sfxSign(td: unknown): Promise<string> {
  const s = signer();
  if (s.mode !== "circle") throw new Error("StableFX trades need the wallet held at Circle.");
  const { initiateDeveloperControlledWalletsClient } = await import("@circle-fin/developer-controlled-wallets");
  const client = initiateDeveloperControlledWalletsClient({ apiKey: s.apiKey, entitySecret: s.entitySecret });
  const r = await client.signTypedData({ walletAddress: s.address, blockchain: "ARC-TESTNET", data: JSON.stringify(td), memo: "ArcRail StableFX trade" } as never);
  const sig = (r.data as { signature?: unknown } | undefined)?.signature;
  if (typeof sig !== "string" || !/^0x[0-9a-fA-F]{130}$/.test(sig)) throw new Error("Circle did not sign the StableFX permit.");
  return sig;
}

export type StableFxOutcome =
  | { status: "done"; txHash: string; explorerUrl?: string; amountOut?: string; tradeId?: string }
  | { status: "failed"; reason: string; txHash?: string; explorerUrl?: string; tradeId?: string }
  | { status: "checking"; reason: string; txHash?: string; explorerUrl?: string; tradeId?: string };

/**
 * Accepts a tradable quote, then pays in (stableFxPayIn). Never retried. The trade message is checked, then signed:
 * that commits to the quote and moves nothing. The caller has reserved the amount against the limits.
 * `key` is the action id: it becomes Circle's idempotency key, so a repeat can never make a second trade.
 */
export async function stableFxTrade(q: { sell: FxToken; buy: FxToken; sold6: bigint; bought6: bigint; fee6: bigint; quoteId: string; typedData: unknown; bought: string }, key: string, onStep: (step: "trade" | "allow" | "fund" | "settle") => void): Promise<StableFxOutcome> {
  const s = signer();
  if (s.mode !== "circle") return { status: "failed", reason: "StableFX trades need the wallet held at Circle." };
  const tradeProblem = checkTradeSign(q.typedData, { recipient: s.address, sell: q.sell, buy: q.buy, sold6: q.sold6, bought6: q.bought6, fee6: q.fee6, quoteId: q.quoteId, nowS: Math.floor(Date.now() / 1000) });
  if (tradeProblem) return { status: "failed", reason: tradeProblem + " Nothing was signed." };
  onStep("trade");
  let tradeId: string;
  try {
    const signature = await sfxSign(q.typedData);
    const made = await sfx("POST", "/trades", { idempotencyKey: idempotencyUuid(key), quoteId: q.quoteId, address: s.address, message: (q.typedData as { message: unknown }).message, signature });
    if (!made.ok) return { status: "failed", reason: "Circle StableFX did not accept the trade: " + made.message + ". No money moved." };
    // Circle's answer may leave the id out; the trade is then found in this wallet's trades by its quote number.
    const id = (made.data as { id?: unknown } | null)?.id ?? (await tradeIdForQuote(q.quoteId));
    if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) return { status: "checking", reason: "Circle took the trade but its answer could not be read. No money has moved; check StableFX trades before trying again." };
    tradeId = id;
  } catch (e) {
    return { status: "failed", reason: short(e) + ". No money moved." };
  }
  return stableFxPayIn({ tradeId, sell: q.sell, sold6: q.sold6, bought: q.bought }, key, onStep);
}

/** This wallet's StableFX trade made from a quote, looked up in Circle's list of its trades. */
async function tradeIdForQuote(quoteId: string): Promise<string | null> {
  const r = await sfx("GET", "/trades", undefined, "?type=taker");
  const list = r.ok && Array.isArray(r.data) ? (r.data as { id?: unknown; quoteId?: unknown }[]) : [];
  const hit = list.filter((t) => t.quoteId === quoteId);
  return hit.length === 1 && typeof hit[0]!.id === "string" ? hit[0]!.id : null;
}

/**
 * Pays this wallet's side into a StableFX trade and waits for settlement. Also finishes a trade left unpaid. Order:
 * read Circle's record of the trade (it gets its contract number a few seconds after it is made) and check it is
 * ours and still unpaid -> let Permit2 take exactly the amount sold (only if it may not already) -> check and sign the
 * funding permit -> Circle pulls the money into the trade contract -> both sides settle together.
 */
export async function stableFxPayIn(t: { tradeId: string; sell: FxToken; sold6: bigint; bought: string }, key: string, onStep: (step: "trade" | "allow" | "fund" | "settle") => void): Promise<StableFxOutcome> {
  const s = signer();
  const tradeId = t.tradeId;
  if (s.mode !== "circle") return { status: "failed", reason: "StableFX trades need the wallet held at Circle.", tradeId };
  const unpaid = (why: string): StableFxOutcome => ({ status: "checking", reason: `Trade ${tradeId} is agreed but not paid into: ${why} No money has moved. Finish it from the FX screen.`, tradeId });
  let contractTradeId: string | null = null;
  let last = "Circle's trade record could not be read.";
  for (let i = 0; i < 12 && !contractTradeId; i++) {
    if (i > 0) await new Promise((r) => setTimeout(r, 2500));
    const r = await sfx("GET", "/trades/", undefined, encodeURIComponent(tradeId) + "?type=taker");
    if (!r.ok) continue;
    const ok = tradeToFund(r.data, { sell: t.sell, sold6: t.sold6 });
    if (ok.ok) contractTradeId = ok.contractTradeId;
    else {
      last = ok.message;
      if (!/no number/.test(ok.message)) break;
    }
  }
  if (!contractTradeId) return unpaid(last);
  // Permit2 may take exactly what this trade sells, and only if it may not already.
  onStep("allow");
  let approveTx: { txHash?: string; explorerUrl?: string } = {};
  const allowed = await allowanceOf(STABLEFX_TOKENS[t.sell], s.address as `0x${string}`, PERMIT2);
  if (allowed === null) return unpaid("the wallet's Permit2 allowance could not be read.");
  if (allowed < t.sold6) {
    // Circle wants a UUID idempotency key; one made from the action id, so a repeat can never approve twice.
    const ok = await circleCall("main", permit2ApproveCall(t.sell, t.sold6), idempotencyUuid(key + ":permit2"), "Letting Permit2 take the amount failed. No money moved.");
    if (ok.status !== "sent") return unpaid(`the approval did not go through (${"reason" in ok && ok.reason ? ok.reason : ok.status}).`);
    approveTx = { txHash: ok.txHash, explorerUrl: ok.explorerUrl };
  }
  // Paying in: a second permit, for exactly the amount sold, to this trade only.
  onStep("fund");
  const pre = await sfx("POST", "/signatures/funding/presign", { contractTradeIds: [contractTradeId], type: "taker" });
  if (!pre.ok) return { ...unpaid(`Circle did not prepare the payment (${pre.message}).`), ...approveTx };
  const fundTd = (pre.data as { typedData?: unknown } | null)?.typedData ?? pre.data;
  const fundProblem = checkFundingSign(fundTd, { sell: t.sell, sold6: t.sold6, contractTradeId, nowS: Math.floor(Date.now() / 1000) });
  if (fundProblem) return { status: "failed", reason: `Trade ${tradeId} was not paid into: ${fundProblem} Nothing was signed, no money moved.`, tradeId, ...approveTx };
  try {
    const signature = await sfxSign(fundTd);
    const paid = await sfx("POST", "/fund", { type: "taker", signature, permit2: (fundTd as { message: unknown }).message });
    if (!paid.ok) return { status: paid.status >= 500 || paid.status === 0 ? "checking" : "failed", reason: `Circle did not take the payment for trade ${tradeId}: ${paid.message}.`, tradeId, ...approveTx };
  } catch (e) {
    return { status: "checking", reason: `Paying in to trade ${tradeId} may not have finished (${short(e)}). Check it before trying again.`, tradeId, ...approveTx };
  }
  // Settlement: both sides pay in, then the contract swaps them together.
  onStep("settle");
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 3000));
    const r = await sfx("GET", "/trades/", undefined, encodeURIComponent(tradeId) + "?type=taker");
    if (!r.ok) continue;
    const d = r.data as { status?: unknown; settlementTransactionHash?: unknown; txHash?: unknown } | null;
    const state = tradeState(String(d?.status ?? ""));
    const hash = [d?.settlementTransactionHash, d?.txHash].find((h): h is string => typeof h === "string" && /^0x[0-9a-fA-F]{64}$/.test(h));
    const tx = hash ? { txHash: hash, explorerUrl: ARC_EXPLORER.replace(/\/$/, "") + "/tx/" + hash } : approveTx;
    if (state === "done") return { status: "done", txHash: tx.txHash ?? "stablefx:" + tradeId, ...(tx.explorerUrl ? { explorerUrl: tx.explorerUrl } : {}), amountOut: t.bought, tradeId };
    if (state === "failed") return { status: "failed", reason: `StableFX trade ${tradeId} ended "${String(d?.status)}". If money was paid in, the trade contract returns it.`, tradeId, ...tx };
  }
  return { status: "checking", reason: `StableFX trade ${tradeId} is paid in and waiting for the other side to settle. Check again shortly.`, tradeId, ...approveTx };
}

/** Circle wants a UUID v4 idempotency key. It is made from the action id, so the same action always sends the same key. */
function idempotencyUuid(key: string): string {
  const h = createHash("sha256").update("arcrail-stablefx:" + key).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${((parseInt(h[16]!, 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** The ArcRail FX fee in hundredths of a percent: the kit's custom swap fee, 0 unless the owner has set one. */
export const fxFeeNow = () => fxFeeBps(process.env);

/** Whether the owner has switched the ArcRail swap fee on. */
export const swapFeeOn = () => swapFee(process.env) !== null;

/** Chains where this wallet can sign. For a wallet held by Circle that is the chains Circle has it on. */
export async function walletOn(): Promise<string[]> {
  const s = VIEW_ONLY ? null : signer();
  if (s?.mode === "key") return ["Arc_Testnet", "Arbitrum_Sepolia", "Base_Sepolia", "Ethereum_Sepolia"];
  if (s?.mode !== "circle") return [];
  const { initiateDeveloperControlledWalletsClient } = await import("@circle-fin/developer-controlled-wallets");
  const client = initiateDeveloperControlledWalletsClient({ apiKey: s.apiKey, entitySecret: s.entitySecret });
  const r = await client.listWallets({ address: s.address });
  return walletChains((r.data?.wallets ?? []).filter((w) => w.state === "LIVE").map((w) => String(w.blockchain)));
}

/**
 * Bridges USDC from Arc OUT to this wallet's own address on another chain. The recipient is fixed here and
 * cannot be passed in (guard.test.ts checks this). A bridge that stops part-way is never started again.
 */
export async function bridgeOut(toChain: string, amount: string, onEvent: (name: string) => void, key?: string): Promise<BridgeOutcome> {
  try {
    const me = kitWallet();
    if (!me.ok) throw new Error(me.reason);
    const k = await kit();
    for (const name of BRIDGE_EVENTS) {
      k.on(name, (p: unknown) => onEvent((p as { values?: { state?: string } } | null)?.values?.state === "error" ? name + ":error" : name));
    }
    const r = await k.bridge({ from: await source(CHAIN), to: { chain: toChain, recipientAddress: me.address, useForwarder: true }, amount } as never);
    if (r.state !== "success") hold(key, { kind: "bridge", result: r, from: (await source(CHAIN)).adapter });
    return classifyBridge({ kind: "result", state: r.state, steps: r.steps.map((s) => ({ name: s.name, state: s.state, txHash: s.txHash, explorerUrl: s.explorerUrl })) });
  } catch (e) {
    return classifyBridge({ kind: "thrown", reason: short(e), refusedBeforeSending: await refusedBeforeSending(e) });
  }
}

const depositOutcome = (r: { txHash?: string; explorerUrl?: string }) =>
  classifySend({ kind: "step", state: r.txHash ? "success" : "pending", txHash: r.txHash || undefined, explorerUrl: r.explorerUrl, refusedBeforeSending: false });
const thrownOutcome = async (e: unknown) => classifySend({ kind: "thrown", reason: short(e), refusedBeforeSending: await refusedBeforeSending(e) });

/** The kit's fee estimate for a fast deposit into the shared balance from another chain. Sends nothing.
 * The fast route refuses the approve-first setting, so none is passed. */
export async function quoteDepositFrom(chain: string, amount: string): Promise<FeeLine[]> {
  const k = await kit();
  const e = await k.unifiedBalance.estimateDeposit({ from: await source(chain), to: { chain: CHAIN }, amount, config: { transferSpeed: "FAST" } } as never);
  return e.fees.map((f) => fee(f.type === "gasFee" ? "Network fee (estimate)" : "Fee: " + f.type, f));
}

/** A fast deposit into the shared balance from this wallet on another chain. Never retries. */
export async function depositFromChain(chain: string, amount: string, onEvent: (name: string) => void): Promise<SendOutcome> {
  try {
    const k = await kit();
    for (const name of DEPOSIT_EVENTS) k.on(name, () => onEvent(name));
    return depositOutcome(await k.unifiedBalance.deposit({ from: await source(chain), to: { chain: CHAIN }, amount, config: { transferSpeed: "FAST" } } as never));
  } catch (e) {
    return thrownOutcome(e);
  }
}

/** Puts USDC from the Arc wallet into ANOTHER account's shared balance. It is a pay-out. Never retries. */
export async function depositForAccount(account: `0x${string}`, amount: string): Promise<SendOutcome> {
  try {
    const k = await kit();
    return depositOutcome(await k.unifiedBalance.depositFor({ from: await from(), amount, depositAccount: account } as never));
  } catch (e) {
    return thrownOutcome(e);
  }
}

/**
 * Starts a deposit into an Arc vault from this wallet on another chain. It does not finish here: the kit returns
 * an id and a status, and the money is on its way. Returns the id, or throws when the kit refused.
 */
export async function earnDepositFrom(chain: string, vault: string, amount: string, maxFee: string): Promise<{ execId: string; status: string }> {
  const me = kitWallet();
  if (!me.ok) throw new Error(me.reason);
  const k = await kit();
  try {
    const r = (await k.earn.deposit({ from: await source(chain), to: { chain: CHAIN, recipientAddress: me.address }, vaultAddress: vault, amount, maxFee } as never)) as { execId?: string; status?: string };
    if (!r.execId) throw new Error("no id came back");
    return { execId: r.execId, status: r.status ?? "unknown" };
  } catch (e) {
    throw new Error(short(e));
  }
}

/** Where a vault deposit from another chain has got to, in the kit's own word. Read-only. */
export async function crossChainStatus(execId: string): Promise<string> {
  const k = await kit();
  return (await k.earn.getCrossChainDepositStatus({ execId } as never)).status;
}

/** Rewards waiting in a vault, as the kit lists them. Read-only. */
export async function vaultRewards(vault: string): Promise<{ token: string; amount: string }[]> {
  const k = await kit();
  const q = (await k.earn.getClaimRewardsQuote({ from: await from(), vaultAddress: vault } as never)) as { rewards?: readonly { symbol?: string; amount: string }[] };
  return (q.rewards ?? []).map((r) => ({ token: r.symbol ?? "reward", amount: r.amount }));
}

/** Collects a vault's rewards. Money coming in. Returns "none" when the kit says there is nothing to collect. */
export async function claimVaultRewards(vault: string): Promise<SendOutcome | "none"> {
  try {
    const k = await kit();
    const r = (await k.earn.claimRewards({ from: await from(), vaultAddress: vault } as never)) as { status?: string; txHash?: string; explorerUrl?: string };
    return r.status === "no_rewards" ? "none" : depositOutcome(r);
  } catch (e) {
    return thrownOutcome(e);
  }
}

/** Whether an address may spend from this wallet's shared balance: "none", "pending" or "ready". Read-only. */
export async function delegateStatus(address: `0x${string}`): Promise<string> {
  const k = await kit();
  return await k.unifiedBalance.getDelegateStatus({ from: await from(), delegateAddress: address } as never);
}

/** Allows or stops another address spending from the shared balance. Moves no money itself. Never retries. */
export async function setDelegate(address: `0x${string}`, allow: boolean): Promise<SendOutcome> {
  try {
    const k = await kit();
    const params = { from: await from(), delegateAddress: address } as never;
    return depositOutcome(allow ? await k.unifiedBalance.addDelegate(params) : await k.unifiedBalance.removeDelegate(params));
  } catch (e) {
    return thrownOutcome(e);
  }
}

/** Starts the recovery withdrawal from the shared balance on Arc. The money can be collected 7 days later. */
export async function recoveryStart(amount: string): Promise<SendOutcome> {
  try {
    const k = await kit();
    return depositOutcome(await k.unifiedBalance.initiateRemoveFund({ from: await from(), amount } as never));
  } catch (e) {
    return thrownOutcome(e);
  }
}

/** Collects a recovery withdrawal once its 7 days are up. Money coming back to the wallet. */
export async function recoveryFinish(): Promise<SendOutcome> {
  try {
    const k = await kit();
    return depositOutcome(await k.unifiedBalance.removeFund({ from: await from() } as never));
  } catch (e) {
    return thrownOutcome(e);
  }
}

/** A reason that is safe to show, for an estimate that failed. */
export async function quoteProblem(e: unknown): Promise<string> {
  const { isKitError } = await import("@circle-fin/app-kit");
  if (isKitError(e)) {
    if (e.type === "BALANCE") return "There is not enough money for this, so the kit gave no quote.";
    if (e.type === "LIQUIDITY") return "There is not enough liquidity on testnet for this right now.";
    if (e.type === "RATE_LIMIT") return "Too many requests just now. Wait a moment and try again.";
    if (e.type === "INPUT") return "The kit does not support this route or amount (" + e.name + ").";
  }
  return "No quote just now (" + short(e) + "). Try again.";
}
