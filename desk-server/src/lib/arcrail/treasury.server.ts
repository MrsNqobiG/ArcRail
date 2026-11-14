import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { randomBytes } from "node:crypto";
import { join, resolve } from "node:path";
import { createWalletClient, http, isAddress, keccak256, type Hex, type PublicClient } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { ARC_EXPLORER, ARC_FAUCET, ARC_RPCS, arcTestnet } from "./arc-chain.ts";
import { corroborate, collectWitnesses, healthyRpc } from "./rpc.ts";
import {
  ARC_TESTNET_CHAIN_ID,
  GAS_RESERVE_WEI,
  HOUR_CAP_WEI,
  LEGAL_NOTICE,
  LEGAL_POINTS,
  MAX_TRANSFER_WEI,
  SANCTIONS_AS_OF,
  formatUsdc,
  parseUsdc,
  reviewTransfer,
  sweepAmount,
} from "./policy.ts";
import { summariseWitnesses, sameReceipt, type ReceiptBody } from "./witness.ts";
import { applyEvent } from "./engine.ts";
import { db } from "./memory.ts";

/** Server-only state. Defaults to `.data/` under the process root (gitignored). Override with ARC_DATA_DIR. */
const DATA_DIR = resolve(process.env.ARC_DATA_DIR?.trim() || join(process.cwd(), ".data"));
const KEY_FILE = join(DATA_DIR, "arc-keys.json");
const LOG_FILE = join(DATA_DIR, "settlements.jsonl");
const FEE_FLOOR = 20_000_000_000n;
const FEE_CEILING = 20_000_000_000_000n;

export type RailStage =
  "notice" | "screen" | "pin" | "funds" | "simulate" | "broadcast" | "include" | "corroborate";

export interface TraceStep {
  at: string;
  level: "info" | "ok" | "fail";
  stage: RailStage;
  title: string;
  detail: string;
  /** Values the server actually observed. The screen must not invent these. */
  facts?: Record<string, string>;
}

/** The title is written by this file. The stage is what the desk draws, so the screen cannot invent a step. */
export function inferStage(title: string): RailStage {
  const t = title.toLowerCase();
  if (t.includes("notice")) return "notice";
  if (t.includes("chain") || t === "rpc" || t.includes("mainnet")) return "pin";
  if (
    t.includes("balance") ||
    t.includes("insufficient") ||
    t.includes("nothing_to_sweep") ||
    t.includes("fund")
  ) {
    return "funds";
  }
  if (t.includes("simul") || t.includes("fee")) return "simulate";
  if (t.includes("signing") || t.includes("broadcast") || t.includes("in flight") || t === "replay")
    return "broadcast";
  if (t.includes("receipt") || t.includes("revert") || t.includes("mismatch")) return "include";
  if (
    t.includes("second") ||
    t.includes("explorer") ||
    t.includes("provider") ||
    t.includes("corrobor") ||
    t.includes("ledger") ||
    t.includes("already") ||
    t.includes("source") ||
    t.includes("recheck")
  ) {
    return "corroborate";
  }
  return "screen";
}

export interface SettlementRecord {
  id: string;
  at: string;
  from: string;
  to: string;
  amount: string;
  amountWei: string;
  txHash: string;
  blockNumber: string | null;
  status: "success" | "reverted" | "pending" | "dropped";
  gasUsed: string | null;
  gasUsdc: string | null;
  paymentId: string | null;
  attached: boolean;
  explorerUrl: string;
  providers: string[];
  corroborated: boolean;
}

interface Keys {
  desk: Hex;
  receiver: Hex;
}

const spends: { at: number; wei: bigint }[] = [];
const byRequest = new Map<string, SettlementRecord>();
const byPayment = new Map<string, SettlementRecord>();
let sendLock: Promise<unknown> = Promise.resolve();
let memoryKeys: Keys | null = null;
let keyStore: "disk" | "memory" | "env" = "memory";
/** One send holds the lock, so a single reporter cannot cross transfers. */
let liveReporter: ((step: TraceStep) => void) | null = null;
let liveJobId: string | null = null;

export interface LiveJob {
  id: string;
  steps: TraceStep[];
  result?: SendResult;
  updated: number;
}

const jobs = new Map<string, LiveJob>();

export function readJob(id: string): LiveJob | null {
  const job = jobs.get(id.slice(0, 80));
  if (!job) return null;
  return { id: job.id, steps: job.steps.slice(), result: job.result, updated: job.updated };
}

function touchJob(id: string, step?: TraceStep, result?: SendResult) {
  const key = id.slice(0, 80);
  let job = jobs.get(key);
  if (!job) {
    job = { id: key, steps: [], updated: Date.now() };
    jobs.set(key, job);
  }
  if (step) job.steps.push(step);
  if (result) job.result = result;
  job.updated = Date.now();
  if (jobs.size > 48) {
    const oldest = [...jobs.values()].sort((a, b) => a.updated - b.updated)[0];
    if (oldest && oldest.id !== key) jobs.delete(oldest.id);
  }
}

function lock<T>(fn: () => Promise<T>): Promise<T> {
  const run = sendLock.then(fn, fn);
  sendLock = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function isPriv(value: unknown): value is Hex {
  return typeof value === "string" && /^0x[0-9a-fA-F]{64}$/.test(value);
}

/** Exception text can echo a key. A hash we choose to publish is written by us, not taken from here. */
function publicError(e: unknown, fallback = "failed"): string {
  const msg = e instanceof Error ? e.message : fallback;
  return msg.replace(/0x[0-9a-fA-F]{64}\b/g, "0x[redacted]").slice(0, 400);
}

function loadKeys(): Keys {
  if (memoryKeys) return memoryKeys;
  const envDesk = process.env.ARC_DESK_KEY;
  const envRecv = process.env.ARC_RECEIVER_KEY;
  if (envDesk || envRecv) {
    if (!isPriv(envDesk) || !isPriv(envRecv)) {
      throw new Error(
        "Server key configuration is incomplete. Nothing was signed and no new key was written.",
      );
    }
    memoryKeys = { desk: envDesk, receiver: envRecv };
    keyStore = "env";
    return memoryKeys;
  }
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    if (existsSync(KEY_FILE)) {
      const parsed = JSON.parse(readFileSync(KEY_FILE, "utf8")) as Keys;
      if (!isPriv(parsed.desk) || !isPriv(parsed.receiver)) {
        throw new Error("The key file is present but unreadable. It was not overwritten.");
      }
      try {
        chmodSync(KEY_FILE, 0o600);
      } catch {
        /* the mode is already as tight as the volume allows */
      }
      memoryKeys = { desk: parsed.desk, receiver: parsed.receiver };
      keyStore = "disk";
      return memoryKeys;
    }
    const fresh: Keys = { desk: generatePrivateKey(), receiver: generatePrivateKey() };
    writeFileSync(KEY_FILE, JSON.stringify(fresh), { mode: 0o600 });
    try {
      chmodSync(KEY_FILE, 0o600);
    } catch {
      /* ignore */
    }
    memoryKeys = fresh;
    keyStore = "disk";
    return fresh;
  } catch (e) {
    if (e instanceof Error && e.message.startsWith("The key file")) throw e;
    memoryKeys = { desk: generatePrivateKey(), receiver: generatePrivateKey() };
    keyStore = "memory";
    return memoryKeys;
  }
}

function accounts() {
  const keys = loadKeys();
  return {
    desk: privateKeyToAccount(keys.desk),
    receiver: privateKeyToAccount(keys.receiver),
  };
}

function readLog(): SettlementRecord[] {
  if (!existsSync(LOG_FILE)) return [];
  const out: SettlementRecord[] = [];
  try {
    for (const line of readFileSync(LOG_FILE, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        out.push(JSON.parse(line) as SettlementRecord);
      } catch {
        /* torn line */
      }
    }
  } catch {
    return [];
  }
  return out;
}

function hourSpent(): bigint {
  const cut = Date.now() - 60 * 60 * 1000;
  const seen = new Set<string>();
  let logged = 0n;
  for (const r of readLog()) {
    if (r.status !== "success" || !r.txHash || seen.has(r.txHash)) continue;
    seen.add(r.txHash);
    if (Number.isNaN(Date.parse(r.at)) || Date.parse(r.at) < cut) continue;
    try {
      logged += BigInt(r.amountWei || "0");
    } catch {
      /* a torn line is not spend */
    }
  }
  const mem = spends.filter((s) => s.at >= cut).reduce((a, s) => a + s.wei, 0n);
  return logged > mem ? logged : mem;
}

function remember(
  rec: SettlementRecord,
  wei: bigint,
  requestId?: string,
  paymentId?: string | null,
) {
  if (rec.status === "success" && wei > 0n) spends.push({ at: Date.now(), wei });
  if (requestId) byRequest.set(requestId, rec);
  if (paymentId) byPayment.set(paymentId, rec);
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    appendFileSync(LOG_FILE, `${JSON.stringify(rec)}\n`);
  } catch {
    /* read-only filesystem: the in-memory log still serves this process */
  }
}

function loadLog() {
  for (const rec of readLog()) {
    if (rec.id) byRequest.set(rec.id, rec);
    if (rec.paymentId) byPayment.set(rec.paymentId, rec);
  }
}
loadLog();

function findInFlight(from: string, to: string, amountWei: bigint): SettlementRecord | undefined {
  const want = amountWei.toString();
  const latest = new Map<string, SettlementRecord>();
  for (const rec of [...byRequest.values(), ...readLog()]) {
    if (!rec.txHash) continue;
    const prev = latest.get(rec.txHash);
    if (!prev || Date.parse(rec.at) >= Date.parse(prev.at)) latest.set(rec.txHash, rec);
  }
  let best: SettlementRecord | undefined;
  for (const rec of latest.values()) {
    if (rec.status === "reverted" || rec.status === "dropped") continue;
    if (rec.from.toLowerCase() !== from.toLowerCase()) continue;
    if (rec.to.toLowerCase() !== to.toLowerCase()) continue;
    if (rec.amountWei !== want) continue;
    if (!best || Date.parse(rec.at) > Date.parse(best.at)) best = rec;
  }
  return best;
}

function step(
  trace: TraceStep[],
  level: TraceStep["level"],
  title: string,
  detail: string,
  stage?: RailStage,
  facts?: Record<string, string>,
) {
  const row: TraceStep = {
    at: new Date().toISOString(),
    level,
    stage: stage ?? inferStage(title),
    title,
    detail,
    ...(facts ? { facts } : {}),
  };
  trace.push(row);
  if (liveJobId) touchJob(liveJobId, row);
  try {
    liveReporter?.(row);
  } catch {
    /* the browser can disconnect; the transfer still finishes */
  }
}

async function head(client: PublicClient) {
  const [chainId, block] = await Promise.all([
    client.getChainId(),
    client.getBlock({ blockTag: "latest" }),
  ]);
  return {
    chainId,
    chainIdOk: chainId === ARC_TESTNET_CHAIN_ID,
    blockNumber: block.number.toString(),
    blockHash: block.hash,
    ageSeconds: Math.max(0, Math.floor(Date.now() / 1000) - Number(block.timestamp)),
    txCount: block.transactions.length,
    baseFeeGwei: block.baseFeePerGas ? (Number(block.baseFeePerGas) / 1e9).toFixed(3) : null,
  };
}

let statusCache: { at: number; value: Awaited<ReturnType<typeof loadStatus>> } | null = null;

export async function treasuryStatus(fresh = false) {
  if (!fresh && statusCache && Date.now() - statusCache.at < 4_000) return statusCache.value;
  const value = await loadStatus();
  statusCache = { at: Date.now(), value };
  return value;
}

async function loadStatus() {
  const { desk, receiver } = accounts();
  let chain: Awaited<ReturnType<typeof head>> | null = null;
  let rpc: string = ARC_RPCS[0];
  let error: string | undefined;
  let deskBal = 0n;
  let recvBal = 0n;
  try {
    const healthy = await healthyRpc();
    rpc = healthy.url;
    chain = await head(healthy.client);
    if (!chain.chainIdOk)
      throw new Error(`RPC reported chain ${chain.chainId}, not ${ARC_TESTNET_CHAIN_ID}`);
    [deskBal, recvBal] = await Promise.all([
      healthy.client.getBalance({ address: desk.address }),
      healthy.client.getBalance({ address: receiver.address }),
    ]);
  } catch (e) {
    error = publicError(e, "rpc failed");
  }
  const byHash = new Map<string, SettlementRecord>();
  for (const rec of readLog()) if (rec.txHash) byHash.set(rec.txHash, rec);
  const recent = [...byHash.values()]
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .slice(0, 12);
  return {
    mode: "testnet-broadcast" as const,
    mainnet: "disabled" as const,
    network: "Arc Testnet",
    rpc,
    explorer: ARC_EXPLORER,
    faucet: ARC_FAUCET,
    legal: LEGAL_NOTICE,
    legalPoints: LEGAL_POINTS,
    sanctionsAsOf: SANCTIONS_AS_OF,
    keyStore,
    chain,
    error,
    caps: {
      perTx: formatUsdc(MAX_TRANSFER_WEI),
      perHour: formatUsdc(HOUR_CAP_WEI),
      gasReserve: formatUsdc(GAS_RESERVE_WEI),
      spentThisHour: formatUsdc(hourSpent()),
    },
    desk: {
      address: desk.address,
      balance: formatUsdc(deskBal),
      balanceWei: deskBal.toString(),
      funded: deskBal > GAS_RESERVE_WEI,
    },
    receiver: {
      address: receiver.address,
      balance: formatUsdc(recvBal),
      balanceWei: recvBal.toString(),
    },
    settlements: recent,
    rules: [
      "EIP-1559 type-2 only. Chain id 5042002 is baked into the signature. Chain 5042 is refused.",
      "Empty calldata. Native USDC value transfer. No contract call.",
      "Destination is only the desk’s other wallet. A third-party address is refused.",
      "Cap 1 USDC per transfer, 5 USDC per hour, 0.002 USDC held back for gas.",
      "A second operator, or the public explorer together with an RPC, must return the same receipt before the ledger is told the payment settled.",
      "Private keys stay on this server. The API never returns them.",
    ],
  };
}

export interface SendInput {
  to?: string;
  amount?: string;
  paymentId?: string | null;
  requestId?: string;
  from?: "desk" | "receiver";
  /** Operator confirmed the testnet notice. Required before any signature. */
  ack?: boolean;
}

export interface SendResult {
  ok: boolean;
  code?: string;
  error?: string;
  trace: TraceStep[];
  settlement?: SettlementRecord;
  replay?: boolean;
}

export interface PreviewResult {
  ok: boolean;
  code?: string;
  detail: string;
  wouldSign: false;
  balance?: string;
}

/** Read-only. Never signs, never broadcasts. */
export async function previewSend(input: SendInput): Promise<PreviewResult> {
  const { desk, receiver } = accounts();
  const source = input.from === "receiver" ? receiver : desk;
  const peer = source === desk ? receiver.address : desk.address;
  const dest = (input.to ?? peer).trim();
  let amountWei: bigint;
  try {
    amountWei = parseUsdc(input.amount ?? "0.01");
  } catch (e) {
    return {
      ok: false,
      wouldSign: false,
      code: "AMOUNT_NOT_REPRESENTABLE",
      detail: publicError(e, "bad amount"),
    };
  }
  let balance = 0n;
  try {
    const healthy = await healthyRpc();
    const chainId = await healthy.client.getChainId();
    if (chainId !== ARC_TESTNET_CHAIN_ID) {
      return {
        ok: false,
        wouldSign: false,
        code: "CHAIN_PIN",
        detail: `RPC reported chain ${chainId}. Only ${ARC_TESTNET_CHAIN_ID} can be signed. Nothing was signed.`,
      };
    }
    balance = await healthy.client.getBalance({ address: source.address });
  } catch (e) {
    return {
      ok: false,
      wouldSign: false,
      code: "RPC",
      detail: publicError(e, "rpc failed"),
    };
  }
  const review = reviewTransfer({
    chainId: ARC_TESTNET_CHAIN_ID,
    from: source.address,
    to: dest,
    amountWei,
    balanceWei: balance,
    data: "0x",
    spentThisHourWei: hourSpent(),
    allowedPeers: [peer],
  });
  if (!review.ok) {
    return {
      ok: false,
      wouldSign: false,
      code: review.code,
      detail: review.detail,
      balance: formatUsdc(balance),
    };
  }
  return {
    ok: true,
    wouldSign: false,
    balance: formatUsdc(balance),
    detail: `${formatUsdc(amountWei)} testnet USDC can be signed from this balance of ${formatUsdc(balance)}. Nothing has been signed yet.`,
  };
}

export function sendTestnet(
  input: SendInput,
  onStep?: (step: TraceStep) => void,
): Promise<SendResult> {
  return lock(async () => {
    liveReporter = onStep ?? null;
    liveJobId = input.requestId?.slice(0, 80) || null;
    if (liveJobId) touchJob(liveJobId);
    try {
      const result = await sendInner(input);
      if (liveJobId) touchJob(liveJobId, undefined, result);
      return result;
    } finally {
      liveReporter = null;
      liveJobId = null;
    }
  });
}

async function sendInner(input: SendInput): Promise<SendResult> {
  const trace: TraceStep[] = [];
  if (input.ack !== true) {
    step(
      trace,
      "fail",
      "Notice",
      "The testnet notice was not confirmed. Nothing was signed.",
      "notice",
    );
    return {
      ok: false,
      code: "ACK_REQUIRED",
      error: "Confirm the testnet notice before a signature is created.",
      trace,
    };
  }
  step(
    trace,
    "ok",
    "Notice",
    "Testnet notice confirmed. These tokens are not money, not legal tender, and not an NPS Act payment. The key is still unused.",
    "notice",
    { chainId: String(ARC_TESTNET_CHAIN_ID) },
  );
  const requestId = input.requestId?.slice(0, 80) || randomBytes(8).toString("hex");
  const prior = byRequest.get(requestId);
  if (prior?.txHash && prior.status !== "reverted" && prior.status !== "dropped") {
    if (prior.status === "success" && prior.corroborated) {
      step(trace, "ok", "Replay", "Same request id. No second transaction.");
      return { ok: true, replay: true, trace, settlement: prior };
    }
    return reconfirm(prior, trace);
  }
  if (prior?.status === "reverted") {
    step(
      trace,
      "fail",
      "Reverted",
      "This request id already reverted on chain. No second transaction.",
    );
    return {
      ok: false,
      code: "REVERTED",
      error: "Transaction reverted",
      trace,
      settlement: prior,
      replay: true,
    };
  }
  if (input.paymentId) {
    const existing = byPayment.get(input.paymentId);
    if (existing && existing.status !== "dropped") {
      if (existing.status === "reverted") {
        step(
          trace,
          "fail",
          "Reverted",
          `Payment ${input.paymentId} already reverted at ${existing.txHash}. No second transaction.`,
        );
        return {
          ok: false,
          code: "REVERTED",
          error: "Transaction reverted",
          trace,
          settlement: existing,
          replay: true,
        };
      }
      if (existing.status === "success" && existing.corroborated) {
        step(
          trace,
          "ok",
          "Already settled",
          `Payment ${input.paymentId} already has ${existing.txHash}.`,
        );
        return { ok: true, replay: true, trace, settlement: existing };
      }
      return reconfirm(existing, trace);
    }
  }

  const { desk, receiver } = accounts();
  const source = input.from === "receiver" ? receiver : desk;
  const peer = source === desk ? receiver.address : desk.address;
  const dest = (input.to ?? peer).trim();
  step(
    trace,
    "info",
    "Intent",
    `${source === desk ? "Desk" : "Receiver"} → ${dest} · ${input.amount ?? "0.01"} testnet USDC · chain ${ARC_TESTNET_CHAIN_ID}`,
    "screen",
    {
      from: source.address,
      to: dest,
      amount: input.amount ?? "0.01",
      chainId: String(ARC_TESTNET_CHAIN_ID),
    },
  );

  let amountWei: bigint;
  try {
    amountWei = parseUsdc(input.amount ?? "0.01");
  } catch (e) {
    const detail = publicError(e, "bad amount");
    step(trace, "fail", "Amount refused", detail);
    return { ok: false, code: "AMOUNT_NOT_REPRESENTABLE", error: detail, trace };
  }

  if (input.paymentId) {
    const linked = await db.payment.findUnique({ where: { id: input.paymentId } });
    if (!linked) {
      step(trace, "fail", "Payment", `No payment ${input.paymentId}. Nothing was signed.`);
      return {
        ok: false,
        code: "PAYMENT_NOT_FOUND",
        error: "Payment id is not in this desk.",
        trace,
      };
    }
    const principal = BigInt(linked.amountMinor) * 10n ** 12n;
    if (principal !== amountWei) {
      const detail = `Payment ${input.paymentId} is ${formatUsdc(principal)} USDC. The transfer is ${formatUsdc(amountWei)}. They must match, or leave the payment id empty.`;
      step(trace, "fail", "Amount mismatch", detail);
      return { ok: false, code: "AMOUNT_MISMATCH", error: detail, trace };
    }
    if (linked.stage !== "APPROVED") {
      const detail = `Payment is ${String(linked.stage)}, not APPROVED. Approve it first, or send without a payment id. Nothing was signed.`;
      step(trace, "fail", "Not approved", detail);
      return { ok: false, code: "PAYMENT_NOT_APPROVED", error: detail, trace };
    }
  }

  const screened = reviewTransfer({
    chainId: ARC_TESTNET_CHAIN_ID,
    from: source.address,
    to: dest,
    amountWei,
    balanceWei: amountWei + GAS_RESERVE_WEI,
    data: "0x",
    spentThisHourWei: hourSpent(),
    allowedPeers: [peer],
  });
  if (!screened.ok) {
    step(trace, "fail", screened.code, screened.detail);
    return { ok: false, code: screened.code, error: screened.detail, trace };
  }
  step(
    trace,
    "ok",
    "Policy",
    "Own wallets only. Empty calldata. Under the caps. Static sanctions screen clear. Still unsigned.",
  );

  let balance: bigint;
  let primaryUrl: string;
  let client: PublicClient;
  try {
    const healthy = await healthyRpc();
    primaryUrl = healthy.url;
    client = healthy.client;
    const chainId = await client.getChainId();
    step(
      trace,
      chainId === ARC_TESTNET_CHAIN_ID ? "ok" : "fail",
      "Chain pin",
      `${primaryUrl} returned eth_chainId ${chainId}. Required ${ARC_TESTNET_CHAIN_ID}. Mainnet is not contacted.`,
      "pin",
      { chainId: String(chainId), rpc: primaryUrl },
    );
    if (chainId !== ARC_TESTNET_CHAIN_ID) {
      return { ok: false, code: "CHAIN_PIN", error: `RPC chain is ${chainId}`, trace };
    }
    balance = await client.getBalance({ address: source.address });
    step(
      trace,
      "ok",
      "Balance",
      `${source.address} holds ${formatUsdc(balance)} testnet USDC`,
      "funds",
      {
        balance: formatUsdc(balance),
        from: source.address,
      },
    );
  } catch (e) {
    const detail = publicError(e, "rpc failed");
    step(trace, "fail", "RPC", detail);
    return { ok: false, code: "RPC", error: detail, trace };
  }

  if (!isAddress(dest)) {
    step(trace, "fail", "Destination", "Not an EVM address.");
    return { ok: false, code: "INVALID_DESTINATION", error: "Not an EVM address.", trace };
  }

  const review = reviewTransfer({
    chainId: ARC_TESTNET_CHAIN_ID,
    from: source.address,
    to: dest,
    amountWei,
    balanceWei: balance,
    data: "0x",
    spentThisHourWei: hourSpent(),
    allowedPeers: [peer],
  });
  if (!review.ok) {
    step(trace, "fail", review.code, review.detail);
    return { ok: false, code: review.code, error: review.detail, trace };
  }

  let gas: bigint;
  let maxFee: bigint;
  try {
    const block = await client.getBlock({ blockTag: "latest" });
    const base = block.baseFeePerGas ?? FEE_FLOOR;
    maxFee = base * 2n;
    if (maxFee < FEE_FLOOR) maxFee = FEE_FLOOR;
    if (maxFee > FEE_CEILING) {
      step(
        trace,
        "fail",
        "Fee ceiling",
        `Base fee implies maxFee ${maxFee} wei, above the ceiling.`,
      );
      return { ok: false, code: "FEE_CEILING", error: "Base fee above ceiling", trace };
    }
    gas = await client.estimateGas({
      account: source.address,
      to: review.to as Hex,
      value: amountWei,
      data: "0x",
    });
    const reserve = gas * maxFee;
    if (balance < amountWei + reserve) {
      const detail = `Balance is ${formatUsdc(balance)} USDC. This send needs ${formatUsdc(amountWei)} plus ${formatUsdc(reserve)} at the current base fee. Nothing was signed.`;
      step(trace, "fail", "INSUFFICIENT_FUNDS", detail);
      return { ok: false, code: "INSUFFICIENT_FUNDS", error: detail, trace };
    }
    step(
      trace,
      "ok",
      "Simulation",
      `eth_estimateGas returned ${gas.toString()}. Worst-case gas is ${formatUsdc(reserve)} USDC. The key has not been used.`,
      "simulate",
      { gas: gas.toString(), maxFee: maxFee.toString() },
    );
  } catch (e) {
    const detail = publicError(e, "simulation failed");
    step(trace, "fail", "Simulation", detail.slice(0, 300));
    return { ok: false, code: "SIMULATION_FAILED", error: detail.slice(0, 300), trace };
  }

  const open = findInFlight(source.address, review.to, amountWei);
  if (open && open.id !== requestId) {
    const age = Date.now() - Date.parse(open.at);
    if (!open.corroborated || age < 15_000) {
      step(
        trace,
        "info",
        "In flight",
        `Same amount to the same address is already at ${open.txHash}. Not signing a second one.`,
      );
      return reconfirm(open, trace);
    }
  }

  const wallet = createWalletClient({
    account: source,
    chain: arcTestnet,
    transport: http(primaryUrl, {
      timeout: 20_000,
      retryCount: 0,
      fetchOptions: {
        headers: {
          accept: "application/json",
          "user-agent": "ArcRailDesk/1.0 (testnet-only; chain 5042002)",
        },
      },
    }),
  });
  const nonce = await client.getTransactionCount({ address: source.address, blockTag: "pending" });
  step(
    trace,
    "info",
    "Signing",
    `EIP-1559 · chainId ${ARC_TESTNET_CHAIN_ID} · nonce ${nonce} · to ${review.to} · value ${amountWei.toString()} wei (${formatUsdc(amountWei)}) · gas ${gas.toString()} · maxFeePerGas ${maxFee.toString()} · priority 0 · data 0x. The hash is fixed locally before any node sees it.`,
    "broadcast",
  );
  let signed: Hex;
  try {
    signed = await wallet.signTransaction({
      account: source,
      chain: arcTestnet,
      to: review.to as Hex,
      value: amountWei,
      data: "0x",
      gas,
      nonce,
      type: "eip1559",
      maxFeePerGas: maxFee,
      maxPriorityFeePerGas: 0n,
    });
  } catch (e) {
    const detail = publicError(e, "sign failed");
    step(trace, "fail", "Signing", detail.slice(0, 400), "broadcast");
    return { ok: false, code: "SIGN_FAILED", error: detail.slice(0, 400), trace };
  }
  const hash = keccak256(signed);
  step(trace, "ok", "Signed locally", `Hash ${hash}. Not submitted yet.`, "broadcast", { hash });
  try {
    let accepted = false;
    try {
      const sent = await wallet.sendRawTransaction({ serializedTransaction: signed });
      accepted = sent.toLowerCase() === hash.toLowerCase();
      if (!accepted) {
        step(
          trace,
          "fail",
          "Broadcast",
          `Node returned ${sent}, which is not the hash we signed. The ledger was not updated.`,
          "broadcast",
        );
        return {
          ok: false,
          code: "BROADCAST_FAILED",
          error: "Node returned a different hash",
          trace,
        };
      }
    } catch (e) {
      const detail = publicError(e, "broadcast failed");
      const visible = await client.getTransaction({ hash }).then(
        () => true,
        () => false,
      );
      if (!visible) {
        step(
          trace,
          "fail",
          "Broadcast failed",
          `${detail.slice(0, 280)} The node does not have this hash. Nothing was recorded as in flight.`,
          "broadcast",
        );
        return { ok: false, code: "BROADCAST_FAILED", error: detail.slice(0, 400), trace };
      }
      accepted = true;
    }
    if (!accepted) {
      return { ok: false, code: "BROADCAST_FAILED", error: "Broadcast was not accepted", trace };
    }
    const pending: SettlementRecord = {
      id: requestId,
      at: new Date().toISOString(),
      from: source.address,
      to: review.to,
      amount: formatUsdc(amountWei),
      amountWei: amountWei.toString(),
      txHash: hash,
      blockNumber: null,
      status: "pending",
      gasUsed: null,
      gasUsdc: null,
      paymentId: input.paymentId ?? null,
      attached: false,
      explorerUrl: `${ARC_EXPLORER}/tx/${hash}`,
      providers: [primaryUrl],
      corroborated: false,
    };
    remember(pending, 0n, requestId, input.paymentId ?? null);
    step(
      trace,
      "ok",
      "Broadcast",
      `${primaryUrl} accepted ${hash}. Waiting for inclusion. A retry will not sign again.`,
      "broadcast",
      {
        hash,
        rpc: primaryUrl,
      },
    );
    const receipt = await client.waitForTransactionReceipt({
      hash,
      timeout: 45_000,
      confirmations: 1,
    });
    const tx = await client.getTransaction({ hash });
    const signedBody: ReceiptBody = {
      status: receipt.status,
      blockNumber: receipt.blockNumber.toString(),
      from: tx.from,
      to: tx.to,
      value: tx.value.toString(),
      chainId: tx.chainId ?? null,
    };
    const intentBody: ReceiptBody = {
      status: "success",
      blockNumber: signedBody.blockNumber,
      from: source.address,
      to: review.to,
      value: amountWei.toString(),
      chainId: ARC_TESTNET_CHAIN_ID,
    };
    if (!sameReceipt({ ...intentBody, status: signedBody.status }, signedBody)) {
      step(
        trace,
        "fail",
        "Receipt mismatch",
        "The transaction body does not match the signed intent. The ledger was not updated.",
        "include",
        { hash },
      );
      return {
        ok: false,
        code: "RECEIPT_MISMATCH",
        error: "Transaction body diverged from the intent",
        trace,
        settlement: pending,
      };
    }
    step(
      trace,
      receipt.status === "success" ? "ok" : "fail",
      "Included",
      `First receipt from ${primaryUrl} is in block ${receipt.blockNumber.toString()} with status ${receipt.status}. One source is not settlement.`,
      "include",
      { block: receipt.blockNumber.toString(), status: receipt.status, hash },
    );
    const second = await corroborate(hash, primaryUrl);
    const providers = [primaryUrl];
    let corroborated = false;
    if (second) {
      const again = await second.client.getTransactionReceipt({ hash });
      const againTx = await second.client.getTransaction({ hash });
      const againBody: ReceiptBody = {
        status: again.status,
        blockNumber: again.blockNumber.toString(),
        from: againTx.from,
        to: againTx.to,
        value: againTx.value.toString(),
        chainId: againTx.chainId ?? null,
      };
      if (!sameReceipt(signedBody, againBody)) {
        step(
          trace,
          "fail",
          "Providers disagree",
          `${second.url} did not return the same receipt as ${primaryUrl}. The ledger was not updated.`,
          "corroborate",
        );
        return {
          ok: false,
          code: "PROVIDER_DIVERGENCE",
          error: "Two RPCs disagree",
          trace,
          settlement: {
            ...pending,
            blockNumber: receipt.blockNumber.toString(),
            status: receipt.status,
          },
        };
      }
      providers.push(second.url);
      corroborated = true;
      step(
        trace,
        "ok",
        "Second provider",
        `${second.url} returned the same receipt in block ${again.blockNumber.toString()}.`,
        "corroborate",
        { witness: second.url, block: again.blockNumber.toString(), status: again.status },
      );
    } else {
      const witnesses = await collectWitnesses(hash);
      const summary = summariseWitnesses(witnesses);
      const sameBody =
        summary.corroborated &&
        summary.status === "success" &&
        summary.blockNumber === receipt.blockNumber.toString() &&
        summary.value === amountWei.toString() &&
        (summary.to ?? "").toLowerCase() === review.to &&
        (summary.from ?? "").toLowerCase() === source.address.toLowerCase();
      if (sameBody) {
        providers.push("https://explorer.testnet.arc.io");
        corroborated = true;
        step(
          trace,
          "ok",
          "Explorer agrees",
          `The public explorer and an RPC both show block ${summary.blockNumber}.`,
          "corroborate",
          {
            witness: "https://explorer.testnet.arc.io",
            block: summary.blockNumber ?? "",
            status: "success",
          },
        );
      } else {
        step(
          trace,
          "info",
          "Second source",
          "No other operator or the explorer has agreed yet. The hash is saved. Retrying will not sign again.",
          "corroborate",
        );
      }
    }
    const gasWei = receipt.gasUsed * (receipt.effectiveGasPrice ?? 0n);
    const gasMinor = Number(gasWei / 10n ** 12n);
    const rec: SettlementRecord = {
      ...pending,
      at: new Date().toISOString(),
      blockNumber: receipt.blockNumber.toString(),
      status: receipt.status,
      gasUsed: receipt.gasUsed.toString(),
      gasUsdc: formatUsdc(gasWei),
      providers,
      corroborated,
    };
    if (receipt.status !== "success") {
      step(
        trace,
        "fail",
        "Reverted",
        `Included in block ${rec.blockNumber} but the receipt status is reverted. The ledger was not updated.`,
        "include",
      );
      remember(rec, 0n, requestId, null);
      statusCache = null;
      return { ok: false, code: "REVERTED", error: "Transaction reverted", trace, settlement: rec };
    }
    if (!corroborated) {
      step(
        trace,
        "fail",
        "Not corroborated",
        "The transfer is on the first provider, but a second source has not agreed. The ledger was not updated. Retry uses the same hash and does not sign again.",
        "corroborate",
      );
      remember(rec, 0n, requestId, null);
      statusCache = null;
      return {
        ok: false,
        code: "UNCORROBORATED",
        error: "Waiting for a second source",
        trace,
        settlement: rec,
      };
    }
    step(
      trace,
      "ok",
      "Receipt",
      `Success in block ${rec.blockNumber}. Gas ${rec.gasUsdc} USDC (${rec.gasUsed} gas). Value ${tx.value.toString()} wei. Chain ${tx.chainId}.`,
      "include",
      { block: rec.blockNumber ?? "", status: receipt.status, gasUsed: rec.gasUsed ?? "", hash },
    );
    if (input.paymentId) {
      rec.attached = await attachPayment(input.paymentId, hash, gasMinor, trace);
    }
    remember(rec, amountWei, requestId, input.paymentId);
    statusCache = null;
    return { ok: true, trace, settlement: rec };
  } catch (e) {
    const detail = publicError(e, "broadcast failed");
    step(trace, "fail", "Broadcast failed", detail.slice(0, 400), "broadcast");
    return { ok: false, code: "BROADCAST_FAILED", error: detail.slice(0, 400), trace };
  }
}

async function reconfirm(prior: SettlementRecord, trace: TraceStep[]): Promise<SendResult> {
  step(
    trace,
    "info",
    "Recheck",
    `Already broadcast ${prior.txHash}. No new signature. Reading the receipt, then a second source.`,
    "corroborate",
  );
  try {
    const healthy = await healthyRpc();
    let receipt: Awaited<ReturnType<PublicClient["waitForTransactionReceipt"]>>;
    try {
      receipt = await healthy.client.waitForTransactionReceipt({
        hash: prior.txHash as Hex,
        timeout: 30_000,
        confirmations: 1,
      });
    } catch {
      const stillThere = await healthy.client.getTransaction({ hash: prior.txHash as Hex }).then(
        () => true,
        () => false,
      );
      if (!stillThere) {
        const dropped: SettlementRecord = {
          ...prior,
          status: "dropped",
          corroborated: false,
          at: new Date().toISOString(),
        };
        remember(dropped, 0n, prior.id, prior.paymentId);
        byRequest.delete(prior.id);
        if (prior.paymentId) byPayment.delete(prior.paymentId);
        step(
          trace,
          "fail",
          "Dropped",
          "No operator still has this hash. It was not included. Run again to sign a new one.",
          "broadcast",
        );
        return {
          ok: false,
          code: "DROPPED",
          error: "The previous hash is no longer on any operator",
          trace,
          settlement: dropped,
        };
      }
      step(
        trace,
        "fail",
        "Still one source",
        "The hash is known but not included yet. Nothing new was signed.",
        "include",
      );
      return {
        ok: false,
        code: "UNCORROBORATED",
        error: "Waiting for inclusion",
        trace,
        settlement: prior,
      };
    }
    step(
      trace,
      receipt.status === "success" ? "ok" : "fail",
      "Receipt",
      `Block ${receipt.blockNumber.toString()} · ${receipt.status}.`,
      "include",
    );
    const tx = await healthy.client.getTransaction({ hash: prior.txHash as Hex });
    const seen: ReceiptBody = {
      status: receipt.status,
      blockNumber: receipt.blockNumber.toString(),
      from: tx.from,
      to: tx.to,
      value: tx.value.toString(),
      chainId: tx.chainId ?? null,
    };
    const expected: ReceiptBody = {
      status: receipt.status,
      blockNumber: seen.blockNumber,
      from: prior.from,
      to: prior.to,
      value: prior.amountWei,
      chainId: ARC_TESTNET_CHAIN_ID,
    };
    if (!sameReceipt(expected, seen)) {
      step(
        trace,
        "fail",
        "Receipt mismatch",
        "The on-chain body does not match the recorded intent. The ledger was not updated.",
        "include",
      );
      return {
        ok: false,
        code: "RECEIPT_MISMATCH",
        error: "Transaction body diverged from the recorded intent",
        trace,
        settlement: prior,
      };
    }
    if (receipt.status !== "success") {
      const reverted: SettlementRecord = {
        ...prior,
        status: "reverted",
        blockNumber: receipt.blockNumber.toString(),
        corroborated: false,
      };
      remember(reverted, 0n, prior.id, null);
      step(
        trace,
        "fail",
        "Reverted",
        "The receipt is reverted. The ledger was not updated.",
        "include",
      );
      return {
        ok: false,
        code: "REVERTED",
        error: "Transaction reverted",
        trace,
        settlement: reverted,
      };
    }
    const second = await corroborate(prior.txHash as Hex, prior.providers[0] ?? healthy.url);
    let agreedUrl: string | undefined;
    if (second) {
      const again = await second.client.getTransactionReceipt({ hash: prior.txHash as Hex });
      const againTx = await second.client.getTransaction({ hash: prior.txHash as Hex });
      const againBody: ReceiptBody = {
        status: again.status,
        blockNumber: again.blockNumber.toString(),
        from: againTx.from,
        to: againTx.to,
        value: againTx.value.toString(),
        chainId: againTx.chainId ?? null,
      };
      if (!sameReceipt(seen, againBody)) {
        step(
          trace,
          "fail",
          "Providers disagree",
          `${second.url} did not return the same receipt. The ledger was not updated.`,
          "corroborate",
        );
        return {
          ok: false,
          code: "PROVIDER_DIVERGENCE",
          error: "Two RPCs disagree",
          trace,
          settlement: prior,
        };
      }
      agreedUrl = second.url;
    } else {
      const witnesses = await collectWitnesses(prior.txHash as Hex);
      const summary = summariseWitnesses(witnesses);
      const explorerBody: ReceiptBody = {
        status: summary.status,
        blockNumber: summary.blockNumber,
        from: summary.from,
        to: summary.to,
        value: summary.value,
        chainId: null,
      };
      if (summary.corroborated && sameReceipt(seen, explorerBody))
        agreedUrl = "https://explorer.testnet.arc.io";
    }
    if (!agreedUrl) {
      const partial: SettlementRecord = {
        ...prior,
        status: "success",
        blockNumber: receipt.blockNumber.toString(),
        corroborated: false,
        providers: [...new Set([...(prior.providers ?? []), healthy.url])],
      };
      remember(partial, 0n, prior.id, null);
      step(
        trace,
        "fail",
        "Still one source",
        "A second operator has not returned this receipt yet. Nothing new was signed.",
        "corroborate",
      );
      return {
        ok: false,
        code: "UNCORROBORATED",
        error: "Waiting for a second source",
        trace,
        settlement: partial,
      };
    }
    const gasWei = receipt.gasUsed * (receipt.effectiveGasPrice ?? 0n);
    const next: SettlementRecord = {
      ...prior,
      corroborated: true,
      providers: [...new Set([...(prior.providers ?? []), healthy.url, agreedUrl])],
      blockNumber: receipt.blockNumber.toString(),
      status: "success",
      gasUsed: receipt.gasUsed.toString(),
      gasUsdc: formatUsdc(gasWei),
      attached: prior.attached,
    };
    if (prior.paymentId && !prior.attached) {
      next.attached = await attachPayment(
        prior.paymentId,
        prior.txHash,
        Number(gasWei / 10n ** 12n),
        trace,
      );
    }
    remember(next, BigInt(prior.amountWei || "0"), prior.id, prior.paymentId);
    step(
      trace,
      "ok",
      "Second source",
      `${agreedUrl} confirmed block ${next.blockNumber}.`,
      "corroborate",
    );
    statusCache = null;
    return { ok: true, replay: true, trace, settlement: next };
  } catch (e) {
    const detail = publicError(e, "recheck failed");
    step(trace, "fail", "Recheck failed", detail.slice(0, 300), "corroborate");
    return {
      ok: false,
      code: "UNCORROBORATED",
      error: detail.slice(0, 300),
      trace,
      settlement: prior,
    };
  }
}

async function attachPayment(
  paymentId: string,
  txHash: string,
  gasMinor: number,
  trace: TraceStep[],
): Promise<boolean> {
  const p = await db.payment.findUnique({ where: { id: paymentId } });
  if (!p) {
    step(
      trace,
      "info",
      "Ledger",
      `No rehearsal payment ${paymentId}. The chain transfer still stands.`,
    );
    return false;
  }
  if (p.stage !== "APPROVED") {
    step(
      trace,
      "info",
      "Ledger",
      `Payment is ${String(p.stage)}, not APPROVED, so the journal was left alone. The chain transfer still stands.`,
    );
    return false;
  }
  await db.payment.update({ where: { id: paymentId }, data: { txHash, live: true, gasMinor } });
  await applyEvent(paymentId, "broadcast", { txHash, live: true });
  await applyEvent(paymentId, "onchain", { txHash, live: true });
  await applyEvent(paymentId, "confirm", { txHash, gasMinor, live: true });
  step(
    trace,
    "ok",
    "Ledger",
    `Payment ${paymentId} marked SETTLED against the corroborated receipt.`,
  );
  return true;
}

export async function sweepReceiver(
  requestId?: string,
  ack?: boolean,
  onStep?: (step: TraceStep) => void,
): Promise<SendResult> {
  const trace: TraceStep[] = [];
  const id = requestId?.slice(0, 80);
  if (id) touchJob(id);
  const note = (level: TraceStep["level"], title: string, detail: string) => {
    const row: TraceStep = {
      at: new Date().toISOString(),
      level,
      stage: inferStage(title),
      title,
      detail,
    };
    trace.push(row);
    if (id) touchJob(id, row);
    try {
      onStep?.(row);
    } catch {
      /* listener gone */
    }
  };
  const stop = (result: SendResult): SendResult => {
    if (id) touchJob(id, undefined, result);
    return result;
  };
  const { desk, receiver } = accounts();
  let client: PublicClient;
  try {
    const healthy = await healthyRpc();
    client = healthy.client;
  } catch (e) {
    const detail = publicError(e, "rpc failed");
    note("fail", "RPC", detail);
    return stop({ ok: false, code: "RPC", error: detail, trace });
  }
  const chainId = await client.getChainId();
  if (chainId !== ARC_TESTNET_CHAIN_ID) {
    note("fail", "Chain pin", `RPC chain is ${chainId}. Nothing was signed.`);
    return stop({
      ok: false,
      code: "CHAIN_PIN",
      error: `RPC chain is ${chainId}`,
      trace,
    });
  }
  const balance = await client.getBalance({ address: receiver.address });
  const planned = sweepAmount(balance, hourSpent());
  if (!planned.ok) {
    note("fail", planned.code, planned.detail);
    return stop({ ok: false, code: planned.code, error: planned.detail, trace });
  }
  note(
    "info",
    "Intent",
    `Sweep ${formatUsdc(planned.amountWei)} testnet USDC back to the desk. Gas stays on the receiver.`,
  );
  return sendTestnet(
    {
      from: "receiver",
      to: desk.address,
      amount: formatUsdc(planned.amountWei),
      requestId: requestId ?? `sweep-${Date.now()}`,
      ack,
    },
    onStep,
  );
}
