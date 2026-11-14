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
import { parseTransaction, type Hex, type PublicClient, type TransactionSerialized } from "viem";
import { ARC_EXPLORER, ARC_FAUCET, ARC_WITNESS_RPCS } from "./arc-chain.ts";
import { GENESIS, readChain, sealLine } from "./journal.ts";
import { DATA_DIR, addresses, keyStore, signTransfer, type Wallet } from "./keystore.server.ts";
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
import { gatherEvidence } from "./proof.server.ts";
import { verifyEvidence, type Check, type Evidence, type Verdict } from "./proof.ts";
import { clientFor, healthyRpc } from "./rpc.ts";

const JOURNAL = join(DATA_DIR, "journal.jsonl");
const EVIDENCE_DIR = join(DATA_DIR, "evidence");
const FEE_FLOOR = 20_000_000_000n;
const FEE_CEILING = 20_000_000_000_000n;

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
  txHash: Hex;
  /** The signed bytes. Public once broadcast; kept so a retry never needs the key again. */
  raw: Hex;
  status: "signed" | "pending" | "success" | "reverted" | "dropped";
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

export interface SendInput {
  amount?: string;
  requestId?: string;
  from?: Wallet;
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

type Emit = (
  level: TraceStep["level"],
  stage: RailStage,
  title: string,
  detail: string,
  facts?: Record<string, string>,
) => void;

/** Exception text can echo a key. A hash we choose to publish is written by us, not taken from here. */
function publicError(e: unknown, fallback = "failed"): string {
  const msg = e instanceof Error ? e.message : fallback;
  return msg.replace(/0x[0-9a-fA-F]{64}\b/g, "0x[redacted]").slice(0, 300);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/* ── journal ─────────────────────────────────────────────────────────────── */

let head = GENESIS;
let intact = true;
let entries = 0;
/** Latest record per request id, in journal order. */
const records = new Map<string, SettlementRecord>();

function loadJournal() {
  if (!existsSync(JOURNAL)) return;
  const chain = readChain<SettlementRecord>(readFileSync(JOURNAL, "utf8"));
  head = chain.head;
  intact = chain.intact;
  entries = chain.bodies.length;
  for (const rec of chain.bodies) records.set(rec.id, rec);
}
loadJournal();

/** Throws when the line cannot be written. Callers before a signature must let it throw. */
function seal(rec: SettlementRecord) {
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
  const run = queue.then(fn, fn);
  queue = run.catch(() => undefined);
  return run;
}

/* ── status ──────────────────────────────────────────────────────────────── */

const publicRecord = ({ raw: _raw, ...rest }: SettlementRecord) => rest;

async function loadStatus() {
  const own = addresses();
  let error: string | undefined;
  let chain: {
    blockNumber: string;
    ageSeconds: number;
    baseFeeGwei: string | null;
    finalized: string | null;
  } | null = null;
  let deskBal = 0n;
  let recvBal = 0n;
  try {
    const { client } = await healthyRpc();
    const [chainId, block, finalized, d, r] = await Promise.all([
      client.getChainId(),
      client.getBlock({ blockTag: "latest" }),
      client.getBlock({ blockTag: "finalized" }).catch(() => null),
      client.getBalance({ address: own.desk }),
      client.getBalance({ address: own.receiver }),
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
    error = publicError(e, "rpc failed");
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
    journal: { entries, intact, head },
    chain,
    error,
    caps: {
      perTx: formatUsdc(MAX_TRANSFER_WEI),
      perHour: formatUsdc(HOUR_CAP_WEI),
      gasReserve: formatUsdc(GAS_RESERVE_WEI),
      spentThisHour: formatUsdc(hourSpent()),
    },
    desk: { address: own.desk, balance: formatUsdc(deskBal), funded: deskBal > GAS_RESERVE_WEI },
    receiver: { address: own.receiver, balance: formatUsdc(recvBal) },
    settlements: [...records.values()]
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
  const ours = [...records.values()].find((r) => r.txHash.toLowerCase() === hash.toLowerCase());
  const verdict = await verifyEvidence(
    ev,
    ours
      ? { from: ours.from, to: ours.to, valueWei: ours.amountWei, chainId: ARC_TESTNET_CHAIN_ID }
      : undefined,
  );
  return {
    found: true as const,
    ours: !!ours,
    txHash: hash,
    amount: formatUsdc(BigInt(verdict.valueWei)),
    explorerUrl: `${ARC_EXPLORER}/tx/${hash}`,
    blockTransactions: ev.blockTransactions.length,
    operators: ev.attestations,
    verdict,
  };
}

/* ── the run ─────────────────────────────────────────────────────────────── */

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
    try {
      result = { ...(await run({ ...input, requestId }, emit)), trace };
    } catch (e) {
      const detail = publicError(e);
      emit("fail", trace.at(-1)?.stage ?? "notice", "Stopped", detail);
      result = { ok: false, code: "INTERNAL", error: detail, trace };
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

  // A request id that already has signed bytes never reaches the signer again.
  const prior = records.get(input.requestId);
  if (prior) {
    if (prior.status === "success" && prior.proven) {
      emit("ok", "proof", "Replay", "Same request id. Already settled. No second transaction.");
      return { ok: true, replay: true, settlement: prior };
    }
    if (prior.status === "reverted" || prior.status === "dropped") {
      return {
        ...stop(
          "block",
          prior.status.toUpperCase(),
          `This request already ended as ${prior.status}.`,
        ),
        settlement: prior,
        replay: true,
      };
    }
    emit(
      "info",
      "sign",
      "Resuming",
      `Bytes for ${prior.txHash} are already signed. No new signature.`,
      {
        hash: prior.txHash,
      },
    );
    return { ...(await settle(prior, emit)), replay: true };
  }

  // 2 · policy (no network, no key)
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
  const policy = {
    chainId: ARC_TESTNET_CHAIN_ID,
    from,
    to,
    amountWei,
    data: "0x" as const,
    spentThisHourWei: hourSpent(),
    allowedPeers: [to],
  };
  const screened = reviewTransfer({ ...policy, balanceWei: amountWei + GAS_RESERVE_WEI });
  if (!screened.ok) return stop("policy", screened.code, screened.detail);
  emit(
    "ok",
    "policy",
    "Policy passed",
    "Own wallets only. No calldata. Under both caps. Sanctions screen clear.",
    { from, to, amount: formatUsdc(amountWei) },
  );

  // 3 · chain   4 · balance
  let client: PublicClient;
  let rpc: string;
  let balance: bigint;
  try {
    ({ client, url: rpc } = await healthyRpc());
    const chainId = await client.getChainId();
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
    return stop("chain", "RPC", publicError(e, "rpc failed"));
  }
  const review = reviewTransfer({ ...policy, balanceWei: balance });
  if (!review.ok) return stop("balance", review.code, review.detail);
  emit("ok", "balance", "Balance read", `The sender holds ${formatUsdc(balance)} on chain.`, {
    balance: formatUsdc(balance),
  });

  // 5 · simulate
  let gas: bigint;
  let maxFee: bigint;
  let nonce: number;
  try {
    const block = await client.getBlock({ blockTag: "latest" });
    maxFee = (block.baseFeePerGas ?? FEE_FLOOR) * 2n;
    if (maxFee < FEE_FLOOR) maxFee = FEE_FLOOR;
    if (maxFee > FEE_CEILING) {
      return stop("simulate", "FEE_CEILING", "The network fee is above the desk's ceiling.");
    }
    [gas, nonce] = await Promise.all([
      client.estimateGas({ account: from, to, value: amountWei, data: "0x" }),
      client.getTransactionCount({ address: from, blockTag: "pending" }),
    ]);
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
      `The operator simulated it: ${gas} gas, at most ${formatUsdc(worst)} in fees.`,
      {
        gas: gas.toString(),
        maxFee: formatUsdc(worst),
        nonce: String(nonce),
      },
    );
  } catch (e) {
    return stop("simulate", "SIMULATION_FAILED", publicError(e, "simulation failed"));
  }

  // 6 · sign, seal, then broadcast
  let signed: Awaited<ReturnType<typeof signTransfer>>;
  try {
    signed = await signTransfer({
      from: wallet,
      valueWei: amountWei,
      gas,
      maxFeePerGas: maxFee,
      nonce,
    });
  } catch (e) {
    return stop("sign", "SIGN_FAILED", publicError(e, "sign failed"));
  }
  const record: SettlementRecord = {
    id: input.requestId,
    at: new Date().toISOString(),
    wallet,
    from,
    to: signed.to,
    amount: formatUsdc(amountWei),
    amountWei: amountWei.toString(),
    txHash: signed.hash,
    raw: signed.raw,
    status: "signed",
    blockNumber: null,
    blockHash: null,
    gasUsed: null,
    gasUsdc: null,
    explorerUrl: `${ARC_EXPLORER}/tx/${signed.hash}`,
    proven: false,
    final: false,
    operators: [],
    checks: [],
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
    {
      hash: signed.hash,
    },
  );
  return settle(record, emit);
}

/** Send the same signed bytes to every operator. Safe to repeat: a node keeps one copy per hash. */
async function broadcast(rec: SettlementRecord): Promise<string[]> {
  const sent = await Promise.all(
    ARC_WITNESS_RPCS.map(async ({ provider, url }): Promise<string | null> => {
      try {
        const got = await clientFor(url).sendRawTransaction({ serializedTransaction: rec.raw });
        return got.toLowerCase() === rec.txHash.toLowerCase() ? provider : null;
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
async function settle(rec: SettlementRecord, emit: Emit): Promise<Outcome> {
  const expected = {
    from: rec.from,
    to: rec.to,
    valueWei: rec.amountWei,
    chainId: ARC_TESTNET_CHAIN_ID,
  };
  let evidence = await gatherEvidence(rec.txHash).catch(() => null);
  if (!evidence) {
    const accepted = await broadcast(rec);
    if (accepted.length > 0) {
      if (rec.status === "signed") seal({ ...rec, status: "pending", at: rec.at });
      rec = records.get(rec.id) ?? rec;
      emit(
        "ok",
        "sign",
        "Broadcast",
        `${accepted.length} of ${ARC_WITNESS_RPCS.length} operators accepted the exact hash.`,
        {
          hash: rec.txHash,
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
    evidence ??= await gatherEvidence(rec.txHash).catch(() => null);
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
    const nonce = parseTransaction(rec.raw as TransactionSerialized).nonce ?? 0;
    const used = await healthyRpc()
      .then(({ client }) => client.getTransactionCount({ address: rec.from as Hex }))
      .catch(() => null);
    if (used !== null && used > nonce) {
      const dropped: SettlementRecord = { ...rec, status: "dropped", at: new Date().toISOString() };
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
  const tx = parseTransaction(rec.raw as TransactionSerialized);
  const base = BigInt(evidence.header.baseFeePerGas ?? 0);
  const price = tx.maxFeePerGas !== undefined && tx.maxFeePerGas < base ? tx.maxFeePerGas : base;
  const next: SettlementRecord = {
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
    const planned = sweepAmount(balance, hourSpent());
    if (planned.ok) amount = formatUsdc(planned.amountWei);
  } catch {
    /* the run itself reports the RPC failure */
  }
  return sendTestnet({ from: "receiver", amount, requestId, ack }, onStep);
}

/** Finish anything a previous process signed but did not see settle. */
export async function recover(): Promise<number> {
  const open = [...records.values()].filter((r) => r.status === "signed" || r.status === "pending");
  for (const rec of open) {
    await serial(() => settle(rec, () => undefined).catch(() => undefined));
  }
  return open.length;
}
void recover();
