/** What the screens can ask for. Reviews first, then the engine. Everything returned is plain strings and numbers. */
import { createHash, randomBytes } from "node:crypto";
import { chainOutflowWei, idUsable, issueId } from "../core/wipe.ts";
import { join } from "node:path";
import QRCode from "qrcode";
import { agentIdFrom, agentInfo, balanceOf, hourOutflows, chainTime, hasCode, ownFacts, jobIdFrom, jobInfo, incoming, nodes, wouldFail, isBlocked, feedRound, latestBlock, networkHealth, tokenBalance, tokenUnits } from "../chain/read.server.ts";
import { batchCall } from "../core/batch.ts";
import { ARC_CONTRACTS, agentNumber, WAITING } from "../core/arc.ts";
import { FX_QUOTE_MS, fxPair, fxProviders, fxRate, stableFxProvider, takeQuote, type FxProvider, type FxQuote } from "../core/fx.ts";
import { netReceived, reviewStableFx } from "../core/stablefx.ts";
import { eurcInUsdc, ORACLE_FEEDS, readFeed } from "../core/oracle.ts";
import { ownCall, STEPS, templateArgs, TEMPLATE_NAME, TEMPLATES } from "../core/templates.ts";
import { completeJobCall, createJobCall, JOB_STATUS, nextJobStep, registerAgentCall, setBudgetCall, submitJobCall } from "../core/calls.ts";
import { billPayable, bookRefund, invoicePayable, payBill, billHeld, refundable, reviewBatch, screenPayout, screenStop } from "../core/books.ts";
import { BOOK_ACTIONS, booksChange, booksRead, freeBills, holdBills, linkInvoice } from "./books.ts";
import { beginAction, finishAction, resumeAction, type ActionOutcome } from "../core/activity.ts";
import { pickChains, reviewBridgeIn, reviewBridgeQuote } from "../core/bridge.ts";
import { reviewAddCollateral, reviewBorrow, reviewBorrowMore, reviewClose, reviewRepay, reviewWithdrawCollateral, sats } from "../core/borrow.ts";
import { reviewEarnDeposit, reviewEarnWithdraw } from "../core/earn.ts";
import { loanWarnings, maxFeeFor, reviewBridgeOut, reviewDelegate, reviewRecoveryStart, reviewSellCirbtc } from "../core/more.ts";
import { reviewPayout } from "../core/payout.ts";
import { completeStep, failCurrent, mark, startProgress, stepFromEvent, type Progress, type StepState } from "../core/progress.ts";
import { decimalToWei, usdValue } from "../core/rates.ts";
import { reviewDeposit, reviewSpendQuote, sumShared } from "../core/shared.ts";
import { beginPayout, finishPayout, knownPayees, matchIncoming, newRequest, requestVisible, type PayRequest, type State } from "../core/state.ts";
import { fileStore, withLock } from "../core/store.ts";
import { DEFAULT_SLIPPAGE_BPS, RETRY_SLIPPAGE_BPS, reviewSwap } from "../core/swap.ts";
import {
  arcTokens,
  keyWallet,
  loanKind,
  findLoanWallet,
  addCollateral,
  borrowMore,
  canResumeHeld,
  loanWallet,
  quoteAddCollateral,
  quoteBorrowMore,
  quoteTakeCollateral,
  resumeHeld,
  takeCollateral,
  agentSign,
  batchSend,
  deployTemplate,
  jobFund,
  ownSign,
  ownStake,
  bridgeOut,
  claimVaultRewards,
  crossChainStatus,
  delegateStatus,
  depositForAccount,
  depositFromChain,
  earnDepositFrom,
  quoteDepositFrom,
  recoveryFinish,
  recoveryStart,
  setDelegate,
  swapFeeOn,
  fxFeeNow,
  stableFxQuote,
  stableFxReady,
  stableFxTradableQuote,
  stableFxPayIn,
  stableFxTrade,
  stableFxTradeReady,
  vaultRewards,
  walletOn,
  signerMode,
  borrowMarkets,
  closeLoan,
  loans,
  openLoan,
  quoteBorrow,
  quoteClose,
  quoteRepay,
  repayLoan,
  earnDeposit,
  earnPosition,
  earnVaults,
  earnWithdraw,
  quoteEarnDeposit,
  quoteEarnWithdraw,
  bridgeIn,
  ONRAMP_WIDGET,
  onrampReady,
  onrampSession,
  spendShared,
  DATA_DIR,
  depositShared,
  estimatePayout,
  hourSpent,
  kitWallet,
  quoteBridge,
  quoteDeposit,
  quoteProblem,
  quoteSpend,
  quoteSwap,
  sendPayout,
  sharedBalances,

  supportedChains,
  swapTokens,
  takeCap,
  tokenRates,
} from "../engine/kit.server.ts";
import { ARC_EXPLORER, ARC_FAUCET, ARC_RPCS, kitAmount, encodeMemoPayment, MEMO_CONTRACT, memoIdFrom } from "../shared/desk.ts";

const store = fileStore(join(DATA_DIR, "kit-app.json"));
const LOCK = join(DATA_DIR, "kit-app.lock");
const change = (fn: (s: State) => State): State =>
  withLock(LOCK, () => {
    const next = fn(store.read());
    store.write(next);
    return next;
  });

const OVERLAP = 30;
/** One-use ids carry the second they were issued (core/wipe.ts), so a wiped store cannot be replayed. */
const newId = () => issueId(Date.now() / 1000, BigInt(`0x${randomBytes(4).toString("hex")}`).toString(36).slice(-4).padStart(4, "0"));
const STARTED_S = Math.floor(Date.now() / 1000);

/** What the chain shows left the app's wallets this hour, in dollar wei. null when it could not be read. */
async function chainSpent(): Promise<bigint | null> {
  try {
    const main = kitWallet();
    const wallets = [main.ok ? main.address : null, loanWallet(), keyWallet()].filter((w): w is `0x${string}` => !!w);
    return chainOutflowWei(await hourOutflows([...new Set(wallets)], (await arcTokens()).eurc));
  } catch (e) {
    // Kept so a refusal can say why. Long hex (keys, hashes) and URLs are removed before it is shown.
    lastChainError = String(e instanceof Error ? e.message : e).replace(/0x[0-9a-fA-F]{16,}/g, "0x…").replace(/https?:\/\/\S+/g, "(node)").replace(/\s+/g, " ").slice(0, 160);
    console.error("chain spend check failed:", lastChainError);
    return null;
  }
}
let lastChainError = "";
/** takeCap with this hour's chain reading; when the chain could not be read, the refusal says what Arc answered. */
async function takeCapNow(wei: bigint): Promise<void> {
  const chain = await chainSpent();
  try {
    takeCap(wei, chain);
  } catch (e) {
    if (chain === null && lastChainError) throw new Error(`${e instanceof Error ? e.message : String(e)} (Arc said: ${lastChainError})`);
    throw e;
  }
}
const text = (v: unknown, max = 200) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** Looks for new payments into our wallet and matches them to requests. Quiet when the chain cannot be read. */
async function sync(address: `0x${string}`): Promise<boolean> {
  const cursor = store.read().cursor;
  if (cursor === null) return true;
  try {
    // Look again at the last few blocks each time: a lagging node must not hide a payment, and repeats are ignored.
    const { found, next } = await incoming(address, Math.max(0, cursor - OVERLAP));
    change((s) => ({ ...matchIncoming(s, found), cursor: Math.max(s.cursor ?? 0, next) }));
    return true;
  } catch {
    return false;
  }
}

/** Keeps a good answer for a short while: the kit's keyless calls share a rate limit. Failures are never kept. */
const kept = new Map<string, { at: number; value: unknown }>();
async function cached<T>(key: string, ms: number, fn: () => Promise<T>): Promise<T> {
  const hit = kept.get(key);
  if (hit && Date.now() - hit.at < ms) return hit.value as T;
  const value = await fn();
  kept.set(key, { at: Date.now(), value });
  return value;
}
const str = (v: bigint | null) => v?.toString() ?? null;

/** Dollar prices. Unknown is null, never a guess. */
const rates = () => cached("rates", 60_000, tokenRates).catch(() => ({ usdc: null, eurc: null }));
/** The shared balance per chain. null when it could not be read. */
const shared = (address: string) =>
  cached("shared:" + address, 10_000, async () => sumShared(await sharedBalances(address))).catch(() => null);
const eurcOf = (address: `0x${string}`) => arcTokens().then((t) => tokenBalance(t.eurc, address), () => null);
/** cirBTC in whole units (8 decimals). null when the token or balance could not be read. */
const cirbtcOf = (address: `0x${string}`) =>
  markets().then((m) => (m[0] ? tokenUnits(m[0].collateralAddress, address) : null), () => null);

export async function home() {
  const wallet = kitWallet();
  const address = wallet.ok ? wallet.address : null;
  let arcWei: bigint | null = null;
  let eurcWei: bigint | null = null;
  let cirbtcSats: bigint | null = null;
  let unified: bigint | null = null;
  let pending: bigint | null = null;
  let synced = true;
  const price = await rates();
  if (address) {
    const [a, e, sh, sy, c] = await Promise.all([balanceOf(address), eurcOf(address), shared(address), sync(address), cirbtcOf(address)]);
    arcWei = a;
    eurcWei = e;
    cirbtcSats = c;
    unified = sh?.confirmedWei ?? null;
    pending = sh?.pendingWei ?? null;
    synced = sy;
  }
  const usdcTotal = arcWei !== null && unified !== null ? arcWei + unified : null;
  const usdcUsd = usdcTotal === null ? null : usdValue(usdcTotal, price.usdc);
  const eurcUsd = eurcWei === null ? null : usdValue(eurcWei, price.eurc);
  const s = store.read();
  return {
    address,
    walletProblem: wallet.ok ? null : wallet.reason,
    arcWei: str(arcWei),
    unifiedWei: str(unified),
    pendingWei: str(pending),
    totalWei: str(usdcTotal),
    eurcWei: str(eurcWei),
    /** cirBTC held, in whole units (8 decimals). Shown apart; not counted in the dollar totals. */
    cirbtcSats: str(cirbtcSats),
    usdcUsdWei: str(usdcUsd),
    arcUsdWei: str(arcWei === null ? null : usdValue(arcWei, price.usdc)),
    unifiedUsdWei: str(unified === null ? null : usdValue(unified, price.usdc)),
    eurcUsdWei: str(eurcUsd),
    /** USDC and EURC together, in dollars. Unknown if either part is unknown. */
    allUsdWei: usdcUsd !== null && eurcUsd !== null ? (usdcUsd + eurcUsd).toString() : null,
    /** USDC held in vaults. Shown apart from "Your money"; unknown if any vault could not be read. */
    vaultWei: str(address ? await vaultTotal() : null),
    /** Loans that are not safe, or whose health is unknown. Checked when Home loads; nothing is pushed. */
    loanWarnings: address ? await myLoans(address).then(loanWarnings, () => null) : [],
    actions: s.actions.slice(0, 6),
    hourSpentWei: hourSpent().toString(),
    synced,
    explorer: ARC_EXPLORER,
    faucet: ARC_FAUCET,
    requests: s.requests.slice(0, 8),
    unmatched: s.received.filter((r) => r.requestId === null).slice(-5).reverse(),
    payouts: s.payouts.slice(0, 8),
  };
}

export async function createRequest(body: Record<string, unknown>) {
  const wallet = kitWallet();
  if (!wallet.ok) throw new Error(`${wallet.reason} A wallet is needed to receive money.`);
  const id = newId();
  const block = store.read().cursor ?? (await latestBlock().catch(() => null));
  if (block === null) throw new Error("Arc testnet could not be reached, so the request was not created. Try again.");
  // The pay link's secret: without it the public pay page shows nothing (state.requestVisible).
  const secret = randomBytes(18).toString("base64url");
  change((s) => ({ ...newRequest(s, { id, amount: text(body.amount, 30), note: text(body.note), now: Date.now(), secret }), cursor: s.cursor ?? block }));
  return { id, secret };
}

/** What a pay page shows for one request. `merchant` adds the link secret, for the keyed app only. */
async function payView(request: PayRequest, address: `0x${string}`, merchant: boolean) {
  const call = encodeMemoPayment({ to: address, valueWei: BigInt(request.wei), memoId: memoIdFrom(request.ref), memoText: request.note || undefined });
  const { secret, ...shown } = request;
  return {
    request: shown,
    /** Only for the merchant: the secret that makes the shareable link. null for requests made before links had one. */
    secret: merchant ? (secret ?? null) : undefined,
    address,
    qr: await QRCode.toDataURL(address, { margin: 1, width: 220 }),
    explorer: ARC_EXPLORER,
    /** For a customer's own browser wallet: one call to Arc's Memo contract that pays and carries the reference. */
    walletCall: {
      to: MEMO_CONTRACT,
      data: call.calldata,
      chain: {
        chainId: "0x4cef52",
        chainName: "Arc Testnet",
        nativeCurrency: { name: "USDC", symbol: "USDC", decimals: 18 },
        rpcUrls: ["https://rpc.testnet.arc.io"],
        blockExplorerUrls: [ARC_EXPLORER],
      },
    },
  };
}

/**
 * The PUBLIC pay page (open at the key gate). Shows a request only with its link's exact secret; otherwise
 * nothing, the same answer as for a request that does not exist.
 */
export async function requestView(body: Record<string, unknown>) {
  const id = text(body.id, 30);
  const wallet = kitWallet();
  const request = store.read().requests.find((r) => r.id === id);
  if (!request || !wallet.ok || !requestVisible(request, text(body.s, 80))) return { request: null };
  await sync(wallet.address);
  const fresh = store.read().requests.find((r) => r.id === id) ?? request;
  return payView(fresh, wallet.address, false);
}

/** The merchant's own view of a request, behind the key gate: any request, with its share link's secret. */
export async function merchantRequestView(body: Record<string, unknown>) {
  const id = text(body.id, 30);
  const wallet = kitWallet();
  if (wallet.ok) await sync(wallet.address);
  const request = store.read().requests.find((r) => r.id === id);
  if (!request || !wallet.ok) return { request: null };
  return payView(request, wallet.address, true);
}

async function review(to: string, amount: string) {
  const wallet = kitWallet();
  if (!wallet.ok) return { wallet, review: { ok: false as const, code: "NO_WALLET", message: wallet.reason } };
  const isAddr = /^0x[0-9a-fA-F]{40}$/.test(to);
  const [balanceWei, blocked] = await Promise.all([
    balanceOf(wallet.address),
    isAddr ? isBlocked(to as `0x${string}`) : Promise.resolve(false),
  ]);
  return { wallet, review: reviewPayout({ to, amount, self: wallet.address, balanceWei, hourSpentWei: hourSpent(), blocked }) };
}

/**
 * The screening step before money leaves for someone else. Known payees are wallets saved on a supplier or customer,
 * wallets this app has paid before or whose payment settled a payment request, and the app's own other wallets.
 * A wallet that only sent money in is not known (see knownPayees). On a confirm the screening is saved in the books.
 */
async function screenFor(to: string, wei: bigint, record: boolean) {
  const s = store.read();
  const known = [...knownPayees(s), loanWallet(), keyWallet(), ...((await booksRead()).contracts ?? []).map((c) => c.address)].filter((x): x is `0x${string}` => !!x);
  if (record) return booksChange((b) => screenPayout(b, { to, wei, known }));
  return screenPayout(structuredClone((await booksRead()).books), { to, wei, known });
}
/** Step one of a pay-out: check it and show the fee. Nothing is sent. */
export async function quotePayout(body: Record<string, unknown>) {
  const { review: r } = await review(text(body.to, 60), text(body.amount, 30));
  if (!r.ok) return { ok: false as const, message: r.message };
  const screen = await screenFor(r.to, r.wei, false);
  if (screen.decision === "block") return { ok: false as const, message: screenStop(screen, false)! };
  const fee = await estimatePayout(r.to, r.kit).then((f) => f.feeWei, () => null);
  return { ok: true as const, id: newId(), to: r.to, amount: r.kit, wei: r.wei.toString(), feeWei: fee, screen };
}

/** Step two: the person confirmed. The id from step one can be used once. */
export async function confirmPayout(body: Record<string, unknown>) {
  const id = text(body.id, 30);
  if (!/^[a-z0-9]{6,12}$/.test(id)) throw new Error("This pay-out is not valid. Start again.");
  const { review: r } = await review(text(body.to, 60), text(body.amount, 30));
  if (!r.ok) return { ok: false as const, message: r.message };
  const stop = screenStop(await screenFor(r.to, r.wei, true), body.reviewed);
  if (stop) return { ok: false as const, message: stop };
  change((s) => beginPayout(s, { id, to: r.to, wei: r.wei, now: Date.now() }));
  let outcome;
  try {
    await takeCapNow(r.wei);
    outcome = await sendPayout(r.to, r.kit);
  } catch (e) {
    outcome = { status: "failed" as const, reason: e instanceof Error ? e.message.slice(0, 200) : "The pay-out was refused." };
  }
  const s = change((state) => finishPayout(state, id, outcome));
  return { ok: true as const, payout: s.payouts.find((p) => p.id === id)! };
}

// ---- Slice 2 ---------------------------------------------------------------------------------------------------

/** Live step progress, by action id. In memory only: it is for the screen, the saved record is the truth. */
const live = new Map<string, Progress>();
function track(id: string, steps: readonly (readonly [string, string])[]) {
  if (live.size > 50) live.delete(live.keys().next().value!);
  live.set(id, startProgress(steps));
  return (key: string, state: Exclude<StepState, "waiting">) => {
    const p = live.get(id);
    if (p) live.set(id, mark(p, key, state));
  };
}
const validId = (id: string) => {
  if (!/^[a-z0-9]{6,12}$/.test(id)) throw new Error("This action is not valid. Start again.");
  return id;
};

export async function progress(body: Record<string, unknown>) {
  return { steps: live.get(text(body.id, 30))?.steps ?? [] };
}

async function swapReview(body: Record<string, unknown>, feeWei: bigint | null = null) {
  const wallet = kitWallet();
  if (!wallet.ok) return { ok: false as const, code: "NO_WALLET", message: wallet.reason };
  const retryOf = text(body.retryOf, 30) || undefined;
  const [usdcWei, eurcWei, price] = await Promise.all([balanceOf(wallet.address), eurcOf(wallet.address), rates()]);
  const r = reviewSwap({
    tokenIn: text(body.tokenIn, 10),
    tokenOut: text(body.tokenOut, 10),
    amount: text(body.amount, 30),
    usdcWei,
    eurcWei,
    hourSpentWei: hourSpent(),
    eurcUsd: price.eurc,
    // The screen never chooses the price allowance: 3% normally, 10% only for the one retry.
    slippageBps: retryOf ? RETRY_SLIPPAGE_BPS : DEFAULT_SLIPPAGE_BPS,
    feeWei,
  });
  return r.ok ? { ...r, retryOf } : r;
}

/** Step one of a swap: check it and show the kit's estimate. Nothing is swapped. */
export async function swapQuote(body: Record<string, unknown>) {
  const first = await swapReview(body);
  if (!first.ok) return { ok: false as const, message: first.message };
  let q;
  try {
    q = await quoteSwap(first.tokenIn, first.tokenOut, first.kit, first.slippageBps);
  } catch (e) {
    return { ok: false as const, message: await quoteProblem(e) };
  }
  // Check again now the fee is known: a high fee raises the reserve.
  const r = await swapReview(body, decimalToWei(q.gasUsdc));
  if (!r.ok) return { ok: false as const, message: r.message };
  return {
    ok: true as const,
    id: newId(),
    tokenIn: r.tokenIn,
    tokenOut: r.tokenOut,
    amount: r.kit,
    wei: r.wei.toString(),
    slippageBps: r.slippageBps,
    retryOf: r.retryOf ?? null,
    /** The kit's own text, for tokens with more than 6 decimals (cirBTC has 8). */
    estimatedOut: q.estimatedOut,
    minOut: q.minOut,
    estimatedOutWei: str(decimalToWei(q.estimatedOut)),
    minOutWei: str(decimalToWei(q.minOut)),
    fees: q.fees,
    provider: q.provider,
  };
}

const SWAP_STEPS = [["check", "Checked against your limits"], ["send", "Swapping on Arc"], ["finish", "Finished"]] as const;
const DEPOSIT_STEPS = [["check", "Checked against your limits"], ["send", "Moving into your shared balance"], ["finish", "Finished"]] as const;
const failedOutcome = (e: unknown, what: string): ActionOutcome => ({
  status: "failed",
  reason: e instanceof Error ? e.message.slice(0, 420) : what,
});

/** Step two: the person confirmed. The id from step one can be used once. */
export async function swapConfirm(body: Record<string, unknown>) {
  const id = validId(text(body.id, 30));
  const r = await swapReview(body);
  if (!r.ok) return { ok: false as const, message: r.message };
  const step = track(id, SWAP_STEPS);
  change((s) =>
    beginAction(s, { id, kind: "swap", wei: r.wei, capWei: r.capWei, tokenIn: r.tokenIn, tokenOut: r.tokenOut, slippageBps: r.slippageBps, retryOf: r.retryOf, now: Date.now() }),
  );
  let outcome: ActionOutcome;
  try {
    step("check", "doing");
    await takeCapNow(r.capWei);
    step("send", "doing");
    outcome = await swapTokens(r.tokenIn, r.tokenOut, r.kit, r.slippageBps, r.retryOf !== undefined);
  } catch (e) {
    outcome = failedOutcome(e, "The swap was refused.");
  }
  if (outcome.status === "done") step("finish", "done");
  else if (outcome.status === "failed") step("send", "failed");
  kept.clear();
  const s = change((state) => finishAction(state, id, outcome));
  return { ok: true as const, action: s.actions.find((a) => a.id === id)! };
}

/** The shared balance screen: totals per chain, pending apart, and where it can be used. */
export async function sharedView() {
  const wallet = kitWallet();
  const address = wallet.ok ? wallet.address : null;
  const [sh, arcWei, chains, price] = await Promise.all([
    address ? shared(address) : null,
    address ? balanceOf(address) : null,
    supportedChains("unifiedBalance").then(pickChains, () => []),
    rates(),
  ]);
  return {
    address,
    walletProblem: wallet.ok ? null : wallet.reason,
    confirmedWei: str(sh?.confirmedWei ?? null),
    confirmedUsdWei: str(sh ? usdValue(sh.confirmedWei, price.usdc) : null),
    pendingWei: str(sh?.pendingWei ?? null),
    chains: sh ? sh.chains.map((c) => ({ chain: c.chain, confirmedWei: c.confirmedWei.toString(), pendingWei: c.pendingWei.toString() })) : null,
    arcWei: str(arcWei),
    hourSpentWei: hourSpent().toString(),
    spendChains: [{ id: "Arc_Testnet", name: "Arc Testnet" }, ...chains],
    actions: store.read().actions.filter((a) => a.kind === "deposit" || a.kind === "spend").slice(0, 5),
  };
}

async function depositReview(body: Record<string, unknown>) {
  const wallet = kitWallet();
  if (!wallet.ok) return { ok: false as const, code: "NO_WALLET", message: wallet.reason };
  return reviewDeposit({ amount: text(body.amount, 30), balanceWei: await balanceOf(wallet.address), hourSpentWei: hourSpent() });
}

export async function depositQuote(body: Record<string, unknown>) {
  const r = await depositReview(body);
  if (!r.ok) return { ok: false as const, message: r.message };
  try {
    return { ok: true as const, id: newId(), amount: r.kit, wei: r.wei.toString(), fees: await quoteDeposit(r.kit) };
  } catch (e) {
    return { ok: false as const, message: await quoteProblem(e) };
  }
}

export async function depositConfirm(body: Record<string, unknown>) {
  const id = validId(text(body.id, 30));
  const r = await depositReview(body);
  if (!r.ok) return { ok: false as const, message: r.message };
  const step = track(id, DEPOSIT_STEPS);
  change((s) => beginAction(s, { id, kind: "deposit", wei: r.wei, capWei: r.wei, now: Date.now() }));
  let outcome: ActionOutcome;
  try {
    step("check", "doing");
    await takeCapNow(r.wei);
    step("check", "done");
    // The kit's own step events (kit.on) drive the middle step.
    const sent = await depositShared(r.kit, (name) => {
      const m = stepFromEvent(name);
      if (m) step(m.key, m.state);
    });
    outcome = sent.status === "sent" ? { ...sent, status: "done" } : sent;
  } catch (e) {
    outcome = failedOutcome(e, "The deposit was refused.");
  }
  if (outcome.status === "done") step("finish", "done");
  else if (outcome.status === "failed") step("send", "failed");
  kept.clear();
  const s = change((state) => finishAction(state, id, outcome));
  return { ok: true as const, action: s.actions.find((a) => a.id === id)! };
}

/** Applies a kit step event (by name only) to an action's live steps. */
const onKitEvent = (id: string) => (name: string) => {
  const m = stepFromEvent(name);
  const p = live.get(id);
  if (!m || !p) return;
  live.set(id, m.key === "*" ? failCurrent(p) : m.state === "done" ? completeStep(p, m.key) : mark(p, m.key, m.state));
};
/** Closes the live steps once the outcome is known. */
function settle(id: string, status: string, lastKey: string) {
  const p = live.get(id);
  if (!p) return;
  if (status === "done") live.set(id, mark(p, lastKey, "done"));
  else if (status === "failed") live.set(id, failCurrent(p));
}

async function spendReview(body: Record<string, unknown>, feeWei: bigint | null = null) {
  const wallet = kitWallet();
  if (!wallet.ok) return { ok: false as const, code: "NO_WALLET", message: wallet.reason };
  const to = text(body.to, 60);
  const chain = text(body.chain, 40);
  const onArc = chain === "Arc_Testnet" && /^0x[0-9a-fA-F]{40}$/.test(to);
  const [sh, chains, blocked] = await Promise.all([
    shared(wallet.address),
    supportedChains("unifiedBalance").then(pickChains, () => []),
    onArc ? isBlocked(to as `0x${string}`) : Promise.resolve(null),
  ]);
  return reviewSpendQuote({
    to,
    amount: text(body.amount, 30),
    chain,
    chains: ["Arc_Testnet", ...chains.map((c) => c.id)],
    confirmedWei: sh?.confirmedWei ?? null,
    hourSpentWei: hourSpent(),
    blocked,
    feeWei,
  });
}

/** The USDC fees of a quote added up. null when any part is unknown, so an unknown fee is never treated as zero. */
function usdcFees(fees: { token: string; amount: string | null }[]): bigint | null {
  let total = 0n;
  for (const f of fees.filter((x) => x.token === "USDC")) {
    const wei = decimalToWei(f.amount);
    if (wei === null) return null;
    total += wei;
  }
  return total;
}

/** Step one of paying from the shared balance: check it and show the kit's fees. Nothing is sent. */
export async function spendQuote(body: Record<string, unknown>) {
  const first = await spendReview(body);
  if (!first.ok) return { ok: false as const, message: first.message };
  let fees;
  try {
    fees = await quoteSpend(first.to, first.chain, first.kit, first.delivery);
  } catch (e) {
    return { ok: false as const, message: await quoteProblem(e) };
  }
  const feeWei = usdcFees(fees);
  if (feeWei === null) return { ok: false as const, message: "The fee could not be worked out, so this payment cannot be checked. Try again." };
  // Check again now the fee is known: it comes out of the shared balance too.
  const r = await spendReview(body, feeWei);
  if (!r.ok) return { ok: false as const, message: r.message };
  const screen = await screenFor(r.to, r.wei, false);
  if (screen.decision === "block") return { ok: false as const, message: screenStop(screen, false)! };
  return { ok: true as const, id: newId(), to: r.to, chain: r.chain, amount: r.kit, wei: r.wei.toString(), fees, feeWei: feeWei.toString(), delivery: r.delivery, screen };
}

const SPEND_STEPS = [
  ["check", "Checked against your limits"],
  ["prepare", "Preparing the payment"],
  ["sign", "Signing"],
  ["attest", "Waiting for Circle to confirm"],
  ["arrive", "Arriving"],
] as const;

/** Step two: the person confirmed. The id from step one can be used once. */
export async function spendConfirm(body: Record<string, unknown>) {
  const id = validId(text(body.id, 30));
  // The fee is quoted again here, never taken from the screen.
  const q = await spendQuote(body);
  if (!q.ok) return q;
  const r = await spendReview(body, BigInt(q.feeWei));
  if (!r.ok) return { ok: false as const, message: r.message };
  const stop = screenStop(await screenFor(r.to, r.wei, true), body.reviewed);
  if (stop) return { ok: false as const, message: stop };
  const step = track(id, SPEND_STEPS);
  change((s) => beginAction(s, { id, kind: "spend", wei: r.wei, capWei: r.wei, to: r.to, chain: r.chain, now: Date.now() }));
  let outcome: ActionOutcome;
  try {
    step("check", "doing");
    await takeCapNow(r.wei);
    live.set(id, completeStep(live.get(id)!, "check"));
    const sent = await spendShared(r.to, r.chain, r.kit, r.delivery, onKitEvent(id));
    outcome = sent.status === "sent" ? { ...sent, status: "done" } : sent;
  } catch (e) {
    outcome = failedOutcome(e, "The payment was refused.");
  }
  settle(id, outcome.status, "arrive");
  kept.clear();
  const s = change((state) => finishAction(state, id, outcome));
  return { ok: true as const, action: s.actions.find((a) => a.id === id)! };
}

export async function bridgeView() {
  const wallet = kitWallet();
  return {
    address: wallet.ok ? wallet.address : null,
    walletProblem: wallet.ok ? null : wallet.reason,
    chains: await supportedChains("bridge").then(pickChains, () => []),
  };
}

async function bridgeInReview(body: Record<string, unknown>) {
  const chains = await supportedChains("bridge").then(pickChains, () => []);
  return reviewBridgeIn({ chain: text(body.chain, 40), amount: text(body.amount, 30), chains: chains.map((c) => c.id), hourSpentWei: hourSpent() });
}

/** A bridge quote, in or out of Arc. Out of Arc is a quote only. Into Arc can be confirmed when it is within the limits. */
export async function bridgeQuote(body: Record<string, unknown>) {
  const chains = await supportedChains("bridge").then(pickChains, () => []);
  const r = reviewBridgeQuote({ direction: text(body.direction, 10), chain: text(body.chain, 40), amount: text(body.amount, 30), chains: chains.map((c) => c.id) });
  if (!r.ok) return { ok: false as const, message: r.message };
  const real = r.direction === "in" ? await bridgeInReview(body) : null;
  try {
    const fees = await quoteBridge(r.from, r.to, r.kit);
    const base = { ok: true as const, direction: r.direction, from: r.from, to: r.to, amount: r.kit, fees };
    if (real?.ok) return { ...base, canSend: true as const, id: newId(), why: "" };
    return { ...base, canSend: false as const, id: null, why: real ? `This is a quote only. ${real.message}` : r.why };
  } catch (e) {
    return { ok: false as const, message: await quoteProblem(e) };
  }
}

const BRIDGE_STEPS = [
  ["check", "Checked against your limits"],
  ["approve", "Approving on the other chain"],
  ["burn", "Sending from the other chain"],
  ["attest", "Waiting for Circle to confirm"],
  ["arrive", "Arriving on Arc"],
] as const;

/** Bridges USDC into Arc. The id from the quote can be used once. A bridge that stops part-way is never re-run. */
export async function bridgeConfirm(body: Record<string, unknown>) {
  const id = validId(text(body.id, 30));
  const r = await bridgeInReview(body);
  if (!r.ok) return { ok: false as const, message: r.message };
  const step = track(id, BRIDGE_STEPS);
  change((s) => beginAction(s, { id, kind: "bridge-in", wei: r.wei, capWei: r.wei, chain: r.from, now: Date.now() }));
  let outcome: ActionOutcome;
  try {
    step("check", "doing");
    await takeCapNow(r.wei);
    live.set(id, completeStep(live.get(id)!, "check"));
    outcome = await bridgeIn(r.from, r.kit, onKitEvent(id), loanKey(id));
  } catch (e) {
    outcome = failedOutcome(e, "The bridge was refused.");
  }
  settle(id, outcome.status, "arrive");
  kept.clear();
  const s = change((state) => finishAction(state, id, outcome));
  return { ok: true as const, action: s.actions.find((a) => a.id === id)! };
}

// ---- Slice 3: earn ----------------------------------------------------------------------------------------------

const vaults = () => cached("vaults", 60_000, earnVaults);

/** Everything this wallet holds in vaults. null when the list or any one holding could not be read. */
async function vaultTotal(): Promise<bigint | null> {
  const list = await vaults().catch(() => null);
  if (!list) return null;
  const held = await Promise.all(list.map((v) => cached("pos:" + v.address, 10_000, () => earnPosition(v.address)).catch(() => null)));
  return held.every((h): h is bigint => typeof h === "bigint") ? held.reduce((t, h) => t + h, 0n) : null;
}

/** The Earn screen: the kit's vaults with what this wallet holds in each. */
export async function earnView() {
  const wallet = kitWallet();
  const list = await vaults().catch(() => null);
  const held = wallet.ok && list ? await Promise.all(list.map((v) => cached("pos:" + v.address, 10_000, () => earnPosition(v.address)).catch(() => null))) : [];
  const known = held.filter((h): h is bigint => h !== null && h !== undefined);
  return {
    address: wallet.ok ? wallet.address : null,
    walletProblem: wallet.ok ? null : wallet.reason,
    arcWei: str(wallet.ok ? await balanceOf(wallet.address) : null),
    vaults: list ? list.map((v, i) => ({ ...v, heldWei: str(held[i] ?? null) })) : null,
    /** Everything in vaults. Unknown if any vault could not be read. */
    heldWei: list && known.length === list.length ? known.reduce((t, h) => t + h, 0n).toString() : null,
    actions: store.read().actions.filter((a) => a.kind === "earn-in" || a.kind === "earn-out").slice(0, 5),
  };
}

async function earnReview(body: Record<string, unknown>, feeWei: bigint | null = null) {
  const wallet = kitWallet();
  if (!wallet.ok) return { ok: false as const, code: "NO_WALLET", message: wallet.reason };
  const direction = text(body.direction, 5) === "out" ? ("out" as const) : ("in" as const);
  const vault = text(body.vault, 60);
  // The vault must be on the kit's current list; the screen cannot supply its own.
  const list = (await vaults().catch(() => [])).map((v) => v.address);
  const balanceWei = await balanceOf(wallet.address);
  const r =
    direction === "in"
      ? reviewEarnDeposit({ vault, vaults: list, amount: text(body.amount, 30), balanceWei, hourSpentWei: hourSpent(), feeWei })
      : reviewEarnWithdraw({ vault, vaults: list, amount: text(body.amount, 30), positionWei: list.some((v) => v.toLowerCase() === vault.toLowerCase()) ? await earnPosition(vault) : null, balanceWei, feeWei });
  return r.ok ? { ...r, direction } : r;
}

/** Step one of a vault move: check it and show the kit's preview. Nothing is sent. */
export async function earnQuote(body: Record<string, unknown>) {
  const first = await earnReview(body);
  if (!first.ok) return { ok: false as const, message: first.message };
  let q;
  try {
    q = first.direction === "in" ? await quoteEarnDeposit(first.vault, first.kit) : await quoteEarnWithdraw(first.vault, first.kit);
  } catch (e) {
    return { ok: false as const, message: await quoteProblem(e) };
  }
  if (q.feeWei === null) return { ok: false as const, message: "The fee could not be worked out, so this cannot be checked. Try again." };
  // Check again now the fee is known: a high fee raises the reserve.
  const r = await earnReview(body, q.feeWei);
  if (!r.ok) return { ok: false as const, message: r.message };
  return { ok: true as const, id: newId(), direction: r.direction, vault: r.vault, amount: r.kit, wei: r.wei.toString(), fees: q.fees };
}

const EARN_STEPS = [["check", "Checked against your limits"], ["approve", "Approving"], ["send", "Moving the money"], ["finish", "Finished"]] as const;

/** Step two: the person confirmed. The id from step one can be used once. */
export async function earnConfirm(body: Record<string, unknown>) {
  const id = validId(text(body.id, 30));
  const r = await earnReview(body);
  if (!r.ok) return { ok: false as const, message: r.message };
  const step = track(id, EARN_STEPS);
  change((s) => beginAction(s, { id, kind: r.direction === "in" ? "earn-in" : "earn-out", wei: r.wei, capWei: r.direction === "in" ? r.wei : 0n, vault: r.vault, now: Date.now() }));
  let outcome: ActionOutcome;
  try {
    step("check", "doing");
    let sent;
    if (r.direction === "in") {
      await takeCapNow(r.wei);
      live.set(id, completeStep(live.get(id)!, "check"));
      sent = await earnDeposit(r.vault, r.kit, onKitEvent(id), loanKey(id));
    } else {
      // Money coming back to the wallet is not counted against the hour limit.
      live.set(id, completeStep(live.get(id)!, "check"));
      sent = await earnWithdraw(r.vault, r.kit, onKitEvent(id), loanKey(id));
    }
    outcome = sent.status === "sent" ? { ...sent, status: "done" } : sent;
  } catch (e) {
    outcome = failedOutcome(e, "The vault refused this.");
  }
  settle(id, outcome.status, "finish");
  kept.clear();
  const s = change((state) => finishAction(state, id, outcome));
  return { ok: true as const, action: s.actions.find((a) => a.id === id)! };
}

// ---- Slice 3: borrow --------------------------------------------------------------------------------------------

const markets = () => cached("markets", 60_000, borrowMarkets);
const myLoans = (address: string) => cached("loans:" + address, 10_000, () => loans(address));
/** 8-decimal units as decimal text: 959 -> "0.00000959". */
const satsText = (v: bigint) => `${v / 100_000_000n}.${(v % 100_000_000n).toString().padStart(8, "0")}`;
/** A stable key for Circle made from the action id, so the same action can never open two loans or repay twice. */
const loanKey = (id: string) => {
  const h = createHash("sha256").update("kit-app-loan:" + id).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
};
const LOAN_STEPS = [["check", "Checked against your limits"], ["approve", "Approving"], ["send", "Sending to the lending market"], ["finish", "Finished"]] as const;

/** The Borrow screen: the market, the cirBTC in the wallet, and open loans with their health. */
export async function borrowView() {
  await findLoanWallet();
  const wallet = kitWallet();
  const list = await markets().catch(() => null);
  const market = list?.[0] ?? null;
  const [cirbtc, open, arcWei] = wallet.ok
    ? await Promise.all([market ? tokenUnits(market.collateralAddress, borrowerOf(wallet.address)) : null, myLoans(borrowerOf(wallet.address)).catch(() => null), balanceOf(borrowerOf(wallet.address))])
    : [null, null, null];
  return {
    address: wallet.ok ? wallet.address : null,
    walletProblem: wallet.ok ? null : wallet.reason,
    market,
    marketsKnown: list !== null,
    loanWallet: loanWallet(),
    loanKind: loanKind(),
    keyWallet: loanKind() === "sca" ? keyWallet() : null,
    keyWalletWei: str(loanKind() === "sca" && keyWallet() ? await balanceOf(keyWallet()!) : null),
    resumable: store.read().actions.filter((a) => a.status === "checking" && !a.resumed && a.kind.startsWith("loan-") && canResumeHeld(loanKey(a.id))).map((a) => a.id),
    cirbtc: cirbtc === null ? null : satsText(cirbtc),
    arcWei: str(arcWei),
    loans: open,
    actions: store.read().actions.filter((a) => a.kind.startsWith("loan-")).slice(0, 5),
  };
}

async function loanReview(body: Record<string, unknown>) {
  const wallet = kitWallet();
  if (!wallet.ok) return { ok: false as const, message: wallet.reason };
  const list = await markets().catch(() => []);
  const market = text(body.market, 80);
  const amount = text(body.amount, 30);
  const first = reviewBorrow({ market, markets: list.map((m) => m.marketId), amount, usdcWei: null, cirbtcSats: null, lockedSats: null, signer: "key" });
  if (!first.ok) return { ok: false as const, message: first.message };
  let q;
  try {
    q = await quoteBorrow(first.market, first.kit);
  } catch (e) {
    return { ok: false as const, message: await quoteProblem(e) };
  }
  const info = list.find((m) => m.marketId === first.market)!;
  const who = borrowerOf(wallet.address);
  const [usdcWei, cirbtcSats, open] = await Promise.all([balanceOf(who), tokenUnits(info.collateralAddress, who), myLoans(who).catch(() => null)]);
  // cirBTC already locked by open loans. Unknown if the loans, or any one loan's collateral, could not be read.
  const locked = open ? open.map((l) => sats(l.collateral)) : null;
  const lockedSats = locked && locked.every((v): v is bigint => v !== null) ? locked.reduce((t, v) => t + v, 0n) : null;
  const r = reviewBorrow({ market, markets: list.map((m) => m.marketId), amount, usdcWei, cirbtcSats, lockedSats, signer: loanKind() === "sca" ? "sca" : loanKind() === "key" || signerMode() === "key" ? "key" : "circle", quote: q.quote });
  // The quote is returned even when the loan is refused, so the person can see what it would take.
  return { ok: true as const, review: r, quote: q.quote, fees: q.fees, market: first.market, kit: first.kit, wei: first.wei };
}

/** Step one of a loan: the kit's quote and whether it passes this app's rules. Nothing is sent. */
export async function loanQuote(body: Record<string, unknown>) {
  const r = await loanReview(body);
  if (!r.ok) return r;
  return {
    ok: true as const,
    id: r.review.ok ? newId() : null,
    refused: r.review.ok ? null : r.review.message,
    market: r.market,
    amount: r.kit,
    wei: r.wei.toString(),
    collateral: r.quote.collateral,
    band: r.quote.band,
    healthFactor: r.quote.healthFactor,
    ltv: r.quote.ltv,
    liquidationPrice: r.quote.liquidationPrice,
    fees: r.fees,
  };
}

async function runLoan(id: string, begin: Parameters<typeof beginAction>[1], send: () => Promise<ActionOutcome>) {
  const step = track(id, LOAN_STEPS);
  change((s) => beginAction(s, begin));
  let outcome: ActionOutcome;
  try {
    step("check", "doing");
    outcome = await send();
  } catch (e) {
    outcome = failedOutcome(e, "The lending market refused this.");
  }
  settle(id, outcome.status, "finish");
  kept.clear();
  const s = change((state) => finishAction(state, id, outcome));
  return { ok: true as const, action: s.actions.find((a) => a.id === id)! };
}

/** Step two: open the loan. Quoted and checked again on the server; the id can be used once. */
export async function loanOpen(body: Record<string, unknown>) {
  const id = validId(text(body.id, 30));
  const r = await loanReview(body);
  if (!r.ok) return r;
  if (!r.review.ok) return { ok: false as const, message: r.review.message };
  return runLoan(id, { id, kind: "loan-open", wei: r.wei, capWei: 0n, loan: r.market, now: Date.now() }, async () => {
    // Borrowed money comes into the wallet, so it is not counted against the hour limit. The loan itself is capped.
    live.set(id, completeStep(live.get(id)!, "check"));
    return await openLoan(r.market, r.kit, loanKey(id), onKitEvent(id));
  });
}

const owedList = async (address: string) =>
  (await myLoans(address).catch(() => [])).map((l) => ({ loanId: l.loanId, owedWei: decimalToWei(l.owed) }));

async function repayReview(body: Record<string, unknown>) {
  const wallet = kitWallet();
  if (!wallet.ok) return { ok: false as const, code: "NO_WALLET", message: wallet.reason };
  return reviewRepay({ loanId: text(body.loanId, 80), loans: await owedList(borrowerOf(wallet.address)), amount: text(body.amount, 30), balanceWei: await balanceOf(borrowerOf(wallet.address)), hourSpentWei: hourSpent() });
}

export async function loanRepayCheck(body: Record<string, unknown>) {
  const r = await repayReview(body);
  if (!r.ok) return { ok: false as const, message: r.message };
  try {
    return { ok: true as const, id: newId(), loanId: r.loanId, amount: r.kit, wei: r.wei.toString(), fees: await quoteRepay(r.loanId, r.kit) };
  } catch (e) {
    return { ok: false as const, message: await quoteProblem(e) };
  }
}

export async function loanRepay(body: Record<string, unknown>) {
  const id = validId(text(body.id, 30));
  const r = await repayReview(body);
  if (!r.ok) return { ok: false as const, message: r.message };
  return runLoan(id, { id, kind: "loan-repay", wei: r.wei, capWei: r.wei, loan: r.loanId, now: Date.now() }, async () => {
    await takeCapNow(r.wei);
    live.set(id, completeStep(live.get(id)!, "check"));
    return await repayLoan(r.loanId, r.kit, loanKey(id), onKitEvent(id));
  });
}

async function closeReview(body: Record<string, unknown>) {
  const wallet = kitWallet();
  if (!wallet.ok) return { ok: false as const, message: wallet.reason };
  const loanId = text(body.loanId, 80);
  const list = await owedList(borrowerOf(wallet.address));
  if (!list.some((l) => l.loanId === loanId)) return { ok: false as const, message: "That is not one of your loans." };
  let q;
  try {
    q = await quoteClose(loanId);
  } catch (e) {
    return { ok: false as const, message: await quoteProblem(e) };
  }
  const r = reviewClose({ loanId, loans: list, repaymentWei: q.repaymentWei, balanceWei: await balanceOf(borrowerOf(wallet.address)), hourSpentWei: hourSpent() });
  return r.ok ? { ok: true as const, loanId: r.loanId, wei: r.wei, fees: q.fees } : { ok: false as const, message: r.message };
}

export async function loanCloseCheck(body: Record<string, unknown>) {
  const r = await closeReview(body);
  return r.ok ? { ok: true as const, id: newId(), loanId: r.loanId, wei: r.wei.toString(), fees: r.fees } : r;
}

export async function loanClose(body: Record<string, unknown>) {
  const id = validId(text(body.id, 30));
  const r = await closeReview(body);
  if (!r.ok) return r;
  return runLoan(id, { id, kind: "loan-close", wei: r.wei, capWei: r.wei, loan: r.loanId, now: Date.now() }, async () => {
    await takeCapNow(r.wei);
    live.set(id, completeStep(live.get(id)!, "check"));
    return await closeLoan(r.loanId, loanKey(id), onKitEvent(id));
  });
}

// ---- Later additions ----------------------------------------------------------------------------------------------

const SIMPLE_STEPS = [["check", "Checked against your limits"], ["send", "Sending"], ["finish", "Finished"]] as const;
const sentToDone = (o: { status: string }): ActionOutcome => (o.status === "sent" ? ({ ...o, status: "done" } as ActionOutcome) : (o as ActionOutcome));

/** Saves the action, runs it once, records the outcome. `send` reserves the hour limit itself when the action is capped. */
async function runSimple(id: string, begin: Parameters<typeof beginAction>[1], steps: readonly (readonly [string, string])[], send: () => Promise<ActionOutcome>) {
  const step = track(id, steps);
  change((s) => beginAction(s, begin));
  let outcome: ActionOutcome;
  try {
    step("check", "doing");
    outcome = await send();
  } catch (e) {
    outcome = failedOutcome(e, "This was refused.");
  }
  settle(id, outcome.status, steps[steps.length - 1]![0]);
  kept.clear();
  const s = change((state) => finishAction(state, id, outcome));
  return { ok: true as const, action: s.actions.find((a) => a.id === id)! };
}
const checked = (id: string) => live.set(id, completeStep(live.get(id)!, "check"));
const onChains = () => cached("walletOn", 60_000, walletOn);

// Selling cirBTC for USDC.
async function sellReview(body: Record<string, unknown>) {
  const wallet = kitWallet();
  if (!wallet.ok) return { ok: false as const, message: wallet.reason };
  const amount = text(body.amount, 30);
  const want = sats(amount);
  if (want === null || want <= 0n) return { ok: false as const, message: "Enter an amount of cirBTC, with at most 8 decimals." };
  const market = (await markets().catch(() => []))[0];
  if (!market) return { ok: false as const, message: "The cirBTC token could not be looked up just now. Try again." };
  let q;
  try {
    q = await quoteSwap("CIRBTC", "USDC", satsText(want), DEFAULT_SLIPPAGE_BPS);
  } catch (e) {
    return { ok: false as const, message: await quoteProblem(e) };
  }
  const [cirbtcSats, usdcWei] = await Promise.all([tokenUnits(market.collateralAddress, wallet.address), balanceOf(wallet.address)]);
  const r = reviewSellCirbtc({ amount, cirbtcSats, usdcWei, hourSpentWei: hourSpent(), quotedOutWei: decimalToWei(q.estimatedOut), priceValueWei: null });
  return r.ok ? { ok: true as const, r, q } : { ok: false as const, message: r.message };
}

export async function sellQuote(body: Record<string, unknown>) {
  const v = await sellReview(body);
  if (!v.ok) return v;
  return { ok: true as const, id: newId(), amount: v.r.kit, estimatedOut: v.q.estimatedOut, minOut: v.q.minOut, fees: v.q.fees, provider: v.q.provider };
}

export async function sellConfirm(body: Record<string, unknown>) {
  const id = validId(text(body.id, 30));
  const v = await sellReview(body);
  if (!v.ok) return v;
  // Stored at 18 decimals like every other amount: one cirBTC unit (8 decimals) is 10^10 wei.
  return runSimple(id, { id, kind: "swap", wei: v.r.sats * 10n ** 10n, capWei: v.r.capWei, tokenIn: "CIRBTC", tokenOut: "USDC", slippageBps: DEFAULT_SLIPPAGE_BPS, now: Date.now() }, SIMPLE_STEPS, async () => {
    await takeCapNow(v.r.capWei);
    checked(id);
    // "true" marks it as not retryable: selling cirBTC never offers the wider-price retry.
    return await swapTokens("CIRBTC", "USDC", v.r.kit, DEFAULT_SLIPPAGE_BPS, true);
  });
}

// Bridging out of Arc, to this wallet's own address on a chain where the wallet exists.
const BRIDGE_OUT_STEPS = [
  ["check", "Checked against your limits"],
  ["approve", "Approving on Arc"],
  ["burn", "Sending from Arc"],
  ["attest", "Waiting for Circle to confirm"],
  ["arrive", "Arriving on the other chain"],
] as const;
async function bridgeOutReview(body: Record<string, unknown>) {
  const wallet = kitWallet();
  if (!wallet.ok) return { ok: false as const, code: "NO_WALLET", message: wallet.reason };
  const walletOnChains = await onChains().catch(() => [] as string[]);
  return reviewBridgeOut({ chain: text(body.chain, 40), walletOn: walletOnChains, amount: text(body.amount, 30), balanceWei: await balanceOf(wallet.address), hourSpentWei: hourSpent() });
}

export async function outQuote(body: Record<string, unknown>) {
  const r = await bridgeOutReview(body);
  if (!r.ok) return { ok: false as const, message: r.message };
  try {
    return { ok: true as const, id: newId(), to: r.to, amount: r.kit, wei: r.wei.toString(), fees: await quoteBridge("Arc_Testnet", r.to, r.kit) };
  } catch (e) {
    return { ok: false as const, message: await quoteProblem(e) };
  }
}

export async function outConfirm(body: Record<string, unknown>) {
  const id = validId(text(body.id, 30));
  const r = await bridgeOutReview(body);
  if (!r.ok) return { ok: false as const, message: r.message };
  return runSimple(id, { id, kind: "bridge-out", wei: r.wei, capWei: r.wei, chain: r.to, now: Date.now() }, BRIDGE_OUT_STEPS, async () => {
    await takeCapNow(r.wei);
    checked(id);
    return await bridgeOut(r.to, r.kit, onKitEvent(id), loanKey(id));
  });
}

// Money from this wallet on another chain: a fast deposit into the shared balance, or into an Arc vault.
async function fromChainReview(body: Record<string, unknown>) {
  const walletOnChains = await onChains().catch(() => [] as string[]);
  return reviewBridgeIn({ chain: text(body.chain, 40), amount: text(body.amount, 30), chains: walletOnChains.filter((c) => c !== "Arc_Testnet"), hourSpentWei: hourSpent() });
}

export async function moreView() {
  const wallet = kitWallet();
  const [walletOnChains, list, sh] = await Promise.all([onChains().catch(() => null), vaults().catch(() => null), wallet.ok ? shared(wallet.address) : null]);
  return {
    address: wallet.ok ? wallet.address : null,
    walletProblem: wallet.ok ? null : wallet.reason,
    otherChains: walletOnChains ? walletOnChains.filter((c) => c !== "Arc_Testnet") : null,
    vaults: list,
    sharedWei: str(sh?.confirmedWei ?? null),
    swapFeeOn: swapFeeOn(),
    // Half-done bridges and vault moves the kit says can be picked up again. Kept in memory only, so a restart clears it.
    resumable: store
      .read()
      .actions.filter((a) => a.status === "checking" && !a.resumed && ((a.kind === "swap" && a.tradeId) || (!a.kind.startsWith("loan-") && canResumeHeld(loanKey(a.id)))))
      .map((a) => ({ id: a.id, kind: a.kind === "swap" ? "fx-trade" : a.kind, wei: a.wei })),
    actions: await Promise.all(
      store
        .read()
        .actions.filter((a) => ["deposit-from", "deposit-for", "earn-from", "rewards", "delegate", "recovery", "bridge-out"].includes(a.kind))
        .slice(0, 8)
        .map(async (a) => {
          // A vault deposit from another chain is recorded as on its way; ask Circle where it has got to (read-only).
          const ref = a.kind === "earn-from" && a.status === "checking" ? /reference: ([A-Za-z0-9-]{8,80})/.exec(a.reason ?? "")?.[1] : undefined;
          return ref ? { ...a, liveStatus: await cached("xstatus:" + ref, 20_000, () => crossChainStatus(ref)).catch(() => null) } : a;
        }),
    ),
  };
}

export async function depositFromQuote(body: Record<string, unknown>) {
  const r = await fromChainReview(body);
  if (!r.ok) return { ok: false as const, message: r.message };
  try {
    return { ok: true as const, id: newId(), chain: r.from, amount: r.kit, wei: r.wei.toString(), fees: await quoteDepositFrom(r.from, r.kit) };
  } catch (e) {
    return { ok: false as const, message: await quoteProblem(e) };
  }
}

export async function depositFromConfirm(body: Record<string, unknown>) {
  const id = validId(text(body.id, 30));
  const r = await fromChainReview(body);
  if (!r.ok) return { ok: false as const, message: r.message };
  return runSimple(id, { id, kind: "deposit-from", wei: r.wei, capWei: r.wei, chain: r.from, now: Date.now() }, DEPOSIT_STEPS, async () => {
    await takeCapNow(r.wei);
    checked(id);
    return sentToDone(await depositFromChain(r.from, r.kit, onKitEvent(id)));
  });
}

/** Starts a vault deposit from another chain. It is recorded as on its way: only a later status check says more. */
export async function earnFromConfirm(body: Record<string, unknown>) {
  const id = validId(text(body.id, 30));
  const r = await fromChainReview(body);
  if (!r.ok) return { ok: false as const, message: r.message };
  const vault = (await vaults().catch(() => [])).find((v) => v.address.toLowerCase() === text(body.vault, 60).toLowerCase());
  if (!vault) return { ok: false as const, message: "Pick a vault from the list." };
  return runSimple(id, { id, kind: "earn-from", wei: r.wei, capWei: r.wei, chain: r.from, vault: vault.address, now: Date.now() }, SIMPLE_STEPS, async () => {
    await takeCapNow(r.wei);
    checked(id);
    // The fee Circle may take for the fast route is capped at a tenth of the amount.
    const started = await earnDepositFrom(r.from, vault.address, r.kit, maxFeeFor(r.wei));
    return { status: "checking", reason: "On its way from " + r.from.replaceAll("_", " ") + ". Circle's reference: " + started.execId + " (" + started.status + ")." };
  });
}

export async function earnFromStatus(body: Record<string, unknown>) {
  const execId = text(body.execId, 80);
  if (!/^[A-Za-z0-9-]{8,80}$/.test(execId)) return { ok: false as const, message: "That reference is not valid." };
  try {
    return { ok: true as const, status: await crossChainStatus(execId) };
  } catch (e) {
    return { ok: false as const, message: await quoteProblem(e) };
  }
}

// Putting money into another account's shared balance: a pay-out, with the pay-out checks.
async function depositForReview(body: Record<string, unknown>) {
  const { review: r } = await review(text(body.to, 60), text(body.amount, 30));
  return r;
}

export async function depositForQuote(body: Record<string, unknown>) {
  const r = await depositForReview(body);
  if (!r.ok) return { ok: false as const, message: r.message };
  const screen = await screenFor(r.to, r.wei, false);
  if (screen.decision === "block") return { ok: false as const, message: screenStop(screen, false)! };
  return { ok: true as const, id: newId(), to: r.to, amount: r.kit, wei: r.wei.toString(), screen };
}

export async function depositForConfirm(body: Record<string, unknown>) {
  const id = validId(text(body.id, 30));
  const r = await depositForReview(body);
  if (!r.ok) return { ok: false as const, message: r.message };
  const stop = screenStop(await screenFor(r.to, r.wei, true), body.reviewed);
  if (stop) return { ok: false as const, message: stop };
  return runSimple(id, { id, kind: "deposit-for", wei: r.wei, capWei: r.wei, to: r.to, now: Date.now() }, SIMPLE_STEPS, async () => {
    await takeCapNow(r.wei);
    checked(id);
    return sentToDone(await depositForAccount(r.to, r.kit));
  });
}

// Vault rewards.
async function knownVault(body: Record<string, unknown>) {
  return (await vaults().catch(() => [])).find((v) => v.address.toLowerCase() === text(body.vault, 60).toLowerCase()) ?? null;
}

export async function rewardsView(body: Record<string, unknown>) {
  const vault = await knownVault(body);
  if (!vault) return { ok: false as const, message: "Pick a vault from the list." };
  try {
    return { ok: true as const, vault: vault.address, rewards: await vaultRewards(vault.address), id: newId() };
  } catch (e) {
    return { ok: false as const, message: await quoteProblem(e) };
  }
}

export async function rewardsClaim(body: Record<string, unknown>) {
  const id = validId(text(body.id, 30));
  const vault = await knownVault(body);
  if (!vault) return { ok: false as const, message: "Pick a vault from the list." };
  return runSimple(id, { id, kind: "rewards", wei: 0n, capWei: 0n, vault: vault.address, now: Date.now() }, SIMPLE_STEPS, async () => {
    // Rewards are money coming in, so nothing is reserved against the hour limit.
    checked(id);
    const r = await claimVaultRewards(vault.address);
    return r === "none" ? { status: "failed", reason: "There are no rewards to collect in this vault yet." } : sentToDone(r);
  });
}

// Delegates: other addresses allowed to spend from the shared balance.
async function delegateReview(body: Record<string, unknown>) {
  const wallet = kitWallet();
  if (!wallet.ok) return { ok: false as const, code: "NO_WALLET", message: wallet.reason };
  return reviewDelegate({ address: text(body.address, 60), self: wallet.address });
}

export async function delegateCheck(body: Record<string, unknown>) {
  const r = await delegateReview(body);
  if (!r.ok) return { ok: false as const, message: r.message };
  try {
    return { ok: true as const, id: newId(), address: r.address, status: await delegateStatus(r.address) };
  } catch (e) {
    return { ok: false as const, message: await quoteProblem(e) };
  }
}

export async function delegateSet(body: Record<string, unknown>) {
  const id = validId(text(body.id, 30));
  const r = await delegateReview(body);
  if (!r.ok) return { ok: false as const, message: r.message };
  const allow = body.allow === true;
  return runSimple(id, { id, kind: "delegate", wei: 0n, capWei: 0n, to: r.address, now: Date.now() }, SIMPLE_STEPS, async () => {
    checked(id);
    return sentToDone(await setDelegate(r.address, allow));
  });
}

// The 7-day recovery withdrawal from the shared balance.
export async function recoveryBegin(body: Record<string, unknown>) {
  const id = validId(text(body.id, 30));
  const wallet = kitWallet();
  if (!wallet.ok) return { ok: false as const, message: wallet.reason };
  const r = reviewRecoveryStart({ amount: text(body.amount, 30), confirmedWei: (await shared(wallet.address))?.confirmedWei ?? null });
  if (!r.ok) return { ok: false as const, message: r.message };
  return runSimple(id, { id, kind: "recovery", wei: r.wei, capWei: 0n, now: Date.now() }, SIMPLE_STEPS, async () => {
    // This brings the wallet's own money back, so it is not counted against the hour limit.
    checked(id);
    return sentToDone(await recoveryStart(r.kit));
  });
}

export async function recoveryCollect(body: Record<string, unknown>) {
  const id = validId(text(body.id, 30));
  return runSimple(id, { id, kind: "recovery", wei: 0n, capWei: 0n, now: Date.now() }, SIMPLE_STEPS, async () => {
    checked(id);
    return sentToDone(await recoveryFinish());
  });
}

export async function newActionId() {
  return { ok: true as const, id: newId() };
}

// ---- The loan wallet and the loan extras ----------------------------------------------------------------------------

/** Who borrows: the loan wallet when there is one, else the main wallet. */
function borrowerOf<T extends string>(main: T) {
  return loanWallet() ?? main;
}
const noLoanWallet = { ok: false as const, message: "No loan wallet has been created yet." };

/** Moves USDC from the main wallet to the loan wallet. A pay-out to a fixed address: the app's own loan wallet. */
async function fundReview(body: Record<string, unknown>) {
  const to = loanWallet();
  if (!to) return noLoanWallet;
  const { review: r } = await review(to, text(body.amount, 30));
  return r.ok ? r : { ok: false as const, message: r.message };
}
export async function loanFundCheck(body: Record<string, unknown>) {
  const r = await fundReview(body);
  return r.ok ? { ok: true as const, id: newId(), wei: r.wei.toString() } : r;
}
export async function loanFund(body: Record<string, unknown>) {
  const id = validId(text(body.id, 30));
  const r = await fundReview(body);
  if (!r.ok) return r;
  return runSimple(id, { id, kind: "loan-fund", wei: r.wei, capWei: r.wei, to: r.to, now: Date.now() }, SIMPLE_STEPS, async () => {
    await takeCapNow(r.wei);
    checked(id);
    return sentToDone(await sendPayout(r.to, r.kit, "main"));
  });
}

/** Sends USDC from the loan wallet back to the main wallet. Capped like every other send. */
async function sweepReview(body: Record<string, unknown>) {
  const fromKey = text(body.from, 5) === "key";
  const from = fromKey ? keyWallet() : loanWallet();
  const main = kitWallet();
  if (!from) return noLoanWallet;
  if (!main.ok) return { ok: false as const, message: main.reason };
  const r = reviewPayout({ to: main.address, amount: text(body.amount, 30), self: from, balanceWei: await balanceOf(from), hourSpentWei: hourSpent(), blocked: await isBlocked(main.address) });
  return r.ok ? { ...r, who: fromKey ? ("key" as const) : ("loan" as const) } : { ok: false as const, message: r.message };
}
export async function loanSweepCheck(body: Record<string, unknown>) {
  const r = await sweepReview(body);
  return r.ok ? { ok: true as const, id: newId(), wei: r.wei.toString() } : r;
}
export async function loanSweep(body: Record<string, unknown>) {
  const id = validId(text(body.id, 30));
  const r = await sweepReview(body);
  if (!r.ok) return r;
  return runSimple(id, { id, kind: "loan-sweep", wei: r.wei, capWei: r.wei, to: r.to, now: Date.now() }, SIMPLE_STEPS, async () => {
    await takeCapNow(r.wei);
    checked(id);
    return sentToDone(await sendPayout(r.to, r.kit, r.who));
  });
}

/** The loan wallet buys cirBTC with its own USDC, to back a loan. Capped like every swap. */
async function buyReview(body: Record<string, unknown>) {
  const who = loanWallet();
  if (!who) return noLoanWallet;
  const r = reviewSwap({ tokenIn: "USDC", tokenOut: "CIRBTC", amount: text(body.amount, 30), usdcWei: await balanceOf(who), eurcWei: 0n, hourSpentWei: hourSpent(), eurcUsd: null, slippageBps: DEFAULT_SLIPPAGE_BPS });
  return r.ok ? r : { ok: false as const, message: r.message };
}
export async function loanBuyCheck(body: Record<string, unknown>) {
  const r = await buyReview(body);
  if (!r.ok) return r;
  try {
    const q = await quoteSwap("USDC", "CIRBTC", r.kit, r.slippageBps, "loan");
    return { ok: true as const, id: newId(), wei: r.wei.toString(), estimatedOut: q.estimatedOut, minOut: q.minOut, fees: q.fees };
  } catch (e) {
    return { ok: false as const, message: await quoteProblem(e) };
  }
}
export async function loanBuy(body: Record<string, unknown>) {
  const id = validId(text(body.id, 30));
  const r = await buyReview(body);
  if (!r.ok) return r;
  return runSimple(id, { id, kind: "loan-buy", wei: r.wei, capWei: r.capWei, tokenIn: "USDC", tokenOut: "CIRBTC", now: Date.now() }, SIMPLE_STEPS, async () => {
    await takeCapNow(r.capWei);
    checked(id);
    return await swapTokens("USDC", "CIRBTC", r.kit, r.slippageBps, true, "loan");
  });
}

/** What the three loan extras need to know about the borrower. */
async function loanFacts() {
  const wallet = kitWallet();
  if (!wallet.ok) return null;
  const who = borrowerOf(wallet.address);
  const market = (await markets().catch(() => []))[0];
  const [open, usdcWei, cirbtcSats] = await Promise.all([myLoans(who).catch(() => null), balanceOf(who), market ? tokenUnits(market.collateralAddress, who) : null]);
  const list = (open ?? []).map((l) => ({ loanId: l.loanId, owedWei: decimalToWei(l.owed), collateralSats: sats(l.collateral) }));
  const lockedSats = open && list.every((l) => l.collateralSats !== null) ? list.reduce((t, l) => t + l.collateralSats!, 0n) : null;
  return { list, usdcWei, cirbtcSats, lockedSats };
}
const loanId = (body: Record<string, unknown>) => text(body.loanId, 80);
const quoteRows = (q: { collateral: string; band: string; healthFactor: number | null; ltv: number | null; liquidationPrice: string | null }) => ({
  band: q.band,
  healthFactor: q.healthFactor,
  ltv: q.ltv,
  liquidationPrice: q.liquidationPrice,
});

async function moreReview(body: Record<string, unknown>) {
  const f = await loanFacts();
  if (!f) return { ok: false as const, message: "No wallet is set up." };
  const first = reviewBorrowMore({ loanId: loanId(body), loans: f.list, amount: text(body.amount, 30), usdcWei: f.usdcWei, lockedSats: f.lockedSats });
  if (!first.ok) return { ok: false as const, message: first.message };
  let q;
  try {
    q = await quoteBorrowMore(first.loanId, first.kit);
  } catch (e) {
    return { ok: false as const, message: await quoteProblem(e) };
  }
  const r = reviewBorrowMore({ loanId: loanId(body), loans: f.list, amount: text(body.amount, 30), usdcWei: f.usdcWei, lockedSats: f.lockedSats, quote: q.quote });
  return r.ok ? { ok: true as const, r, q } : { ok: false as const, message: r.message };
}
export async function loanMoreCheck(body: Record<string, unknown>) {
  const v = await moreReview(body);
  return v.ok ? { ok: true as const, id: newId(), wei: v.r.wei.toString(), fees: v.q.fees, ...quoteRows(v.q.quote) } : v;
}
export async function loanMore(body: Record<string, unknown>) {
  const id = validId(text(body.id, 30));
  const v = await moreReview(body);
  if (!v.ok) return v;
  return runSimple(id, { id, kind: "loan-more", wei: v.r.wei, capWei: 0n, loan: v.r.loanId, now: Date.now() }, LOAN_STEPS, async () => {
    // Borrowed money comes in, so it is not counted against the hour limit. The whole loan stays at 1 USDC or less.
    checked(id);
    return await borrowMore(v.r.loanId, v.r.kit, loanKey(id), onKitEvent(id));
  });
}

async function addReview(body: Record<string, unknown>) {
  const f = await loanFacts();
  if (!f) return { ok: false as const, message: "No wallet is set up." };
  const r = reviewAddCollateral({ loanId: loanId(body), loans: f.list, amount: text(body.amount, 30), cirbtcSats: f.cirbtcSats, lockedSats: f.lockedSats, usdcWei: f.usdcWei });
  return r.ok ? r : { ok: false as const, message: r.message };
}
export async function loanAddCheck(body: Record<string, unknown>) {
  const r = await addReview(body);
  if (!r.ok) return r;
  try {
    const q = await quoteAddCollateral(r.loanId, r.kit);
    return { ok: true as const, id: newId(), amount: r.kit, fees: q.fees, ...quoteRows(q.quote) };
  } catch (e) {
    return { ok: false as const, message: await quoteProblem(e) };
  }
}
export async function loanAdd(body: Record<string, unknown>) {
  const id = validId(text(body.id, 30));
  const r = await addReview(body);
  if (!r.ok) return r;
  return runSimple(id, { id, kind: "loan-add", wei: r.sats * 10n ** 10n, capWei: 0n, loan: r.loanId, now: Date.now() }, LOAN_STEPS, async () => {
    // No USDC leaves: the cirBTC limits are what bound this.
    checked(id);
    return await addCollateral(r.loanId, r.kit, loanKey(id), onKitEvent(id));
  });
}

async function takeReview(body: Record<string, unknown>) {
  const f = await loanFacts();
  if (!f) return { ok: false as const, message: "No wallet is set up." };
  const input = { loanId: loanId(body), loans: f.list, amount: text(body.amount, 30), balanceWei: f.usdcWei, hourSpentWei: hourSpent() };
  const first = reviewWithdrawCollateral(input);
  if (!first.ok) return { ok: false as const, message: first.message };
  let q;
  try {
    q = await quoteTakeCollateral(first.loanId, first.kit);
  } catch (e) {
    return { ok: false as const, message: await quoteProblem(e) };
  }
  const r = reviewWithdrawCollateral({ ...input, quote: { band: q.quote.band, repaymentWei: decimalToWei(q.repayment), feeWei: q.quote.feeWei } });
  return r.ok ? { ok: true as const, r, q } : { ok: false as const, message: r.message };
}
export async function loanTakeCheck(body: Record<string, unknown>) {
  const v = await takeReview(body);
  return v.ok ? { ok: true as const, id: newId(), amount: v.r.kit, wei: v.r.capWei.toString(), fees: v.q.fees, ...quoteRows(v.q.quote) } : v;
}
export async function loanTake(body: Record<string, unknown>) {
  const id = validId(text(body.id, 30));
  const v = await takeReview(body);
  if (!v.ok) return v;
  return runSimple(id, { id, kind: "loan-take", wei: v.r.sats * 10n ** 10n, capWei: v.r.capWei, loan: v.r.loanId, now: Date.now() }, LOAN_STEPS, async () => {
    // Any repayment the kit bundles in is outgoing money, so it is reserved against the hour limit.
    await takeCapNow(v.r.capWei);
    checked(id);
    return await takeCollateral(v.r.loanId, v.r.kit, loanKey(id), onKitEvent(id));
  });
}

/** Picks a half-done loan action up again with the kit. By hand, once, and only when the kit left something to resume. */
export async function loanResume(body: Record<string, unknown>) {
  const id = validId(text(body.id, 30));
  if (!canResumeHeld(loanKey(id))) return { ok: false as const, message: "There is nothing left to resume for this action. Check your wallet instead." };
  track(id, store.read().actions.find((a) => a.id === id)?.kind.startsWith("loan-") ? LOAN_STEPS : SIMPLE_STEPS);
  change((s) => resumeAction(s, id, Date.now()));
  let outcome: ActionOutcome;
  try {
    outcome = sentToDone(await resumeHeld(loanKey(id)));
  } catch (e) {
    outcome = { status: "checking", reason: e instanceof Error ? e.message.slice(0, 200) : "The resume did not give a clear answer." };
  }
  settle(id, outcome.status, "finish");
  kept.clear();
  const s = change((state) => finishAction(state, id, outcome));
  return { ok: true as const, action: s.actions.find((a) => a.id === id)! };
}

// ---- Slice 4: books that move money -------------------------------------------------------------------------------

const weiToAmount = (wei: bigint) => {
  const micro = wei / 10n ** 12n;
  return (micro / 1_000_000n).toString() + "." + (micro % 1_000_000n).toString().padStart(6, "0");
};
const isoDay = () => new Date().toISOString().slice(0, 10);

/** Makes a payment request for what an invoice still owes, and remembers which invoice it is for. */
export async function invoiceLink(body: Record<string, unknown>) {
  const wallet = kitWallet();
  if (!wallet.ok) return { ok: false as const, message: wallet.reason };
  const invoiceId = text(body.id, 40);
  const { books, links } = await booksRead();
  const why = invoicePayable(books, invoiceId);
  if (why) return { ok: false as const, message: why };
  const existing = Object.entries(links).find(([requestId, inv]) => inv === invoiceId && store.read().requests.some((r) => r.id === requestId && r.status === "open"));
  if (existing) return { ok: true as const, requestId: existing[0] };
  const inv = books.sales.find((s) => s.id === invoiceId)!;
  const owed = BigInt(inv.total) - BigInt(inv.paid) - BigInt(inv.credited ?? "0");
  if (owed > 10n ** 18n) return { ok: false as const, message: inv.number + " owes more than 1 USDC, the most one payment request can ask for on testnet." };
  const made = await createRequest({ amount: weiToAmount(owed), note: inv.number });
  await linkInvoice(made.id, invoiceId);
  return { ok: true as const, requestId: made.id };
}

async function billReview(body: Record<string, unknown>) {
  const { books } = await booksRead();
  const c = billPayable(books, text(body.billId, 40));
  if (!c.ok) return { ok: false as const, message: c.message };
  const held = billHeld((await booksRead()).holds ?? {}, store.read().actions, c.id);
  if (held) return { ok: false as const, message: held };
  // A bill payment is a pay-out: the same address, balance, limit and blocklist checks apply.
  const { review: r } = await review(c.to, c.kit);
  if (!r.ok) return { ok: false as const, message: r.message };
  return { ok: true as const, bill: c };
}

export async function billPayCheck(body: Record<string, unknown>) {
  const v = await billReview(body);
  if (!v.ok) return v;
  const screen = await screenFor(v.bill.to, v.bill.wei, false);
  if (screen.decision === "block") return { ok: false as const, message: screenStop(screen, false)! };
  const feeWei = await estimatePayout(v.bill.to, v.bill.kit).then((f) => f.feeWei, () => null);
  return { ok: true as const, id: newId(), billId: v.bill.id, number: v.bill.number, to: v.bill.to, wei: v.bill.wei.toString(), feeWei, screen };
}

export async function billPay(body: Record<string, unknown>) {
  const id = validId(text(body.id, 30));
  const v = await billReview(body);
  if (!v.ok) return v;
  const bill = v.bill;
  const stop = screenStop(await screenFor(bill.to, bill.wei, true), body.reviewed);
  if (stop) return { ok: false as const, message: stop };
  return runSimple(id, { id, kind: "bill-pay", wei: bill.wei, capWei: bill.wei, to: bill.to, now: Date.now() }, SIMPLE_STEPS, async () => {
    // Held before anything is sent, and freed only on a clear answer, so an unclear payment is never sent twice.
    await holdBills([bill.id], id);
    await takeCapNow(bill.wei);
    checked(id);
    const sent = await sendPayout(bill.to, bill.kit, "main");
    // The bill is marked paid only when the payment is known to have gone out.
    if (sent.status === "sent") await booksChange((b) => payBill(b, bill.id, sent.txHash, isoDay()));
    if (sent.status !== "checking") await freeBills([bill.id]);
    return sentToDone(sent);
  });
}

async function batchReview(body: Record<string, unknown>) {
  const ids = Array.isArray(body.billIds) ? body.billIds.map((x) => text(x, 40)).slice(0, 20) : [];
  const { books } = await booksRead();
  const r = reviewBatch(books, ids);
  if (!r.ok) return { ok: false as const, message: r.message };
  const holds = (await booksRead()).holds ?? {};
  for (const p of r.payments) {
    const held = billHeld(holds, store.read().actions, p.id);
    if (held) return { ok: false as const, message: p.number + ": " + held };
  }
  for (const p of r.payments) {
    const { review: one } = await review(p.to, p.kit);
    if (!one.ok) return { ok: false as const, message: p.number + ": " + one.message };
    // In a batch every payee must pass screening outright; one that needs a second look is paid on its own.
    const screen = await screenFor(p.to, p.wei, false);
    if (screen.decision !== "allow") return { ok: false as const, message: p.number + " cannot go in a batch. Pay it on its own. " + screen.reasons.join(" ") };
  }
  return { ok: true as const, batch: r };
}

export async function batchCheck(body: Record<string, unknown>) {
  const v = await batchReview(body);
  if (!v.ok) return v;
  return { ok: true as const, id: newId(), wei: v.batch.totalWei.toString(), count: v.batch.payments.length, bills: v.batch.payments.map((p) => ({ number: p.number, to: p.to, wei: p.wei.toString() })) };
}

/**
 * Pays several bills as ONE action and ONE Arc transaction (Arc's batch contract): one confirmation, one
 * reservation against the hour limit for the total (at most 1 USDC). Either every bill is paid or none is.
 */
export async function batchPay(body: Record<string, unknown>) {
  const id = validId(text(body.id, 30));
  const v = await batchReview(body);
  if (!v.ok) return v;
  const { totalWei, payments } = v.batch;
  return runSimple(id, { id, kind: "bill-batch", wei: totalWei, capWei: totalWei, now: Date.now() }, SIMPLE_STEPS, async () => {
    // A trial run first, without sending: if the network would refuse the batch, nothing is signed or reserved.
    const wallet = kitWallet();
    if (!wallet.ok) return { status: "failed", reason: wallet.reason };
    const call = batchCall(payments);
    const why = await wouldFail(wallet.address, call.to, call.data);
    if (why) return { status: "failed", reason: "The network would refuse this batch, so nothing was sent. " + why };
    for (const p of payments) await screenFor(p.to, p.wei, true);
    await holdBills(payments.map((p) => p.id), id);
    await takeCapNow(totalWei);
    checked(id);
    const sent = await batchSend(payments, loanKey(id));
    // The bills are marked paid only when the one transaction is known to have gone through. All or none.
    if (sent.status === "sent") await booksChange((b) => payments.forEach((p) => payBill(b, p.id, sent.txHash, isoDay())));
    if (sent.status !== "checking") await freeBills(payments.map((p) => p.id));
    return sentToDone(sent);
  });
}

// Refunds: money back to the wallet that paid an invoice. The recipient is read from the payment, never typed in.
async function refundReview(body: Record<string, unknown>) {
  const invoiceId = text(body.invoiceId, 40);
  const { books, links } = await booksRead();
  const can = refundable(books, invoiceId);
  if (!can.ok) return { ok: false as const, message: can.message };
  const requestIds = Object.entries(links).filter(([, inv]) => inv === invoiceId).map(([requestId]) => requestId);
  const got = store.read().received.find((x) => x.requestId !== null && requestIds.includes(x.requestId));
  if (!got) return { ok: false as const, message: "The wallet that paid " + can.number + " is not known, so a refund cannot be sent from here." };
  const { review: r } = await review(got.from, text(body.amount, 30));
  if (!r.ok) return { ok: false as const, message: r.message };
  if (r.wei > can.maxWei) return { ok: false as const, message: "A refund cannot be more than the customer paid and has not had back: " + weiToAmount(can.maxWei) + " USDC." };
  return { ok: true as const, invoiceId, number: can.number, to: r.to, kit: r.kit, wei: r.wei };
}

export async function refundCheck(body: Record<string, unknown>) {
  const v = await refundReview(body);
  if (!v.ok) return v;
  const screen = await screenFor(v.to, v.wei, false);
  if (screen.decision === "block") return { ok: false as const, message: screenStop(screen, false)! };
  const feeWei = await estimatePayout(v.to, v.kit).then((f) => f.feeWei, () => null);
  return { ok: true as const, id: newId(), number: v.number, to: v.to, wei: v.wei.toString(), feeWei, screen };
}

export async function refundPay(body: Record<string, unknown>) {
  const id = validId(text(body.id, 30));
  const v = await refundReview(body);
  if (!v.ok) return v;
  const stop = screenStop(await screenFor(v.to, v.wei, true), body.reviewed);
  if (stop) return { ok: false as const, message: stop };
  return runSimple(id, { id, kind: "refund", wei: v.wei, capWei: v.wei, to: v.to, now: Date.now() }, SIMPLE_STEPS, async () => {
    await takeCapNow(v.wei);
    checked(id);
    const sent = await sendPayout(v.to, v.kit, "main");
    // Sales go down only when the refund is known to have gone out.
    if (sent.status === "sent") await booksChange((b) => void bookRefund(b, { invoiceId: v.invoiceId, wei: v.wei, txHash: sent.txHash, date: isoDay() }));
    return sentToDone(sent);
  });
}

/** "More on Arc": Arc's ready-made contracts with a live check that each is really there, and what waits for a yes. */
export async function arcView() {
  return {
    explorer: ARC_EXPLORER,
    contracts: await Promise.all(ARC_CONTRACTS.map(async (c) => ({ ...c, live: await cached("code:" + c.address, 600_000, () => hasCode(c.address)) }))),
    waiting: WAITING,
  };
}

/** Looks an AI agent up on Arc's identity register. Read-only. */
export async function agentLookup(body: Record<string, unknown>) {
  const id = agentNumber(text(body.agent, 40));
  if (id === null) return { ok: false as const, message: "Enter the agent's number, for example 12." };
  const info = await agentInfo(id);
  if (!info) return { ok: false as const, message: "No agent with number " + id + " is registered on Arc, or the register could not be read just now." };
  const wallet = kitWallet();
  return { ok: true as const, agent: id.toString(), owner: info.owner, about: info.about, yours: wallet.ok && wallet.address.toLowerCase() === info.owner.toLowerCase() };
}

// ---- Slice 5: your AI agent and its jobs ---------------------------------------------------------------------------
// You (the main wallet) hire and accept. The agent has its own wallet; in this test build the app's second wallet
// plays the agent, so every step can be seen. Pay is locked in Arc's jobs contract and released when you accept.

const UNIT = 10n ** 12n;
const agentWallet = () => (loanKind() === "sca" ? loanWallet() : null);

export async function agentsView() {
  const wallet = kitWallet();
  const { agents } = await booksRead();
  const jobs = await Promise.all(
    (agents?.jobs ?? []).slice(-8).reverse().map(async (jobId) => {
      const j = await jobInfo(BigInt(jobId));
      if (!j) return { jobId, known: false as const };
      const status = JOB_STATUS[j.status] ?? "open";
      return { jobId, known: true as const, description: j.description, budgetWei: (j.budget * UNIT).toString(), status, next: nextJobStep({ status, budgetUnits: j.budget }), agent: j.provider };
    }),
  );
  return { address: wallet.ok ? wallet.address : null, walletProblem: wallet.ok ? null : wallet.reason, agentWallet: agentWallet(), agentId: agents?.agentId ?? null, jobs };
}

export async function agentRegister(body: Record<string, unknown>) {
  const id = validId(text(body.id, 30));
  if ((await booksRead()).agents?.agentId) return { ok: false as const, message: "Your agent is already registered." };
  const name = text(body.name, 60);
  if (name.length < 2) return { ok: false as const, message: "Give the agent a name." };
  const call = registerAgentCall({ name, description: text(body.description, 200) });
  return runSimple(id, { id, kind: "agent-register", wei: 0n, capWei: 0n, now: Date.now() }, SIMPLE_STEPS, async () => {
    checked(id);
    const sent = await agentSign("main", call, loanKey(id));
    if (sent.status === "sent") {
      const agentId = await agentIdFrom(sent.txHash as `0x${string}`);
      if (agentId !== null) await booksChange((_b, s) => void ((s.agents ??= { jobs: [] }).agentId = agentId.toString()));
    }
    return sentToDone(sent);
  });
}

export async function jobCreate(body: Record<string, unknown>) {
  const id = validId(text(body.id, 30));
  const wallet = kitWallet();
  if (!wallet.ok) return { ok: false as const, message: wallet.reason };
  const agent = agentWallet();
  if (!agent) return { ok: false as const, message: "The agent needs its own wallet first. Create the second wallet on the Borrow screen." };
  let call;
  try {
    // The job stays open for a day; after that it expires and locked pay can be taken back.
    call = createJobCall({ provider: agent, evaluator: wallet.address, expiredAt: (await chainTime()) + 86_400n, description: text(body.description, 160) });
  } catch (e) {
    return { ok: false as const, message: e instanceof Error ? e.message : "That job could not be set up." };
  }
  return runSimple(id, { id, kind: "job-create", wei: 0n, capWei: 0n, to: agent, now: Date.now() }, SIMPLE_STEPS, async () => {
    checked(id);
    const sent = await agentSign("main", call, loanKey(id));
    if (sent.status === "sent") {
      const jobId = await jobIdFrom(sent.txHash as `0x${string}`);
      if (jobId !== null) await booksChange((_b, s) => void (s.agents ??= { jobs: [] }).jobs.push(jobId.toString()));
    }
    return sentToDone(sent);
  });
}

/** Moves one of your jobs on by exactly the step Arc says it is waiting for. Steps cannot be skipped. */
export async function jobStep(body: Record<string, unknown>) {
  const id = validId(text(body.id, 30));
  const jobText = text(body.jobId, 30);
  if (!(await booksRead()).agents?.jobs.includes(jobText)) return { ok: false as const, message: "That is not one of your jobs." };
  const jobId = BigInt(jobText);
  const j = await jobInfo(jobId);
  if (!j) return { ok: false as const, message: "The job could not be read from Arc just now. Try again." };
  const next = nextJobStep({ status: JOB_STATUS[j.status] ?? "open", budgetUnits: j.budget });
  const step = text(body.step, 12);
  if (!next || step !== next) return { ok: false as const, message: "This job is not waiting for that step." };
  const wei = j.budget * UNIT;
  if (step === "budget") {
    let price;
    try {
      price = setBudgetCall(jobId, kitAmount(text(body.amount, 30)).wei);
    } catch {
      return { ok: false as const, message: "Enter a price between 0.000001 and 1 USDC." };
    }
    return runSimple(id, { id, kind: "job-budget", wei: 0n, capWei: 0n, now: Date.now() }, SIMPLE_STEPS, async () => {
      checked(id);
      return sentToDone(await agentSign("loan", price, loanKey(id)));
    });
  }
  if (step === "fund") {
    const wallet = kitWallet();
    if (!wallet.ok) return { ok: false as const, message: wallet.reason };
    const held = await balanceOf(wallet.address);
    if (held === null || held < wei + 50_000_000_000_000_000n) return { ok: false as const, message: "Not enough USDC. The job's pay plus a 0.05 USDC fee reserve must be in the wallet." };
    return runSimple(id, { id, kind: "job-fund", wei, capWei: wei, now: Date.now() }, SIMPLE_STEPS, async () => {
      await takeCapNow(wei);
      checked(id);
      return sentToDone(await jobFund(jobId, wei, loanKey(id)));
    });
  }
  const call = step === "submit" ? submitJobCall(jobId, text(body.note, 200)) : completeJobCall(jobId);
  return runSimple(id, { id, kind: step === "submit" ? "job-submit" : "job-complete", wei: step === "complete" ? wei : 0n, capWei: 0n, now: Date.now() }, SIMPLE_STEPS, async () => {
    checked(id);
    return sentToDone(await agentSign(step === "submit" ? "loan" : "main", call, loanKey(id)));
  });
}

// ---- Slice 5: your own contracts -------------------------------------------------------------------------------------
// Four ready-made contracts (contracts/ArcRail.sol). The app can put them on Arc and take the named steps on the
// ones it made. To put money INTO an escrow or a split, use Pay out to the contract's address.

export async function contractsView() {
  const wallet = kitWallet();
  const list = (await booksRead()).contracts ?? [];
  const rows = await Promise.all(
    list.slice(-10).reverse().map(async (c) => ({ ...c, name: TEMPLATE_NAME[c.kind], steps: Object.entries(STEPS[c.kind]).map(([step, v]) => ({ step, label: v.label })), facts: wallet.ok ? await ownFacts(c.kind, c.address as `0x${string}`, wallet.address) : null })),
  );
  return { address: wallet.ok ? wallet.address : null, second: agentWallet(), spare: keyWallet(), now: Number(await chainTime().catch(() => 0n)), templates: TEMPLATES.map((kind) => ({ kind, name: TEMPLATE_NAME[kind] })), contracts: rows };
}

export async function contractMake(body: Record<string, unknown>) {
  const id = validId(text(body.id, 30));
  const wallet = kitWallet();
  if (!wallet.ok) return { ok: false as const, message: wallet.reason };
  const kind = TEMPLATES.find((k) => k === text(body.kind, 20));
  if (!kind) return { ok: false as const, message: "Pick one of the ready-made contracts." };
  let args: unknown[];
  try {
    const amount = text(body.amount, 30);
    const others = text(body.others, 600).split(",").map((x) => x.trim()).filter(Boolean).map((x) => ({ to: x.split(":")[0]!.trim(), share: Number(x.split(":")[1] ?? "1") }));
    args = templateArgs(kind, { me: wallet.address, other: text(body.other, 60), now: await chainTime(), amountWei: amount ? kitAmount(amount).wei : undefined, days: Number(text(body.days, 4) || 0), minutes: Number(text(body.minutes, 7) || 0), question: text(body.question, 160), others });
  } catch (e) {
    return { ok: false as const, message: e instanceof Error ? e.message : "That contract could not be set up." };
  }
  return runSimple(id, { id, kind: "contract-make", wei: 0n, capWei: 0n, now: Date.now() }, SIMPLE_STEPS, async () => {
    checked(id);
    const sent = await deployTemplate(kind, args, loanKey(id));
    if (sent.status === "sent" && sent.address) {
      const address = sent.address;
      await booksChange((_b, s) => void (s.contracts ??= []).push({ kind, address, madeAt: Date.now(), tx: sent.txHash }));
    }
    return sentToDone(sent);
  });
}

/** Takes one named step on a contract this app made. A stake is money out, so it is reserved against the hour limit. */
export async function contractStep(body: Record<string, unknown>) {
  const id = validId(text(body.id, 30));
  const owned = (await booksRead()).contracts ?? [];
  const own = owned.find((c) => c.address.toLowerCase() === text(body.address, 60).toLowerCase());
  if (!own) return { ok: false as const, message: "That is not one of your contracts." };
  const step = text(body.step, 12);
  const amount = text(body.amount, 30);
  let call;
  let wei = 0n;
  try {
    if (amount) wei = kitAmount(amount).wei;
    call = ownCall(own, step, { wei, yes: body.yes === true });
  } catch (e) {
    return { ok: false as const, message: e instanceof Error ? e.message : "That step could not be set up." };
  }
  if (step === "bet") {
    const wallet = kitWallet();
    if (!wallet.ok) return { ok: false as const, message: wallet.reason };
    const held = await balanceOf(wallet.address);
    if (held === null || held < wei + 50_000_000_000_000_000n) return { ok: false as const, message: "Not enough USDC. The stake plus a 0.05 USDC fee reserve must be in the wallet." };
    return runSimple(id, { id, kind: "contract-bet", wei, capWei: wei, to: own.address, now: Date.now() }, SIMPLE_STEPS, async () => {
      await takeCapNow(wei);
      checked(id);
      return sentToDone(await ownStake(call, owned, loanKey(id)));
    });
  }
  // In this test build the app's second wallet plays the subscriber, so it is the one that allows the payments.
  const who = own.kind === "Subscription" && step === "allow" ? ("loan" as const) : ("main" as const);
  return runSimple(id, { id, kind: "contract-step", wei: 0n, capWei: 0n, to: own.address, now: Date.now() }, SIMPLE_STEPS, async () => {
    checked(id);
    return sentToDone(await ownSign(who, call, owned, loanKey(id)));
  });
}

// ---- FX: dollars and euros, with a quote that lasts 30 seconds -----------------------------------------------------
// The screen talks to a provider. The working one is App Kit's swap: the same review, limits, hour ledger and
// "checking" rule as the Swap screen, because it IS that swap. StableFX is a stub that refuses (core/fx.ts).

/** Quotes the server gave out, by id. In memory only: a restart simply means asking for a new quote. */
const fxBook = new Map<string, FxQuote>();

const appKitFx: FxProvider<Extract<Awaited<ReturnType<typeof swapQuote>>, { ok: true }>, Extract<Awaited<ReturnType<typeof swapConfirm>>, { ok: true }>> = {
  id: "appkit-swap",
  quote: (ask) => swapQuote({ tokenIn: ask.sell, tokenOut: ask.buy, amount: ask.amount }),
  // The amounts come from the server's own record of the quote, never from the screen.
  confirm: (q) => swapConfirm({ id: q.id, tokenIn: q.sell, tokenOut: q.buy, amount: q.amount }),
};

/** An independent euro price from RedStone's feeds on Arc, to check FX quotes against. Read only, cached a minute. */
async function oraclePrice() {
  return cached("oracle:eurc", 60_000, async () => {
    const nowS = Math.floor(Date.now() / 1000);
    const [u, e] = await Promise.all(ORACLE_FEEDS.map((f) => feedRound(f.address)));
    const usdc = readFeed(u ?? null, nowS);
    const eurc = readFeed(e ?? null, nowS);
    if (!usdc.ok) return { ok: false as const, why: usdc.why };
    if (!eurc.ok) return { ok: false as const, why: eurc.why };
    return { ok: true as const, source: "RedStone on Arc testnet", eurcUsd: eurc.price, usdcUsd: usdc.price, eurcInUsdc: eurcInUsdc(eurc.price, usdc.price), ageS: Math.max(eurc.ageS, usdc.ageS) };
  });
}

export async function fxView() {
  const wallet = kitWallet();
  const [usdcWei, eurcWei] = wallet.ok ? await Promise.all([balanceOf(wallet.address), eurcOf(wallet.address)]) : [null, null];
  return { oracle: await oraclePrice(), address: wallet.ok ? wallet.address : null, walletProblem: wallet.ok ? null : wallet.reason, usdcWei: str(usdcWei), eurcWei: str(eurcWei), feeBps: fxFeeNow(), quoteSeconds: FX_QUOTE_MS / 1000, providers: fxProviders(stableFxReady(), stableFxTradeReady()) };
}

export async function fxQuote(body: Record<string, unknown>) {
  const pair = fxPair(text(body.sell, 10), text(body.buy, 10));
  if (!pair) return { ok: false as const, message: "FX is between US dollars (USDC) and euros (EURC)." };
  if (text(body.provider, 20) === "stablefx") return stableFxQuoteFor(pair, text(body.amount, 30));
  const q = await appKitFx.quote({ ...pair, amount: text(body.amount, 30) });
  if (!q.ok) return q;
  const quotedAt = Date.now();
  if (fxBook.size > 50) fxBook.delete(fxBook.keys().next().value!);
  fxBook.set(q.id, { id: q.id, provider: "appkit-swap", sell: pair.sell, buy: pair.buy, amount: q.amount, estimatedOut: q.estimatedOut, minOut: q.minOut, quotedAt, used: false });
  return { ...q, sell: pair.sell, buy: pair.buy, pricedBy: fxProviders(false)[0]!.label, rate: fxRate(q.amount, q.estimatedOut), feeBps: fxFeeNow(), seconds: FX_QUOTE_MS / 1000 };
}

/** Converts on a quote that is still live. An expired, used or unknown quote is refused and never traded. */
export async function fxConfirm(body: Record<string, unknown>) {
  const taken = takeQuote(fxBook, text(body.id, 30), Date.now());
  if (!taken.ok) return taken;
  return taken.quote.provider === "stablefx" ? stableFxConfirm(taken.quote) : appKitFx.confirm(taken.quote);
}

/** The StableFX review, with live balances and the hour ledger. The amount comes from the server's own record. */
async function stableFxReview(sell: "USDC" | "EURC", buy: "USDC" | "EURC", amount: string) {
  const wallet = kitWallet();
  if (!wallet.ok) return { ok: false as const, code: "NO_WALLET", message: wallet.reason };
  const [usdcWei, eurcWei, price] = await Promise.all([balanceOf(wallet.address), eurcOf(wallet.address), rates()]);
  return reviewStableFx({ sell, buy, amount, usdcWei, eurcWei, eurcUsd: price.eurc, hourSpentWei: hourSpent() });
}

/**
 * A StableFX quote. With the wallet held at Circle it is a firm quote the owner can accept (checked against the limits
 * first, and its trade message checked before it is even shown); otherwise a price to compare, which commits nothing.
 */
async function stableFxQuoteFor(pair: { sell: "USDC" | "EURC"; buy: "USDC" | "EURC" }, amount: string) {
  const info = fxProviders(true, stableFxTradeReady())[1]!;
  if (!stableFxTradeReady()) {
    const p = await stableFxProvider(stableFxReady() ? stableFxQuote : null).quote({ ...pair, amount });
    if (!p.ok) return p;
    return { ok: true as const, priceOnly: true as const, sell: pair.sell, buy: pair.buy, amount: p.sold, estimatedOut: netReceived(p.bought, p.fee) ?? p.bought, rate: fxRate(p.sold, netReceived(p.bought, p.fee) ?? p.bought), circleRate: p.rate, fee: p.fee, pricedBy: info.label, why: info.needs };
  }
  const r = await stableFxReview(pair.sell, pair.buy, amount);
  if (!r.ok) return { ok: false as const, message: r.message };
  const q = await stableFxTradableQuote({ sell: r.sell, buy: r.buy, amount: r.amount, sold6: r.sold6 });
  if (!q.ok) return q;
  const id = newId();
  if (fxBook.size > 50) fxBook.delete(fxBook.keys().next().value!);
  // Circle's fee comes out of what is bought, so the owner is shown (and the books record) what actually arrives.
  const net = netReceived(q.bought, q.fee);
  if (!net) return { ok: false as const, message: "Circle's price could not be read, so no quote is shown." };
  fxBook.set(id, { id, provider: "stablefx", sell: r.sell, buy: r.buy, amount: r.amount, estimatedOut: net, minOut: net, quotedAt: Date.now(), used: false, sfx: { quoteId: q.quoteId, typedData: q.typedData, sold6: r.sold6.toString(), bought6: q.bought6.toString(), fee6: q.fee6.toString(), expiresAt: q.expiresAt } });
  return { ok: true as const, id, sell: r.sell, buy: r.buy, amount: q.sold, estimatedOut: net, minOut: net, rate: fxRate(q.sold, net), circleRate: q.rate, fee: q.fee, pricedBy: info.label, feeBps: 0, seconds: secondsLeft(q.expiresAt) };
}

/** Seconds until Circle's own quote runs out, never more than the app's 30. */
const secondsLeft = (expiresAt: string | null) => {
  const left = expiresAt ? Math.floor((Date.parse(expiresAt) - Date.now()) / 1000) : FX_QUOTE_MS / 1000;
  return Math.max(0, Math.min(FX_QUOTE_MS / 1000, Number.isFinite(left) ? left : 0));
};

const STABLEFX_STEPS = [["check", "Checked against your limits"], ["trade", "Trade agreed with Circle StableFX"], ["allow", "Permit2 may take exactly this amount"], ["fund", "Paid into the trade contract on Arc"], ["settle", "Both sides settled"], ["finish", "Finished"]] as const;

/** Accepts a firm StableFX quote. Limits are checked again with live balances and reserved before anything is signed. */
async function stableFxConfirm(q: FxQuote) {
  if (!q.sfx) return { ok: false as const, message: "This quote cannot be accepted. Ask for a new quote." };
  if (secondsLeft(q.sfx.expiresAt) < 2) return { ok: false as const, message: "Circle's quote has run out. Ask for a new quote." };
  const r = await stableFxReview(q.sell, q.buy, q.amount);
  if (!r.ok) return { ok: false as const, message: r.message };
  if (r.sold6.toString() !== q.sfx.sold6) return { ok: false as const, message: "This quote no longer matches. Ask for a new quote." };
  const id = q.id;
  const step = track(id, STABLEFX_STEPS);
  change((s) => beginAction(s, { id, kind: "swap", wei: r.wei, capWei: r.capWei, tokenIn: r.sell, tokenOut: r.buy, now: Date.now() }));
  let outcome: ActionOutcome;
  let at = "check";
  try {
    step("check", "doing");
    await takeCapNow(r.capWei);
    outcome = await stableFxTrade({ sell: r.sell, buy: r.buy, sold6: r.sold6, bought6: BigInt(q.sfx.bought6), fee6: BigInt(q.sfx.fee6), quoteId: q.sfx.quoteId, typedData: q.sfx.typedData, bought: q.estimatedOut }, id, (k) => {
      at = k;
      step(k, "doing");
    });
  } catch (e) {
    outcome = failedOutcome(e, "The StableFX trade was refused.");
  }
  if (outcome.status === "done") step("finish", "done");
  else if (outcome.status === "failed") step(at, "failed");
  kept.clear();
  const s = change((state) => finishAction(state, id, outcome));
  return { ok: true as const, action: s.actions.find((a) => a.id === id)! };
}

/**
 * Finishes a StableFX trade that was agreed but left unpaid or settling. By hand, once. Circle's record of the trade
 * must still match what was agreed (currency and exact amount sold) before anything is signed; nothing is reserved
 * again, because the amount was reserved against the limits when the trade was agreed.
 */
export async function fxFinish(body: Record<string, unknown>) {
  const id = validId(text(body.id, 30));
  const a = store.read().actions.find((x) => x.id === id);
  if (!a || a.kind !== "swap" || !a.tradeId || (a.tokenIn !== "USDC" && a.tokenIn !== "EURC")) return { ok: false as const, message: "This is not a StableFX trade that can be finished." };
  const sell = a.tokenIn;
  const tradeId = a.tradeId;
  const step = track(id, STABLEFX_STEPS);
  change((s) => resumeAction(s, id, Date.now()));
  let outcome: ActionOutcome;
  let at = "trade";
  try {
    step("check", "done");
    step("trade", "done");
    outcome = await stableFxPayIn({ tradeId, sell, sold6: BigInt(a.wei) / 10n ** 12n, bought: a.amountOut ?? "" }, id, (k) => {
      at = k;
      step(k, "doing");
    });
  } catch (e) {
    outcome = { status: "checking", reason: e instanceof Error ? e.message.slice(0, 200) : "Finishing the trade did not give a clear answer.", tradeId };
  }
  if (outcome.status === "done") step("finish", "done");
  else if (outcome.status === "failed") step(at, "failed");
  kept.clear();
  const s = change((state) => finishAction(state, id, outcome));
  return { ok: true as const, action: s.actions.find((x) => x.id === id)! };
}

/** The Network screen: which Arc nodes answer, how fresh they are, and what the network charges right now. */
export async function networkView() {
  const wallet = kitWallet();
  return { chainId: 5042002, name: "Arc Testnet", explorer: ARC_EXPLORER, wallet: wallet.ok ? wallet.address : null, nodes: await networkHealth(), ownNode: nodes().length > ARC_RPCS.length ? nodes()[0]! : null };
}

/** The card top-up screen: is a key present, where the widget lives, and what the wallet holds (read from Arc). */
export async function topUpView() {
  const wallet = kitWallet();
  return {
    address: wallet.ok ? wallet.address : null,
    walletProblem: wallet.ok ? null : wallet.reason,
    ready: wallet.ok && onrampReady(),
    widgetBaseUrl: ONRAMP_WIDGET,
    arcWei: str(wallet.ok ? await balanceOf(wallet.address) : null),
  };
}

/**
 * A session for Circle's sandbox card widget. The money can only land in this app's own wallet, and the user id
 * is a fixed, meaningless value made from that wallet's address: nothing from the screen is used.
 */
export async function topUpSession() {
  const wallet = kitWallet();
  if (!wallet.ok) throw new Error(wallet.reason);
  const appUserId = "kitapp-" + createHash("sha256").update(wallet.address.toLowerCase()).digest("hex").slice(0, 24);
  return { session: await onrampSession(appUserId) };
}

const ALL_ACTIONS = {
  ...BOOK_ACTIONS,
  invoiceLink,
  billPayCheck,
  billPay,
  batchCheck,
  batchPay,
  refundCheck,
  refundPay,
  arcView,
  agentLookup,
  agentsView,
  agentRegister,
  jobCreate,
  jobStep,
  contractsView,
  contractMake,
  contractStep,
  fxView,
  fxQuote,
  fxConfirm,
  networkView,
  home,
  createRequest,
  requestView,
  merchantRequestView,
  quotePayout,
  confirmPayout,
  progress,
  swapQuote,
  swapConfirm,
  sharedView,
  depositQuote,
  depositConfirm,
  spendQuote,
  spendConfirm,
  bridgeConfirm,
  topUpView,
  topUpSession,
  earnView,
  earnQuote,
  earnConfirm,
  loanFundCheck,
  loanFund,
  loanSweepCheck,
  loanSweep,
  loanBuyCheck,
  loanBuy,
  loanMoreCheck,
  loanMore,
  loanAddCheck,
  loanAdd,
  loanTakeCheck,
  loanTake,
  loanResume,
  fxFinish,
  sellQuote,
  sellConfirm,
  outQuote,
  outConfirm,
  moreView,
  depositFromQuote,
  depositFromConfirm,
  earnFromConfirm,
  earnFromStatus,
  depositForQuote,
  depositForConfirm,
  rewardsView,
  rewardsClaim,
  delegateCheck,
  delegateSet,
  recoveryBegin,
  recoveryCollect,
  newActionId,
  borrowView,
  loanQuote,
  loanOpen,
  loanRepayCheck,
  loanRepay,
  loanCloseCheck,
  loanClose,
  bridgeView,
  bridgeQuote,
} as const;

/** Actions that move money or change the wallet. Their one-use id must be fresh and issued by this copy of the app. */
const ONE_USE = new Set([
  "billPay", "batchPay", "refundPay", "agentRegister", "jobCreate", "jobStep", "contractMake", "contractStep",
  "fxConfirm", "confirmPayout", "swapConfirm", "depositConfirm", "spendConfirm", "bridgeConfirm", "earnConfirm",
  "loanFund", "loanSweep", "loanBuy", "loanMore", "loanAdd", "loanTake", "sellConfirm", "outConfirm",
  "depositFromConfirm", "earnFromConfirm", "depositForConfirm", "rewardsClaim", "delegateSet", "recoveryBegin",
  "recoveryCollect", "loanOpen", "loanRepay", "loanClose",
]);

type Action = (body: Record<string, unknown>) => Promise<unknown>;
export const ACTIONS: Record<string, Action> = Object.fromEntries(
  Object.entries(ALL_ACTIONS as unknown as Record<string, Action>).map(([name, run]) => [
    name,
    ONE_USE.has(name)
      ? (body: Record<string, unknown>) => {
          if (typeof body.id === "string" && !idUsable(body.id, Math.floor(Date.now() / 1000), STARTED_S)) {
            throw new Error("This step has expired or the app restarted. Nothing was sent. Check it again.");
          }
          return run(body);
        }
      : run,
  ]),
);
