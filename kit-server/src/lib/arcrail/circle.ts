/**
 * Circle Developer-Controlled Wallets as the desk's signer. Pure: no SDK, no network.
 * The SDK lives behind `CircleApi` (see circle.server.ts), so every rule here is testable.
 *
 * Circle signs and broadcasts. The engine keeps everything before and after that:
 * the eight stages, the caps, the gas reserve and the proof. In place of "signed bytes
 * sealed before broadcast", the full request and its idempotency key are sealed before
 * Circle is called, so a retry or a restart can never pay twice.
 */
import { createHash } from "node:crypto";
import { formatGwei, formatUnits, parseGwei, type Hex } from "viem";
import {
  ARC_TESTNET_CHAIN_ID,
  FEE_CEILING_WEI,
  GAS_RESERVE_WEI,
  MAX_TRANSFER_WEI,
} from "./policy.ts";
import { MEMO_CONTRACT, MEMO_GAS_MAX, encodeMemoPayment, reviewMemoCall } from "./memo.ts";

export type Wallet = "desk" | "receiver";

/** Circle's name for Arc testnet. Mainnet ("ARC") is never accepted. */
export const CIRCLE_BLOCKCHAIN = "ARC-TESTNET";

/** The settings, by environment variable name. Values come from .env; this file never reads it. */
export const CIRCLE_ENV = {
  apiKey: "CIRCLE_API_KEY",
  entitySecret: "CIRCLE_ENTITY_SECRET",
  deskWalletId: "CIRCLE_DESK_WALLET_ID",
  deskAddress: "CIRCLE_DESK_ADDRESS",
  receiverWalletId: "CIRCLE_RECEIVER_WALLET_ID",
  receiverAddress: "CIRCLE_RECEIVER_ADDRESS",
} as const;

export interface CircleConfig {
  apiKey: string;
  entitySecret: string;
  wallets: Record<Wallet, { id: string; address: Hex }>;
}

export type CircleSetting =
  { mode: "off" } | { mode: "on"; config: CircleConfig } | { mode: "broken"; problems: string[] };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const SECRET = /^[0-9a-fA-F]{64}$/;

/**
 * None set: local keys. All six set and well formed: Circle. Anything in between refuses,
 * so a typo can never silently send from a different wallet. Problems name the setting,
 * never its value.
 */
export function readCircleConfig(env: Record<string, string | undefined>): CircleSetting {
  const v = (name: string) => env[name]?.trim() ?? "";
  const names = Object.values(CIRCLE_ENV);
  if (names.every((n) => v(n) === "")) return { mode: "off" };
  const problems: string[] = [];
  for (const n of names) if (v(n) === "") problems.push(`${n} is missing`);
  const check = (name: string, ok: RegExp, what: string) => {
    if (v(name) !== "" && !ok.test(v(name))) problems.push(`${name} is not ${what}`);
  };
  check(CIRCLE_ENV.entitySecret, SECRET, "a 64-character hex entity secret");
  check(CIRCLE_ENV.deskWalletId, UUID, "a Circle wallet id");
  check(CIRCLE_ENV.receiverWalletId, UUID, "a Circle wallet id");
  check(CIRCLE_ENV.deskAddress, ADDRESS, "a 0x address");
  check(CIRCLE_ENV.receiverAddress, ADDRESS, "a 0x address");
  if (
    problems.length === 0 &&
    (v(CIRCLE_ENV.deskAddress).toLowerCase() === v(CIRCLE_ENV.receiverAddress).toLowerCase() ||
      v(CIRCLE_ENV.deskWalletId) === v(CIRCLE_ENV.receiverWalletId))
  ) {
    problems.push("the desk and receiver must be two different Circle wallets");
  }
  if (problems.length) return { mode: "broken", problems };
  return {
    mode: "on",
    config: {
      apiKey: v(CIRCLE_ENV.apiKey),
      entitySecret: v(CIRCLE_ENV.entitySecret),
      wallets: {
        desk: { id: v(CIRCLE_ENV.deskWalletId), address: v(CIRCLE_ENV.deskAddress) as Hex },
        receiver: {
          id: v(CIRCLE_ENV.receiverWalletId),
          address: v(CIRCLE_ENV.receiverAddress) as Hex,
        },
      },
    },
  };
}

/** Circle wants a UUID v4. The same request id always gives the same key. */
export function idempotencyKeyFor(requestId: string): string {
  const h = createHash("sha256").update(`arcrail-desk:${requestId}`).digest("hex");
  const variant = ((parseInt(h[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** Exactly what is sent to Circle's create-transfer call. Sealed in the journal before sending. */
/**
 * Circle's token id for native USDC on ARC-TESTNET (from the desk wallet's balances, 27 Nov 2026).
 * Not trusted blindly: checkWallets asks Circle for this token and refuses unless it is native USDC
 * on ARC-TESTNET.
 */
export const ARC_TESTNET_NATIVE_USDC = "15dc2b5d-0994-58b0-bf8c-3a0501148ee8";

export interface CircleTransferRequest {
  walletId: string;
  /** Circle's id for native USDC on ARC-TESTNET; checked with getToken before the first transfer. */
  tokenId: typeof ARC_TESTNET_NATIVE_USDC;
  /** Whole USDC, as a decimal string. */
  amount: [string];
  destinationAddress: string;
  refId: string;
  idempotencyKey: string;
  fee: { type: "absolute"; config: { maxFee: string; priorityFee: string; gasLimit: string } };
}

export interface TransferIntent {
  from: Wallet;
  valueWei: bigint;
  gas: bigint;
  maxFeePerGas: bigint;
  /** Circle's low priority fee (see circleLowFee). */
  priorityFeePerGas: bigint;
  requestId: string;
}

/** Circle's fee quote for one tier, as Circle returns it: decimal strings in gwei. */
export interface CircleFeeQuote {
  baseFee?: string;
  priorityFee?: string;
  maxFee?: string;
}

export interface CircleFee {
  baseFeePerGas: bigint;
  priorityFeePerGas: bigint;
  maxFeePerGas: bigint;
}

const GWEI = /^\d+(\.\d{1,9})?$/;

/**
 * The fee the Circle path pays: Circle's own "low" tier, exactly as quoted (operator decision,
 * 28 Nov 2026: "only allow circle's low fee if we are using test usdc"). Allowed only on Arc
 * testnet (chain 5042002) for testnet native USDC; anything else, or a quote that is malformed,
 * inverted or above the desk's absolute ceiling, is refused. Never raised, never adjusted.
 */
export function circleLowFee(
  low: CircleFeeQuote | undefined,
  where: { chainId: number; tokenId: string },
): CircleFee {
  if (where.chainId !== ARC_TESTNET_CHAIN_ID) {
    throw new Error(
      `Circle's low fee is only used on ${CIRCLE_BLOCKCHAIN} (chain ${ARC_TESTNET_CHAIN_ID}).`,
    );
  }
  if (where.tokenId !== ARC_TESTNET_NATIVE_USDC) {
    throw new Error("Circle's low fee is only used for testnet USDC.");
  }
  if (!low) throw new Error("Circle returned no low fee.");
  const read = (name: "baseFee" | "priorityFee" | "maxFee") => {
    const v = low[name]?.trim() ?? "";
    if (!GWEI.test(v)) throw new Error(`Circle's low ${name} is not a fee.`);
    return parseGwei(v);
  };
  const fee = {
    baseFeePerGas: read("baseFee"),
    priorityFeePerGas: read("priorityFee"),
    maxFeePerGas: read("maxFee"),
  };
  if (fee.maxFeePerGas === 0n) throw new Error("Circle's low maxFee is zero, not a fee.");
  if (fee.priorityFeePerGas > fee.maxFeePerGas) {
    throw new Error("Circle's low priority fee is above its max fee.");
  }
  if (fee.maxFeePerGas < fee.baseFeePerGas + fee.priorityFeePerGas) {
    throw new Error("Circle's low max fee is below base fee plus priority fee.");
  }
  if (fee.maxFeePerGas > FEE_CEILING_WEI) {
    throw new Error("Circle's low fee is above the desk's ceiling.");
  }
  return fee;
}

/** Ask Circle for the current low fee on ARC-TESTNET, every time (it moves), and check it. */
export async function readCircleLowFee(
  api: CircleApi,
  where: { chainId: number; tokenId: string },
): Promise<CircleFee> {
  return circleLowFee(await api.lowFee(), where);
}

/**
 * Gas a Circle sweep holds back: a plain transfer's 21,000 gas at Circle's low max fee, never
 * less than the fixed reserve. If the fee rises before the engine's own read, its dry run
 * refuses (INSUFFICIENT_FUNDS); no headroom is added.
 */
export function circleGasReserve(maxFeePerGas: bigint, gas = 21_000n): bigint {
  const need = gas * maxFeePerGas;
  return need > GAS_RESERVE_WEI ? need : GAS_RESERVE_WEI;
}

function feeConfig(t: TransferIntent) {
  if (t.priorityFeePerGas < 0n || t.priorityFeePerGas > t.maxFeePerGas) {
    throw new Error("Circle request refused: the priority fee must be between 0 and the max fee.");
  }
  return {
    type: "absolute" as const,
    config: {
      maxFee: formatGwei(t.maxFeePerGas),
      priorityFee: formatGwei(t.priorityFeePerGas),
      gasLimit: t.gas.toString(),
    },
  };
}

/**
 * The same hard limits the local signer re-checks, then the request. The destination is the
 * desk's other wallet and cannot be chosen; the fee is Circle's low (circleLowFee).
 */
export function transferRequest(t: TransferIntent, config: CircleConfig): CircleTransferRequest {
  if (t.valueWei <= 0n || t.valueWei > MAX_TRANSFER_WEI) {
    throw new Error("Circle request refused: amount is outside the per-transfer cap.");
  }
  if (t.valueWei % 1_000_000_000_000n !== 0n) {
    throw new Error("Circle request refused: amount must have at most 6 decimal places.");
  }
  if (t.gas < 21_000n || t.gas > 100_000n) {
    throw new Error("Circle request refused: gas is not that of a plain transfer.");
  }
  const to: Wallet = t.from === "desk" ? "receiver" : "desk";
  return {
    walletId: config.wallets[t.from].id,
    tokenId: ARC_TESTNET_NATIVE_USDC,
    amount: [formatUnits(t.valueWei, 18)],
    destinationAddress: config.wallets[to].address,
    refId: t.requestId,
    idempotencyKey: idempotencyKeyFor(t.requestId),
    fee: feeConfig(t),
  };
}

/**
 * The desk's one exception (see memo.ts) through Circle: a contract execution on Arc's Memo
 * contract, value 0 (no `amount`), with calldata built and checked here.
 */
export interface CircleMemoRequest {
  walletId: string;
  contractAddress: typeof MEMO_CONTRACT;
  callData: Hex;
  refId: string;
  idempotencyKey: string;
  fee: { type: "absolute"; config: { maxFee: string; priorityFee: string; gasLimit: string } };
}

export function memoRequest(
  t: TransferIntent & { memoId: Hex; memoText?: string },
  config: CircleConfig,
): { request: CircleMemoRequest; inner: Hex; to: Hex } {
  if (t.gas < 21_000n || t.gas > MEMO_GAS_MAX) {
    throw new Error("Circle request refused: gas is not that of a memo payment.");
  }
  const to = config.wallets[t.from === "desk" ? "receiver" : "desk"].address;
  const m = encodeMemoPayment({ to, valueWei: t.valueWei, memoId: t.memoId, memoText: t.memoText });
  const review = reviewMemoCall({ to: MEMO_CONTRACT, value: 0n, data: m.calldata }, [to]);
  if (!review.ok) throw new Error(`Circle request refused: ${review.detail}`);
  return {
    to,
    inner: m.inner,
    request: {
      walletId: config.wallets[t.from].id,
      contractAddress: MEMO_CONTRACT,
      callData: m.calldata,
      refId: t.requestId,
      idempotencyKey: idempotencyKeyFor(t.requestId),
      fee: feeConfig(t),
    },
  };
}

export interface CircleTx {
  id: string;
  state: string;
  txHash?: Hex;
  errorReason?: string;
}

/** The Circle calls the desk makes. The real one wraps the SDK; tests use a fake. */
export interface CircleApi {
  getWallet(id: string): Promise<{ address: string; blockchain: string }>;
  getToken(id: string): Promise<{ symbol: string; blockchain: string; isNative: boolean }>;
  /** Circle's current "low" fee tier on ARC-TESTNET (getFeeParameters). */
  lowFee(): Promise<CircleFeeQuote | undefined>;
  /** A recent transfer from this wallet whose refId (our request id) matches, if Circle has one. */
  findByRefId(walletId: string, refId: string): Promise<string | null>;
  createTransfer(req: CircleTransferRequest): Promise<{ id: string; state: string }>;
  createContractExecution(req: CircleMemoRequest): Promise<{ id: string; state: string }>;
  getTransaction(id: string): Promise<CircleTx>;
}

/** Circle states after which nothing will be broadcast. */
export const CIRCLE_TERMINAL = new Set(["FAILED", "DENIED", "CANCELLED"]);

/** Both wallets must exist at Circle on Arc testnet, at the configured addresses. null = fine. */
export async function checkWallets(config: CircleConfig, api: CircleApi): Promise<string | null> {
  for (const side of ["desk", "receiver"] as const) {
    const want = config.wallets[side];
    const got = await api.getWallet(want.id);
    if (got.blockchain !== CIRCLE_BLOCKCHAIN) {
      return `The ${side} Circle wallet is on ${got.blockchain}, not ${CIRCLE_BLOCKCHAIN}.`;
    }
    if (got.address.toLowerCase() !== want.address.toLowerCase()) {
      return `The ${side} Circle wallet's address does not match ${side === "desk" ? CIRCLE_ENV.deskAddress : CIRCLE_ENV.receiverAddress}.`;
    }
  }
  const token = await api.getToken(ARC_TESTNET_NATIVE_USDC);
  if (!token.isNative || token.symbol !== "USDC" || token.blockchain !== CIRCLE_BLOCKCHAIN) {
    return `Circle's token ${ARC_TESTNET_NATIVE_USDC} is not native USDC on ${CIRCLE_BLOCKCHAIN}.`;
  }
  return null;
}

export type DriveOutcome =
  | { kind: "hash"; circleId: string; txHash: Hex; state: string }
  | { kind: "failed"; state: string; reason: string }
  | { kind: "pending"; circleId: string; state: string };

export interface DriveDeps {
  api: CircleApi;
  /** Writes the journal. Called with "request" before Circle is called, "id" once Circle answers. */
  seal: (what: "request" | "id", circleId?: string) => void;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  timeoutMs: number;
}

/**
 * Create (once) and follow one Circle transfer until it has a hash, fails for good, or the
 * time runs out. With a known Circle id it only follows: it never creates again.
 */
export async function driveCircleTransfer(
  deps: DriveDeps,
  state: { request: CircleTransferRequest | CircleMemoRequest; circleId: string | null },
): Promise<DriveOutcome> {
  let id = state.circleId;
  if (!id) {
    deps.seal("request");
    // An earlier attempt may have reached Circle without us learning its id: follow that one.
    id = await deps.api.findByRefId(state.request.walletId, state.request.refId);
    if (!id) {
      try {
        const req = state.request;
        id = (
          "contractAddress" in req
            ? await deps.api.createContractExecution(req)
            : await deps.api.createTransfer(req)
        ).id;
      } catch (e) {
        if (e instanceof CircleRequestError && e.refused) {
          return { kind: "failed", state: "REFUSED", reason: e.message };
        }
        throw e;
      }
    }
    deps.seal("id", id);
  }
  const deadline = deps.now() + deps.timeoutMs;
  for (;;) {
    const tx = await deps.api.getTransaction(id);
    // A hash means it reached the chain: the proof reads the chain, whatever Circle calls it.
    if (tx.txHash) return { kind: "hash", circleId: id, txHash: tx.txHash, state: tx.state };
    if (CIRCLE_TERMINAL.has(tx.state)) {
      return { kind: "failed", state: tx.state, reason: tx.errorReason ?? "not given" };
    }
    if (deps.now() >= deadline) return { kind: "pending", circleId: id, state: tx.state };
    await deps.sleep(1_000);
  }
}

/**
 * A Circle error with its HTTP status kept and its text replaced (see circleErrorText).
 * A 4xx is a definite refusal (nothing was created), except 408, 409 and 429, which are temporary.
 */
export class CircleRequestError extends Error {
  readonly status: number | null;
  constructor(message: string, status: number | null) {
    super(message);
    this.name = "CircleRequestError";
    this.status = status;
  }
  get refused(): boolean {
    const s = this.status;
    return s !== null && s >= 400 && s < 500 && s !== 408 && s !== 409 && s !== 429;
  }
  static from(e: unknown): CircleRequestError {
    if (e instanceof CircleRequestError) return e;
    const status = (e as { response?: { status?: unknown } })?.response?.status ?? (e as { status?: unknown })?.status;
    return new CircleRequestError(circleErrorText(e), typeof status === "number" ? status : null);
  }
}

/**
 * Which journal records a restart picks up on its own. A Circle request that never got an id
 * is left alone: it is resumed only when someone runs the same request again, so an outage can
 * never turn several clicks into several payments later.
 */
export function autoResumable(r: {
  status: string;
  txHash: unknown;
  circle?: { id: string | null };
}): boolean {
  if (r.status !== "submitted" && r.status !== "signed" && r.status !== "pending") return false;
  return r.txHash !== null || !!r.circle?.id;
}

/**
 * Circle errors as a fixed sentence with only the HTTP status and Circle's numeric code.
 * The SDK's own message can carry request headers, so it is never passed on.
 */
export function circleErrorText(e: unknown): string {
  const r = (e as { response?: { status?: unknown; data?: { code?: unknown } } })?.response;
  // Circle's SDK puts status and code on the error itself; axios-style errors put them under response.
  const own = e as { status?: unknown; code?: unknown };
  const status = typeof r?.status === "number" ? r.status : typeof own?.status === "number" ? own.status : null;
  const code = typeof r?.data?.code === "number" ? r.data.code : typeof own?.code === "number" ? own.code : null;
  if (status === null && code === null) {
    // An error carrying only Circle's fixed "API parameter invalid/missing" wording is a refusal. Only
    // that wording is matched, never passed on. (3fec81d said this came from the SDK validating before
    // sending; that was never shown. The 27 Nov refusals were HTTP 400, code 2, from Circle's API.)
    const m = e instanceof Error ? e.message : "";
    if (/^API parameter (invalid|missing)/i.test(m)) return "Circle refused the request: a parameter was invalid. Nothing was sent.";
    return "Circle could not be reached.";
  }
  // Circle may list the rejected fields; only names that look like a field path are kept.
  const list = (r?.data as { errors?: unknown } | undefined)?.errors ?? (own as { errors?: unknown }).errors;
  const fields = (Array.isArray(list) ? list : [])
    .map((x) => (x as { location?: unknown })?.location)
    .filter((l): l is string => typeof l === "string" && /^[A-Za-z0-9_.[\]]{1,64}$/.test(l))
    .slice(0, 5);
  const named = fields.length ? ` Field${fields.length > 1 ? "s" : ""}: ${fields.join(", ")}.` : "";
  return `Circle refused the request (HTTP ${status ?? "?"}, code ${code ?? "?"}).${named}`;
}
