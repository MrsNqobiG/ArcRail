/**
 * The settlement engine. One transfer at a time, eight stages, each reported as it happens.
 *
 * Design rules:
 *  - Write-ahead: the signed bytes are sealed into the journal before any node sees them.
 *    A crash or a retry re-broadcasts the same bytes. A request is never signed twice.
 *  - Fail closed: if the journal cannot be written or its seals are broken, nothing is signed.
 *  - Trust nothing: "settled" means the desk recomputed the block's roots and hash itself,
 *    and at least two independent operators place the transfer in that exact block.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import {
  formatGwei,
  parseTransaction,
  type Hex,
  type PublicClient,
  type TransactionSerialized,
} from "viem";
import { ARC_EXPLORER, ARC_FAUCET, ARC_WITNESS_RPCS } from "./arc-chain.ts";
import { GENESIS, readChain, sealLine } from "./journal.ts";
import { resumePlan } from "./resume.ts";
import { acquireSendLock } from "./sendlock.ts";
import {
  DATA_DIR,
  VIEW_ONLY,
  addresses,
  circleSetting,
  keyStore,
  signMemoPayment,
  signTransfer,
  type Wallet,
} from "./keystore.server.ts";
import {
  ARC_TESTNET_NATIVE_USDC,
  autoResumable,
  checkWallets,
  circleGasReserve,
  driveCircleTransfer,
  memoRequest,
  readCircleLowFee,
  transferRequest,
  type CircleFee,
  type CircleMemoRequest,
  type CircleTransferRequest,
} from "./circle.ts";
import { circleApi } from "./circle.server.ts";
import {
  MEMO_CONTRACT,
  MEMO_GAS_MAX,
  encodeMemoPayment,
  memoIdFrom,
  reviewMemoCall,
} from "./memo.ts";
import {
  ARC_TESTNET_CHAIN_ID,
  GAS_RESERVE_WEI,
  HOUR_CAP_WEI,
  LEGAL_NOTICE,
  LEGAL_POINTS,
  MAX_TRANSFER_WEI,
  SANCTIONS_AS_OF,
  formatUsdc,
  localMaxFee,
  paidPerGas,
  parseUsdc,
  reviewTransfer,
  sweepAmount,
} from "./policy.ts";
import { gatherEvidence } from "./proof.server.ts";
import { verifyEvidence, type Check, type Evidence, type Verdict } from "./proof.ts";
import { clientFor, healthyRpc } from "./rpc.ts";
import { logDetail, plainError, transientFailure } from "./plainerror.ts";
import { chainSpentThisHour, forgetChainSpend } from "./chaincap.server.ts";
import { maySign } from "../db/signerhome.server.ts";

const JOURNAL = join(DATA_DIR, "journal.jsonl");
const EVIDENCE_DIR = join(DATA_DIR, "evidence");

export const STAGES = [
  "notice",
  "policy",
  "chain",
  "balance",
  "simulate",
  "sign",
  "block",
  "proof",
] as const;
export type RailStage = (typeof STAGES)[number];

export interface TraceStep {
  at: string;
  level: "info" | "ok" | "fail";
  stage: RailStage;
  title: string;
  detail: string;
  /** Values the server actually observed. The screen must not invent these. */
  facts?: Record<string, string>;
}

export interface SettlementRecord {
  id: string;
  at: string;
  wallet: Wallet;
  from: string;
  to: string;
  amount: string;
  amountWei: string;
  /** Null only while Circle has the request and has not broadcast it yet. */
  txHash: Hex | null;
  /** Local keys: the signed bytes, public once broadcast, so a retry never needs the key again. */
  raw?: Hex;
  /** Who signed. Records from before Circle support have no value: local keys. */
  signer?: "local" | "circle";
  /** The fee ceiling the transfer was signed under, in wei. */
  maxFeeWei?: string;
  /** Circle wallets: the priority fee sent (Circle's low), in wei. Absent on older records: 0. */
  priorityFeeWei?: string;
  /** Circle wallets: the exact request (with its idempotency key) sealed before Circle was called. */
  circle?: {
    request: CircleTransferRequest | CircleMemoRequest;
    id: string | null;
    state: string | null;
  };
  /**
   * A memo payment (the one exception): the transaction calls Arc's Memo contract with value 0;
   * `to` above is still where the money goes.
   */
  call?: { to: Hex; data: Hex; memo: { memoId: Hex; inner: Hex; text?: string } };
  status: "submitted" | "signing" | "signed" | "pending" | "success" | "reverted" | "dropped";
  /** Local keys: pinned before signing, so a resume re-derives the very same bytes. */
  nonce?: number;
  gas?: string;
  blockNumber: string | null;
  blockHash: string | null;
  gasUsed: string | null;
  gasUsdc: string | null;
  explorerUrl: string;
  /** Locally proven and placed in the same block by two or more operators. */
  proven: boolean;
  final: boolean;
  operators: string[];
  checks: Check[];
}

/** A transfer with a hash. Results and the status list only ever carry these. */
export type SentRecord = SettlementRecord & { txHash: Hex };
const hasHash = (r: SettlementRecord): r is SentRecord => r.txHash !== null;

export interface SendInput {
  amount?: string;
  requestId?: string;
  from?: Wallet;
  /** Operator confirmed the testnet notice. Required before any signature. */
  ack?: boolean;
  /** Send through Arc's Memo contract with this reference (the one approved exception). */
  memo?: { id: string; text?: string };
}

export interface SendResult {
  ok: boolean;
  code?: string;
  error?: string;
  trace: TraceStep[];
  settlement?: SentRecord;
  replay?: boolean;
}

type Emit = (
  level: TraceStep["level"],
  stage: RailStage,
  title: string,
  detail: string,
  facts?: Record<string, string>,
) => void;

/** Exception text can echo a key. A hash we choose to publish is written by us, not taken from here. */
/**
 * What a person may read about an error: plain words only (no operator URL, request body or
 * library version), 32-byte hex redacted. The full detail goes to the server log.
 */
function publicError(e: unknown, fallback = "failed"): string {
  logDetail("engine", e);
  return plainError(e, fallback).slice(0, 300);
}

/** The network, not the request, failed: every operator was busy or unreachable. */
function networkFailed(e: unknown): boolean {
  let cur: unknown = e;
  for (let i = 0; cur && typeof cur === "object" && i < 8; i++) {
    if ((cur as { name?: string }).name === "ArcUnavailableError") return true;
    cur = (cur as { cause?: unknown }).cause;
  }
  return transientFailure(e) !== null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/* ── journal ─────────────────────────────────────────────────────────────── */

let head = GENESIS;
let intact = true;
let entries = 0;
/** Latest record per request id, in journal order. */
const records = new Map<string, SettlementRecord>();

/**
 * Re-read the journal from disk. Memory is only a cache: another copy of this module (after a
 * dev-server reload), another dev server or a script may have written to it since. Every
 * decision about a request id, every seal and every cap count re-reads it first.
 */
function syncFromDisk() {
  records.clear();
  if (!existsSync(JOURNAL)) {
    head = GENESIS;
    intact = true;
    entries = 0;
    return;
  }
  const chain = readChain<SettlementRecord>(readFileSync(JOURNAL, "utf8"));
  head = chain.head;
  intact = chain.intact;
  entries = chain.bodies.length;
  for (const rec of chain.bodies) records.set(rec.id, rec);
}
syncFromDisk();

/** Throws when the line cannot be written. Callers before a signature must let it throw. */
function seal(rec: SettlementRecord) {
  syncFromDisk();
  if (!intact) throw new Error("The journal's seals are broken. Nothing new is recorded.");
  mkdirSync(DATA_DIR, { recursive: true });
  const line = sealLine(head, rec);
  appendFileSync(JOURNAL, `${line}\n`);
  head = (JSON.parse(line) as { seal: string }).seal;
  entries++;
  records.set(rec.id, rec);
  statusCache = null;
}

/** In-flight transfers count against the cap, so a stuck send cannot be used to exceed it. */
function hourSpent(): bigint {
  const cut = Date.now() - 60 * 60 * 1000;
  let total = 0n;
  for (const r of records.values()) {
    if (r.status === "reverted" || r.status === "dropped") continue;
    if (Date.parse(r.at) < cut) continue;
    total += BigInt(r.amountWei);
  }
  return total;
}

/* ── live jobs: what the screen polls if its stream drops ────────────────── */

export interface LiveJob {
  id: string;
  steps: TraceStep[];
  result?: SendResult;
  updated: number;
}
const jobs = new Map<string, LiveJob>();

export function readJob(id: string): LiveJob | null {
  return jobs.get(id.slice(0, 80)) ?? null;
}

function job(id: string): LiveJob {
  let j = jobs.get(id);
  if (!j) {
    j = { id, steps: [], updated: Date.now() };
    jobs.set(id, j);
    if (jobs.size > 48) jobs.delete(jobs.keys().next().value!);
  }
  j.updated = Date.now();
  return j;
}

let queue: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const turn = queue.then(fn, fn);
  queue = turn.catch(() => undefined);
  return turn;
}

/* ── status ──────────────────────────────────────────────────────────────── */

const publicRecord = ({ raw: _raw, circle, ...rest }: SentRecord) => ({
  ...rest,
  circle: circle ? { id: circle.id, state: circle.state } : undefined,
});

async function loadStatus() {
  syncFromDisk();
  let error: string | undefined;
  let own: Record<Wallet, Hex | ""> = { desk: "", receiver: "" };
  try {
    own = addresses();
  } catch (e) {
    error = publicError(e, "wallet settings");
  }
  let chain: {
    blockNumber: string;
    ageSeconds: number;
    baseFeeGwei: string | null;
    finalized: string | null;
  } | null = null;
  let deskBal = 0n;
  let recvBal = 0n;
  if (own.desk && own.receiver)
    try {
      const { client } = await healthyRpc();
      const [chainId, block, finalized, d, r] = await Promise.all([
        client.getChainId(),
        client.getBlock({ blockTag: "latest" }),
        client.getBlock({ blockTag: "finalized" }).catch(() => null),
        client.getBalance({ address: own.desk as Hex }),
        client.getBalance({ address: own.receiver as Hex }),
      ]);
      if (chainId !== ARC_TESTNET_CHAIN_ID) {
        throw new Error(`RPC reported chain ${chainId}, not ${ARC_TESTNET_CHAIN_ID}`);
      }
      chain = {
        blockNumber: block.number.toString(),
        ageSeconds: Math.max(0, Math.floor(Date.now() / 1000) - Number(block.timestamp)),
        baseFeeGwei: block.baseFeePerGas ? (Number(block.baseFeePerGas) / 1e9).toFixed(3) : null,
        finalized: finalized ? finalized.number.toString() : null,
      };
      deskBal = d;
      recvBal = r;
    } catch (e) {
      error ??= publicError(e, "rpc failed");
    }
  let spent: { value: bigint; source: "chain" | "journal" } = {
    value: hourSpent(),
    source: "journal",
  };
  if (own.desk && own.receiver) {
    try {
      spent = {
        value: await chainSpentThisHour([own.desk, own.receiver], 15_000),
        source: "chain",
      };
    } catch {
      /* shown as journal-only; sends are refused until the chain can be read */
    }
  }
  return {
    network: "Arc Testnet",
    chainId: ARC_TESTNET_CHAIN_ID,
    explorer: ARC_EXPLORER,
    faucet: ARC_FAUCET,
    legal: LEGAL_NOTICE,
    legalPoints: LEGAL_POINTS,
    sanctionsAsOf: SANCTIONS_AS_OF,
    keyStore: keyStore(),
    signer: VIEW_ONLY
      ? ("none" as const)
      : keyStore() === "circle"
        ? ("circle" as const)
        : ("local" as const),
    viewOnly: VIEW_ONLY,
    journal: { entries, intact, head },
    chain,
    error,
    caps: {
      perTx: formatUsdc(MAX_TRANSFER_WEI),
      perHour: formatUsdc(HOUR_CAP_WEI),
      gasReserve: formatUsdc(GAS_RESERVE_WEI),
      spentThisHour: formatUsdc(spent.value),
      /** "chain": read from Arc this hour. "journal": the chain could not be read; sends are refused until it can. */
      spentSource: spent.source,
      spentJournal: formatUsdc(hourSpent()),
    },
    desk: { address: own.desk, balance: formatUsdc(deskBal), funded: deskBal > GAS_RESERVE_WEI },
    receiver: { address: own.receiver, balance: formatUsdc(recvBal) },
    settlements: [...records.values()]
      .filter(hasHash)
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
      .slice(0, 12)
      .map(publicRecord),
  };
}

export type TreasuryStatus = Awaited<ReturnType<typeof loadStatus>>;
let statusCache: { at: number; value: TreasuryStatus } | null = null;

export async function treasuryStatus(fresh = false): Promise<TreasuryStatus> {
  if (!fresh && statusCache && Date.now() - statusCache.at < 4_000) return statusCache.value;
  const value = await loadStatus();
  statusCache = { at: Date.now(), value };
  return value;
}

/* ── evidence ────────────────────────────────────────────────────────────── */

const isHash = (v: string): v is Hex => /^0x[0-9a-fA-F]{64}$/.test(v);

function saveEvidence(ev: Evidence) {
  try {
    mkdirSync(EVIDENCE_DIR, { recursive: true });
    writeFileSync(join(EVIDENCE_DIR, `${ev.txHash.toLowerCase()}.json`), JSON.stringify(ev));
  } catch {
    /* evidence can always be gathered again from the chain */
  }
}

/** The evidence file for a hash: the one saved at settlement, or a fresh one from the chain. */
export async function evidenceFor(hash: string): Promise<Evidence | null> {
  if (!isHash(hash)) return null;
  const file = join(EVIDENCE_DIR, `${hash.toLowerCase()}.json`);
  if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8")) as Evidence;
  return gatherEvidence(hash);
}

/** Verify any transaction on Arc testnet, ours or not, from scratch. */
export async function verifyHash(hash: string) {
  if (!isHash(hash)) return { found: false as const, error: "Not a transaction hash." };
  const ev = await gatherEvidence(hash);
  if (!ev) return { found: false as const, error: "No operator has a receipt for this hash." };
  syncFromDisk();
  const ours = [...records.values()].find((r) => r.txHash?.toLowerCase() === hash.toLowerCase());
  const verdict = await verifyEvidence(ev, ours ? expectationOf(ours) : undefined);
  return {
    found: true as const,
    ours: !!ours,
    txHash: hash,
    // A memo payment carries value 0 on the outer call; the amount is what arrived.
    amount: ours ? ours.amount : formatUsdc(BigInt(verdict.valueWei)),
    explorerUrl: `${ARC_EXPLORER}/tx/${hash}`,
    blockTransactions: ev.blockTransactions.length,
    operators: ev.attestations,
    verdict,
  };
}

/* ── the run ─────────────────────────────────────────────────────────────── */

/** What the proof must find for a record: a plain transfer, or the exact approved Memo call. */
function expectationOf(rec: SettlementRecord) {
  return {
    from: rec.from,
    to: rec.to,
    valueWei: rec.amountWei,
    chainId: ARC_TESTNET_CHAIN_ID,
    ...(rec.call
      ? {
          call: {
            to: rec.call.to,
            data: rec.call.data,
            memo: { memoId: rec.call.memo.memoId, inner: rec.call.memo.inner },
          },
        }
      : {}),
  };
}

export interface MemoSendInput {
  amount?: string;
  /** bytes32 as 0x + 64 hex, or text of up to 32 bytes (an intent or invoice id). */
  memoId: string;
  /** Optional reference text, at most 256 bytes. Logged by Memo; never executed. */
  memoText?: string;
  requestId?: string;
  from?: Wallet;
  ack?: boolean;
}

/**
 * The same eight stages, caps, gas reserve and proof as sendTestnet, sent through Arc's Memo
 * contract so the payment and its reference land together. Money still goes only to the desk's
 * own other wallet.
 */
export function sendTestnetMemo(
  input: MemoSendInput,
  onStep?: (step: TraceStep) => void,
): Promise<SendResult> {
  return sendTestnet(
    {
      amount: input.amount,
      requestId: input.requestId,
      from: input.from,
      ack: input.ack,
      memo: { id: input.memoId, text: input.memoText },
    },
    onStep,
  );
}

export function sendTestnet(
  input: SendInput,
  onStep?: (step: TraceStep) => void,
): Promise<SendResult> {
  const requestId = (input.requestId || randomBytes(8).toString("hex")).slice(0, 80);
  const live = job(requestId);
  return serial(async () => {
    const trace: TraceStep[] = [];
    const emit: Emit = (level, stage, title, detail, facts) => {
      const row: TraceStep = { at: new Date().toISOString(), level, stage, title, detail };
      if (facts) row.facts = facts;
      trace.push(row);
      live.steps.push(row);
      live.updated = Date.now();
      try {
        onStep?.(row);
      } catch {
        /* the browser can disconnect; the transfer still finishes */
      }
    };
    let result: SendResult;
    let release: (() => void) | null = null;
    try {
      release = await acquireSendLock(DATA_DIR);
      syncFromDisk();
      result = { ...(await run({ ...input, requestId }, emit)), trace };
    } catch (e) {
      const detail = publicError(e);
      emit("fail", trace.at(-1)?.stage ?? "notice", "Stopped", detail);
      result = { ok: false, code: release ? "INTERNAL" : "BUSY", error: detail, trace };
    } finally {
      release?.();
      forgetChainSpend();
    }
    live.result = result;
    return result;
  });
}

type Outcome = Omit<SendResult, "trace">;

async function run(input: SendInput & { requestId: string }, emit: Emit): Promise<Outcome> {
  const stop = (stage: RailStage, code: string, detail: string): Outcome => {
    emit("fail", stage, code, detail);
    return { ok: false, code, error: detail };
  };

  // 1 · notice
  if (input.ack !== true) {
    return stop(
      "notice",
      "ACK_REQUIRED",
      "The testnet notice was not confirmed. Nothing was signed.",
    );
  }
  emit("ok", "notice", "Notice confirmed", "Valueless testnet tokens. The key is still unused.");

  // One signer per wallet pair: with several copies of the desk on one database, only the named copy sends.
  const home = await maySign();
  if (!home.ok) return stop("policy", "NOT_SIGNER_HOME", home.detail);

  // A request id that is in the journal (just re-read from disk) is never signed as a new transaction.
  const prior = records.get(input.requestId);
  if (prior) {
    const plan = resumePlan(prior);
    switch (plan.kind) {
      case "replay":
        emit("ok", "proof", "Replay", "Same request id. Already settled. No second transaction.");
        return { ok: true, replay: true, settlement: prior as SentRecord };
      case "ended":
        return {
          ...stop(
            "block",
            prior.status.toUpperCase(),
            `This request already ended as ${prior.status}.`,
          ),
          settlement: hasHash(prior) ? prior : undefined,
          replay: true,
        };
      case "circle":
        emit(
          "info",
          "sign",
          "Resuming",
          "Already with Circle. Following the same transfer; nothing new is sent.",
        );
        return { ...(await signWithCircle(prior, emit)), replay: true };
      case "settle":
        emit(
          "info",
          "sign",
          "Resuming",
          prior.signer === "circle"
            ? `Already sent by Circle as ${prior.txHash}. Nothing new is sent.`
            : `Bytes for ${prior.txHash} are already signed. No new signature.`,
          { hash: prior.txHash! },
        );
        return { ...(await settle(prior as SentRecord, emit)), replay: true };
      case "rederive":
        emit(
          "info",
          "sign",
          "Resuming",
          `Recorded before signing with nonce ${plan.nonce}. Re-deriving the same signed bytes from that nonce: never a second payment.`,
        );
        return { ...(await signLocal(prior, plan, emit)), replay: true };
      case "unsafe":
        return { ...stop("sign", "UNSAFE_RESUME", plan.reason), replay: true };
    }
  }

  // 2 · policy (no network, no signature)
  const own = addresses();
  const wallet: Wallet = input.from === "receiver" ? "receiver" : "desk";
  const from = own[wallet];
  const to = wallet === "desk" ? own.receiver : own.desk;
  let amountWei: bigint;
  try {
    amountWei = parseUsdc(input.amount ?? "0.01");
  } catch (e) {
    return stop("policy", "AMOUNT_NOT_REPRESENTABLE", publicError(e, "bad amount"));
  }
  if (!intact) {
    return stop(
      "policy",
      "JOURNAL_BROKEN",
      "The journal's seals are broken. Nothing is signed until it is inspected.",
    );
  }
  // The hourly cap counts the larger of this journal and the chain. The chain sees spends made
  // by any process or journal; if it cannot be read, nothing is sent (never the journal alone).
  let spentThisHourWei: bigint;
  try {
    const onChain = await chainSpentThisHour([own.desk, own.receiver]);
    const journal = hourSpent();
    spentThisHourWei = onChain > journal ? onChain : journal;
  } catch {
    return stop(
      "policy",
      "CHAIN_CAP_UNREAD",
      "Couldn't confirm this hour's spending on chain. Nothing was sent.",
    );
  }
  const policy = {
    chainId: ARC_TESTNET_CHAIN_ID,
    from,
    to,
    amountWei,
    data: "0x" as const,
    spentThisHourWei,
    allowedPeers: [to],
  };
  const screened = reviewTransfer({ ...policy, balanceWei: amountWei + GAS_RESERVE_WEI });
  if (!screened.ok) return stop("policy", screened.code, screened.detail);
  // The one exception: a payment carried by Arc's Memo contract. Built here, then checked from
  // its own bytes exactly as a stranger's call would be.
  let memo: { memoId: Hex; calldata: Hex; inner: Hex; text?: string } | null = null;
  if (input.memo) {
    try {
      const memoId = memoIdFrom(input.memo.id);
      const m = encodeMemoPayment({ to, valueWei: amountWei, memoId, memoText: input.memo.text });
      const review = reviewMemoCall({ to: MEMO_CONTRACT, value: 0n, data: m.calldata }, [to]);
      if (!review.ok) return stop("policy", review.code, review.detail);
      memo = { memoId, calldata: m.calldata, inner: m.inner, text: input.memo.text };
    } catch (e) {
      return stop("policy", "MEMO_REFUSED", publicError(e, "memo refused"));
    }
  }
  emit(
    "ok",
    "policy",
    "Policy passed",
    memo
      ? "Own wallets only. Memo exception: Arc's Memo contract, one USDC transfer to our own wallet, value 0. Under both caps. Sanctions screen clear."
      : "Own wallets only. No calldata. Under both caps. Sanctions screen clear.",
    memo
      ? { from, to, amount: formatUsdc(amountWei), memoId: input.memo!.id, via: MEMO_CONTRACT }
      : { from, to, amount: formatUsdc(amountWei) },
  );

  // 3 · chain   4 · balance
  let client: PublicClient;
  let rpc: string;
  let balance: bigint;
  let chainId: number;
  try {
    ({ client, url: rpc } = await healthyRpc());
    chainId = await client.getChainId();
    if (chainId !== ARC_TESTNET_CHAIN_ID) {
      return stop(
        "chain",
        "CHAIN_PIN",
        `The operator reported chain ${chainId}. Only ${ARC_TESTNET_CHAIN_ID} can be signed.`,
      );
    }
    emit(
      "ok",
      "chain",
      "Chain pinned",
      `The operator answered chain ${chainId}. Mainnet is never contacted.`,
      {
        chainId: String(chainId),
        rpc,
      },
    );
    balance = await client.getBalance({ address: from });
  } catch (e) {
    return stop("chain", "RPC", `${publicError(e, "rpc failed")} Nothing was sent.`);
  }
  const review = reviewTransfer({ ...policy, balanceWei: balance });
  if (!review.ok) return stop("balance", review.code, review.detail);
  emit("ok", "balance", "Balance read", `The sender holds ${formatUsdc(balance)} on chain.`, {
    balance: formatUsdc(balance),
  });

  // 5 · simulate. Local keys: twice the base fee, under the ceiling. Circle: Circle's own "low"
  // fee, read now (it moves), only on Arc testnet for testnet USDC; no fee, no send.
  const circle = circleSetting();
  let circleFee: CircleFee | null = null;
  if (circle.mode === "on") {
    try {
      circleFee = await readCircleLowFee(circleApi(circle.config), {
        chainId,
        tokenId: ARC_TESTNET_NATIVE_USDC,
      });
    } catch (e) {
      return stop(
        "simulate",
        "CIRCLE_FEE",
        `${publicError(e, "fee unavailable")} Nothing was sent.`,
      );
    }
  }
  let gas: bigint;
  let maxFee: bigint;
  let nonce: number;
  try {
    const block = await client.getBlock({ blockTag: "latest" });
    const local = localMaxFee(block.baseFeePerGas);
    if (local === null) {
      return stop("simulate", "FEE_CEILING", "The network fee is above the desk's ceiling.");
    }
    maxFee = circleFee ? circleFee.maxFeePerGas : local;
    [gas, nonce] = await Promise.all([
      memo
        ? client.estimateGas({ account: from, to: MEMO_CONTRACT, value: 0n, data: memo.calldata })
        : client.estimateGas({ account: from, to, value: amountWei, data: "0x" }),
      client.getTransactionCount({ address: from, blockTag: "pending" }),
    ]);
    if (memo && gas > MEMO_GAS_MAX) {
      return stop(
        "simulate",
        "GAS_UNEXPECTED",
        `A memo payment should not need ${gas} gas. Nothing was signed.`,
      );
    }
    const worst = gas * maxFee;
    if (balance < amountWei + worst) {
      return stop(
        "simulate",
        "INSUFFICIENT_FUNDS",
        `Balance ${formatUsdc(balance)} cannot cover ${formatUsdc(amountWei)} plus ${formatUsdc(worst)} gas.`,
      );
    }
    emit(
      "ok",
      "simulate",
      "Dry run passed",
      circleFee
        ? `The operator simulated it: ${gas} gas. Circle's low fee: ${formatGwei(circleFee.baseFeePerGas)} gwei base + ${formatGwei(circleFee.priorityFeePerGas)} gwei priority, at most ${formatGwei(circleFee.maxFeePerGas)} gwei per gas, so at most ${formatUsdc(worst)} in fees, held back from the balance.`
        : `The operator simulated it: ${gas} gas, at most ${formatUsdc(worst)} in fees.`,
      {
        gas: gas.toString(),
        maxFee: formatUsdc(worst),
        nonce: String(nonce),
        ...(circleFee
          ? {
              feeSource: "Circle low (ARC-TESTNET)",
              baseFeeGwei: formatGwei(circleFee.baseFeePerGas),
              priorityFeeGwei: formatGwei(circleFee.priorityFeePerGas),
              maxFeeGwei: formatGwei(circleFee.maxFeePerGas),
            }
          : {}),
      },
    );
  } catch (e) {
    return networkFailed(e)
      ? stop("simulate", "RPC", `${publicError(e, "rpc failed")} Nothing was sent.`)
      : stop("simulate", "SIMULATION_FAILED", publicError(e, "simulation failed"));
  }

  // 6 · sign. Circle wallets: Circle signs and broadcasts; the request is sealed first.
  if (circle.mode === "on" && circleFee) {
    let request: CircleTransferRequest | CircleMemoRequest;
    const intent = {
      from: wallet,
      valueWei: amountWei,
      gas,
      maxFeePerGas: circleFee.maxFeePerGas,
      priorityFeePerGas: circleFee.priorityFeePerGas,
      requestId: input.requestId,
    };
    try {
      request = memo
        ? memoRequest({ ...intent, memoId: memo.memoId, memoText: memo.text }, circle.config)
            .request
        : transferRequest(intent, circle.config);
    } catch (e) {
      return stop("sign", "SIGN_FAILED", publicError(e, "request refused"));
    }
    const pending: SettlementRecord = {
      id: input.requestId,
      at: new Date().toISOString(),
      wallet,
      from,
      to,
      amount: formatUsdc(amountWei),
      amountWei: amountWei.toString(),
      txHash: null,
      signer: "circle",
      maxFeeWei: maxFee.toString(),
      priorityFeeWei: circleFee.priorityFeePerGas.toString(),
      circle: { request, id: null, state: null },
      ...(memo
        ? {
            call: {
              to: MEMO_CONTRACT,
              data: memo.calldata,
              memo: { memoId: memo.memoId, inner: memo.inner, text: memo.text },
            },
          }
        : {}),
      status: "submitted",
      blockNumber: null,
      blockHash: null,
      gasUsed: null,
      gasUsdc: null,
      explorerUrl: "",
      proven: false,
      final: false,
      operators: [],
      checks: [],
    };
    return signWithCircle(pending, emit);
  }

  // 6 · local key. Write ahead first: the request, with its nonce, gas and fee pinned, is in the
  // journal before the key is used. A crash or reload after this point resumes from these values.
  const pinned: SettlementRecord = {
    id: input.requestId,
    at: new Date().toISOString(),
    wallet,
    from,
    to,
    amount: formatUsdc(amountWei),
    amountWei: amountWei.toString(),
    txHash: null,
    signer: "local",
    maxFeeWei: maxFee.toString(),
    nonce,
    gas: gas.toString(),
    ...(memo
      ? {
          call: {
            to: MEMO_CONTRACT,
            data: memo.calldata,
            memo: { memoId: memo.memoId, inner: memo.inner, text: memo.text },
          },
        }
      : {}),
    status: "signing",
    blockNumber: null,
    blockHash: null,
    gasUsed: null,
    gasUsdc: null,
    explorerUrl: "",
    proven: false,
    final: false,
    operators: [],
    checks: [],
  };
  try {
    seal(pinned);
  } catch (e) {
    return stop("sign", "JOURNAL_WRITE", `${publicError(e)} Nothing was signed.`);
  }
  return signLocal(pinned, { nonce, gas, maxFeePerGas: maxFee }, emit);
}

/**
 * Sign a pinned request with the local key, seal the bytes, then broadcast and prove. Used for a
 * first send and for a resume: with the same nonce, gas and fee the signature is the same
 * (RFC 6979), so a resume yields the very same transaction, never a second one.
 */
async function signLocal(
  rec: SettlementRecord,
  pin: { nonce: number; gas: bigint; maxFeePerGas: bigint },
  emit: Emit,
): Promise<Outcome> {
  const stop = (stage: RailStage, code: string, detail: string): Outcome => {
    emit("fail", stage, code, detail);
    return { ok: false, code, error: detail };
  };
  let signed: Awaited<ReturnType<typeof signTransfer>>;
  try {
    const t = {
      from: rec.wallet,
      valueWei: BigInt(rec.amountWei),
      gas: pin.gas,
      maxFeePerGas: pin.maxFeePerGas,
      nonce: pin.nonce,
    };
    if (rec.call) {
      const m = await signMemoPayment({
        ...t,
        memoId: rec.call.memo.memoId,
        memoText: rec.call.memo.text,
      });
      if (m.calldata.toLowerCase() !== rec.call.data.toLowerCase()) {
        return stop(
          "sign",
          "SIGN_MISMATCH",
          "The re-derived memo call differs from the one recorded. Nothing was sent.",
        );
      }
      signed = m;
    } else {
      signed = await signTransfer(t);
    }
  } catch (e) {
    return stop("sign", "SIGN_FAILED", publicError(e, "sign failed"));
  }
  if (signed.to.toLowerCase() !== rec.to.toLowerCase()) {
    return stop(
      "sign",
      "SIGN_MISMATCH",
      "The signed recipient differs from the one recorded. Nothing was sent.",
    );
  }
  const record: SentRecord = {
    ...rec,
    at: new Date().toISOString(),
    txHash: signed.hash,
    raw: signed.raw,
    status: "signed",
    explorerUrl: `${ARC_EXPLORER}/tx/${signed.hash}`,
  };
  try {
    seal(record);
  } catch (e) {
    return stop(
      "sign",
      "JOURNAL_WRITE",
      `${publicError(e)} The signed bytes were discarded, not sent.`,
    );
  }
  emit(
    "ok",
    "sign",
    "Signed and sealed",
    "Signed once. The hash is fixed and written to the journal before any node sees it.",
    { hash: signed.hash },
  );
  return settle(record, emit);
}

let circleWalletsChecked = false;

/**
 * Stage 6 with Circle wallets. The request (with its idempotency key) is sealed before Circle is
 * called; once Circle gives an id it is sealed too, and from then on the transfer is only followed,
 * never created again. If the Circle settings have gone, it refuses: it never falls back to local keys.
 */
async function signWithCircle(rec: SettlementRecord, emit: Emit): Promise<Outcome> {
  const setting = circleSetting();
  if (setting.mode !== "on" || !rec.circle) {
    emit(
      "fail",
      "sign",
      "CIRCLE_CONFIG",
      "This transfer belongs to Circle wallets, which are not configured now. Nothing was signed locally.",
    );
    return {
      ok: false,
      code: "CIRCLE_CONFIG",
      error: "Circle wallets are not configured.",
      settlement: hasHash(rec) ? rec : undefined,
    };
  }
  const api = circleApi(setting.config);
  if (!circleWalletsChecked) {
    const problem = await checkWallets(setting.config, api).catch((e: unknown) =>
      e instanceof Error ? e.message : "Circle could not be reached.",
    );
    if (problem) {
      emit("fail", "sign", "CIRCLE_WALLETS", `${problem} Nothing was sent.`);
      return { ok: false, code: "CIRCLE_WALLETS", error: problem };
    }
    circleWalletsChecked = true;
  }
  let current = rec;
  const circleState = current.circle!;
  emit(
    "info",
    "sign",
    "Sending to Circle",
    "Circle signs from the desk's Circle wallet and broadcasts. The request and its idempotency key are sealed first, so a retry can never pay twice.",
    { idempotencyKey: circleState.request.idempotencyKey },
  );
  let outcome: Awaited<ReturnType<typeof driveCircleTransfer>>;
  try {
    outcome = await driveCircleTransfer(
      {
        api,
        seal: (what, id) => {
          current = {
            ...current,
            at: new Date().toISOString(),
            status: "submitted",
            circle: {
              ...circleState,
              id: id ?? current.circle!.id,
              state: what === "id" ? "INITIATED" : null,
            },
          };
          seal(current);
        },
        now: Date.now,
        sleep: (ms) => sleep(ms).then(() => undefined),
        timeoutMs: 45_000,
      },
      { request: circleState.request, circleId: circleState.id },
    );
  } catch (e) {
    // Circle's errors arrive already reduced to a fixed sentence; journal errors go through the scrub.
    const detail = publicError(e, "Circle could not be reached.");
    emit(
      "fail",
      "sign",
      "CIRCLE",
      `${detail} Retrying sends the same request, so it can never pay twice.`,
    );
    return { ok: false, code: "CIRCLE", error: detail };
  }
  if (outcome.kind === "failed") {
    const ended: SettlementRecord = {
      ...current,
      at: new Date().toISOString(),
      status: "dropped",
      circle: { ...current.circle!, state: outcome.state },
    };
    seal(ended);
    emit(
      "fail",
      "sign",
      "CIRCLE_" + outcome.state,
      `Circle ended this transfer as ${outcome.state} (${outcome.reason}). It was not broadcast.`,
    );
    return { ok: false, code: "DROPPED", error: `Circle: ${outcome.state}` };
  }
  if (outcome.kind === "pending") {
    emit(
      "info",
      "sign",
      "With Circle",
      `Circle has it (${outcome.state}) but has not broadcast it yet. Retry follows the same transfer.`,
    );
    return {
      ok: false,
      code: "PENDING",
      error: "Waiting for Circle to broadcast",
    };
  }
  const sent: SentRecord = {
    ...current,
    at: new Date().toISOString(),
    txHash: outcome.txHash,
    explorerUrl: `${ARC_EXPLORER}/tx/${outcome.txHash}`,
    status: "pending",
    circle: { ...current.circle!, id: outcome.circleId, state: outcome.state },
  };
  seal(sent);
  emit(
    "ok",
    "sign",
    "Signed by Circle",
    "Circle signed and broadcast it. The proof below checks it is exactly the transfer we asked for.",
    {
      hash: outcome.txHash,
      circle: outcome.circleId,
    },
  );
  return settle(sent, emit);
}

/**
 * Nothing on chain for the sealed hash. Circle can replace a stuck transaction, which changes the
 * hash, so re-read Circle before calling it anything. Only Circle's terminal states end it.
 */
async function followCircle(rec: SentRecord, emit: Emit): Promise<Outcome> {
  const setting = circleSetting();
  if (setting.mode === "on" && rec.circle?.id) {
    try {
      const tx = await circleApi(setting.config).getTransaction(rec.circle.id);
      if (tx.txHash && tx.txHash.toLowerCase() !== rec.txHash?.toLowerCase()) {
        const moved: SentRecord = {
          ...rec,
          at: new Date().toISOString(),
          txHash: tx.txHash,
          explorerUrl: `${ARC_EXPLORER}/tx/${tx.txHash}`,
          circle: { ...rec.circle, state: tx.state },
        };
        seal(moved);
        emit(
          "info",
          "block",
          "Hash changed",
          `Circle replaced the transaction; it is now ${tx.txHash}. Retry proves the new one.`,
          { hash: tx.txHash },
        );
        return {
          ok: false,
          code: "PENDING",
          error: "Circle replaced the transaction",
          settlement: moved,
        };
      }
      if (!tx.txHash && ["FAILED", "DENIED", "CANCELLED"].includes(tx.state)) {
        const ended: SentRecord = {
          ...rec,
          at: new Date().toISOString(),
          status: "dropped",
          circle: { ...rec.circle, state: tx.state },
        };
        seal(ended);
        emit("fail", "block", "Dropped", `Circle ended this transfer as ${tx.state}.`);
        return { ok: false, code: "DROPPED", error: `Circle: ${tx.state}`, settlement: ended };
      }
    } catch {
      /* Circle unreachable: report as still pending below */
    }
  }
  emit(
    "fail",
    "block",
    "Not in a block yet",
    "No operator has a receipt yet. Retry follows the same Circle transfer; it never pays twice.",
  );
  return { ok: false, code: "PENDING", error: "Waiting for inclusion", settlement: rec };
}

/** Send the same signed bytes to every operator. Safe to repeat: a node keeps one copy per hash. */
async function broadcast(rec: SettlementRecord): Promise<string[]> {
  const sent = await Promise.all(
    ARC_WITNESS_RPCS.map(async ({ provider, url }): Promise<string | null> => {
      try {
        const got = await clientFor(url).sendRawTransaction({ serializedTransaction: rec.raw! });
        return got.toLowerCase() === rec.txHash?.toLowerCase() ? provider : null;
      } catch (e) {
        return /already known|already imported|known transaction/i.test(String(e))
          ? provider
          : null;
      }
    }),
  );
  return sent.filter((p): p is string => p !== null);
}

/** Everything after the signature. Shared by a first run, a retry and a restart. */
async function settle(rec: SentRecord, emit: Emit): Promise<Outcome> {
  const hash: Hex = rec.txHash;
  const expected = expectationOf(rec);
  let evidence = await gatherEvidence(hash).catch(() => null);
  if (!evidence && rec.raw) {
    const accepted = await broadcast(rec);
    if (accepted.length > 0) {
      if (rec.status === "signed") seal({ ...rec, status: "pending", at: rec.at });
      const latest = records.get(rec.id);
      if (latest && hasHash(latest)) rec = latest;
      emit(
        "ok",
        "sign",
        "Broadcast",
        `${accepted.length} of ${ARC_WITNESS_RPCS.length} operators accepted the exact hash.`,
        {
          hash,
          accepted: accepted.join(", "),
        },
      );
    } else {
      emit(
        "info",
        "sign",
        "Broadcast",
        "No operator confirmed acceptance yet. Looking for the hash on chain.",
      );
    }
  }

  // 7 · block   8 · proof
  let verdict: Verdict | null = null;
  let included = false;
  const deadline = Date.now() + 45_000;
  for (;;) {
    evidence ??= await gatherEvidence(hash).catch(() => null);
    if (evidence) {
      verdict = await verifyEvidence(evidence, expected);
      if (!included) {
        included = true;
        emit(
          verdict.status === "reverted" ? "fail" : "ok",
          "block",
          verdict.status === "reverted" ? "Reverted" : "In a block",
          `Block ${verdict.blockNumber}, position ${evidence.index + 1} of ${evidence.blockTransactions.length}. One operator's word is not settlement.`,
          { block: verdict.blockNumber, blockHash: verdict.blockHash, status: verdict.status },
        );
      }
      if (verdict.agreeing.length >= 2 || verdict.dissenting.length > 0) break;
    }
    if (Date.now() >= deadline) break;
    evidence = null;
    await sleep(600);
  }

  if (!evidence || !verdict) {
    if (!rec.raw) return followCircle(rec, emit);
    const nonce = parseTransaction(rec.raw as TransactionSerialized).nonce ?? 0;
    const used = await healthyRpc()
      .then(({ client }) => client.getTransactionCount({ address: rec.from as Hex }))
      .catch(() => null);
    if (used !== null && used > nonce) {
      const dropped: SentRecord = { ...rec, status: "dropped", at: new Date().toISOString() };
      seal(dropped);
      emit(
        "fail",
        "block",
        "Dropped",
        "The chain used this nonce for something else. These bytes can never land. Run again for a new transfer.",
      );
      return { ok: false, code: "DROPPED", error: "Superseded on chain", settlement: dropped };
    }
    emit(
      "fail",
      "block",
      "Not in a block yet",
      "No operator has a receipt. Retry re-sends the same bytes; it never signs again.",
    );
    return { ok: false, code: "PENDING", error: "Waiting for inclusion", settlement: rec };
  }

  for (const c of verdict.checks) {
    if (c.id === "final" && !c.ok) emit("info", "proof", c.label, c.detail);
    else emit(c.ok ? "ok" : "fail", "proof", c.label, c.detail);
  }
  saveEvidence(evidence);
  const receipt = evidence.blockReceipts[evidence.index]!;
  const before =
    evidence.index > 0 ? BigInt(evidence.blockReceipts[evidence.index - 1]!.cumulativeGasUsed) : 0n;
  const gasUsed = BigInt(receipt.cumulativeGasUsed) - before;
  // The fee actually paid per gas: min(max fee, base + priority), from what was signed.
  const signed = rec.raw ? parseTransaction(rec.raw as TransactionSerialized) : undefined;
  const price = paidPerGas({
    maxFee: signed ? signed.maxFeePerGas : rec.maxFeeWei ? BigInt(rec.maxFeeWei) : undefined,
    priority: signed
      ? (signed.maxPriorityFeePerGas ?? 0n)
      : rec.priorityFeeWei
        ? BigInt(rec.priorityFeeWei)
        : 0n,
    base: BigInt(evidence.header.baseFeePerGas ?? 0),
  });
  const next: SentRecord = {
    ...rec,
    at: new Date().toISOString(),
    status: verdict.status === "unknown" ? "pending" : verdict.status,
    blockNumber: verdict.blockNumber,
    blockHash: verdict.blockHash,
    gasUsed: gasUsed.toString(),
    gasUsdc: formatUsdc(gasUsed * price),
    proven: verdict.proven && verdict.status === "success",
    final: verdict.final,
    operators: verdict.agreeing,
    checks: verdict.checks,
  };
  seal(next);
  if (verdict.status === "reverted") {
    return {
      ok: false,
      code: "REVERTED",
      error: "The transfer reverted on chain.",
      settlement: next,
    };
  }
  if (!next.proven) {
    const why = verdict.checks.find((c) => !c.ok && c.id !== "final");
    return {
      ok: false,
      code: "UNPROVEN",
      error: why?.detail ?? "Not proven yet.",
      settlement: next,
    };
  }
  emit(
    "ok",
    "proof",
    "Settled",
    `Proven locally and placed in block ${next.blockNumber} by ${next.operators.length} independent operators${next.final ? ", and the chain reports it final" : ""}.`,
    {
      operators: next.operators.join(", "),
      gas: next.gasUsdc ?? "",
    },
  );
  return { ok: true, settlement: next };
}

export async function sweepReceiver(
  requestId?: string,
  ack?: boolean,
  onStep?: (step: TraceStep) => void,
): Promise<SendResult> {
  let amount = "0";
  try {
    const { client } = await healthyRpc();
    const balance = await client.getBalance({ address: addresses().receiver });
    // Circle wallets: hold back gas at Circle's low fee, which can be above the fixed reserve.
    const circle = circleSetting();
    const reserve =
      circle.mode === "on"
        ? circleGasReserve(
            (
              await readCircleLowFee(circleApi(circle.config), {
                chainId: await client.getChainId(),
                tokenId: ARC_TESTNET_NATIVE_USDC,
              })
            ).maxFeePerGas,
          )
        : undefined;
    const planned = sweepAmount(balance, hourSpent(), reserve);
    if (planned.ok) amount = formatUsdc(planned.amountWei);
  } catch {
    /* the run itself reports the RPC failure */
  }
  return sendTestnet({ from: "receiver", amount, requestId, ack }, onStep);
}

/** Finish anything a previous process signed but did not see settle. */
export async function recover(): Promise<number> {
  syncFromDisk();
  // A local request recorded before signing ("signing") is not picked up here: its bytes never
  // reached a node (they are sealed as "signed" before any broadcast). It resumes only when the
  // same request id is sent again, from its pinned nonce.
  const open = [...records.values()].filter(autoResumable);
  if (!open.length) return 0;
  const quiet = () => undefined;
  for (const { id } of open) {
    await serial(async () => {
      let release: (() => void) | null = null;
      try {
        release = await acquireSendLock(DATA_DIR);
        syncFromDisk();
        const rec = records.get(id);
        if (!rec || !autoResumable(rec)) return;
        // A Circle request without a hash is followed through Circle (same key, never a second payment).
        await (hasHash(rec) ? settle(rec, quiet) : signWithCircle(rec, quiet));
      } catch {
        /* the next start or the next send of this id tries again */
      } finally {
        release?.();
        forgetChainSpend();
      }
    });
  }
  return open.length;
}
void recover();
