/**
 * The desk's one exception to "no calldata": a USDC payment to its own wallet, carried by Arc's
 * Memo contract so the payment and its reference land together. Pure: no network, no key.
 *
 * Approved by the user on 27 Nov 2026 (option A). The only allowed shape is
 *   Memo(0x5294…e505).memo(USDC(0x3600…0000), USDC.transfer(ourWallet, amount), memoId, memoData)
 * with transaction value 0 (memo is not payable). Arc runs the inner transfer on the sender's
 * behalf (CallFrom), so the money moves from the desk's wallet exactly as a plain send would.
 * Every other contract, function, inner target, inner function or recipient is refused, as is a
 * nested memo, a non-zero value, an oversized memo or any extra bytes.
 *
 * Sources: docs.arc.io/arc/concepts/transaction-memos, .../references/contract-addresses,
 * .../tutorials/send-usdc-with-transaction-memo, .../references/usdc-system-events.
 */
import {
  decodeEventLog,
  decodeFunctionData,
  encodeFunctionData,
  keccak256,
  parseAbi,
  size,
  stringToHex,
  type Hex,
} from "viem";
import { MAX_TRANSFER_WEI } from "./policy.ts";

/** Predeployed Memo contract; the same address on testnet and mainnet. */
export const MEMO_CONTRACT = "0x5294E9927c3306DcBaDb03fe70b92e01cCede505" as const;
/** Arc's ERC-20 interface to native USDC (6 decimals; the same balance as native, 18 decimals). */
export const USDC_ERC20 = "0x3600000000000000000000000000000000000000" as const;
/** Arc's system emitter: one Transfer log, 18 decimals, for every native USDC movement. */
export const NATIVE_USDC_EMITTER = "0xffffFFFfFFffffffffffffffFfFFFfffFFFfFFfE" as const;
/** The most gas a memo payment may use: the Memo wrapper plus the inner USDC transfer. */
export const MEMO_GAS_MAX = 300_000n;
/** The memo is text for people and the books. It is never executed. */
export const MEMO_DATA_MAX_BYTES = 256;

const SCALE = 1_000_000_000_000n; // native wei per ERC-20 unit (18 vs 6 decimals)

const ABI = parseAbi([
  "function memo(address target, bytes data, bytes32 memoId, bytes memoData)",
  "function transfer(address to, uint256 value) returns (bool)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
  "event Memo(address indexed sender, address indexed target, bytes32 callDataHash, bytes32 indexed memoId, bytes memo, uint256 memoIndex)",
]);

const lc = (a: string | null | undefined) => (a ?? "").toLowerCase();

/** 0x + 64 hex as given, or text of 1 to 32 bytes right-padded with zeros (how the books read it back). */
export function memoIdFrom(input: string): Hex {
  const s = input.trim();
  if (/^0x[0-9a-fA-F]{64}$/.test(s)) return s.toLowerCase() as Hex;
  if (s === "") throw new Error("A memo id is required.");
  const bytes = new TextEncoder().encode(s).length;
  if (bytes > 32) throw new Error("A memo id must be at most 32 bytes of text, or 0x + 64 hex.");
  return stringToHex(s, { size: 32 });
}

export interface MemoPayment {
  /** What the transaction carries to the Memo contract. */
  calldata: Hex;
  /** The inner USDC.transfer call. */
  inner: Hex;
  memoId: Hex;
  memoData: Hex;
}

/** Builds the one allowed call. The recipient is chosen by the caller only among the desk's own wallets (checked by the review). */
export function encodeMemoPayment(p: {
  to: Hex;
  valueWei: bigint;
  memoId: Hex;
  memoText?: string;
}): MemoPayment {
  if (p.valueWei <= 0n || p.valueWei > MAX_TRANSFER_WEI) {
    throw new Error("Memo payment refused: amount is outside the per-transfer cap.");
  }
  if (p.valueWei % SCALE !== 0n) {
    throw new Error("Memo payment refused: amount must have at most 6 decimal places.");
  }
  const memoData = p.memoText ? stringToHex(p.memoText) : "0x";
  if (size(memoData) > MEMO_DATA_MAX_BYTES) {
    throw new Error(`Memo payment refused: the memo is longer than ${MEMO_DATA_MAX_BYTES} bytes.`);
  }
  const inner = encodeFunctionData({
    abi: ABI,
    functionName: "transfer",
    args: [p.to, p.valueWei / SCALE],
  });
  const calldata = encodeFunctionData({
    abi: ABI,
    functionName: "memo",
    args: [USDC_ERC20, inner, p.memoId, memoData],
  });
  return { calldata, inner, memoId: p.memoId, memoData };
}

export type MemoReview =
  | { ok: true; recipient: Hex; valueWei: bigint; memoId: Hex; memoData: Hex; inner: Hex }
  | { ok: false; code: string; detail: string };

const no = (code: string, detail: string): MemoReview => ({ ok: false, code, detail });

/**
 * The exception, checked from the raw transaction fields. Decoding is followed by re-encoding:
 * any bytes the decoder would ignore make the call differ, and it is refused.
 */
export function reviewMemoCall(
  tx: { to: string | null; value: bigint; data: Hex },
  ourWallets: readonly string[],
): MemoReview {
  if (lc(tx.to) !== lc(MEMO_CONTRACT)) {
    return no("DESTINATION_LOCKED", "The only contract the desk will call is Arc's Memo contract.");
  }
  if (tx.value !== 0n) {
    return no(
      "MEMO_VALUE",
      "Memo is not payable: the transaction value must be 0. The payment is the inner USDC transfer.",
    );
  }
  let outer;
  try {
    outer = decodeFunctionData({ abi: ABI, data: tx.data });
  } catch {
    return no(
      "CALLDATA_REFUSED",
      "Only Memo's memo(target, data, memoId, memoData) may be called.",
    );
  }
  if (outer.functionName !== "memo") {
    return no(
      "CALLDATA_REFUSED",
      "Only Memo's memo(target, data, memoId, memoData) may be called.",
    );
  }
  const [target, inner, memoId, memoData] = outer.args;
  if (
    encodeFunctionData({ abi: ABI, functionName: "memo", args: outer.args }) !==
    tx.data.toLowerCase()
  ) {
    return no("CALLDATA_REFUSED", "The memo call carries extra bytes.");
  }
  if (lc(target) === lc(MEMO_CONTRACT)) {
    return no("MEMO_NESTED", "A memo inside a memo is refused.");
  }
  if (lc(target) !== lc(USDC_ERC20)) {
    return no("CALLDATA_REFUSED", "The memo's inner call must go to USDC (0x3600…0000).");
  }
  if (size(memoData) > MEMO_DATA_MAX_BYTES) {
    return no("MEMO_TOO_LONG", `The memo is longer than ${MEMO_DATA_MAX_BYTES} bytes.`);
  }
  let call;
  try {
    call = decodeFunctionData({ abi: ABI, data: inner });
  } catch {
    return no("CALLDATA_REFUSED", "The memo's inner call must be USDC.transfer(to, amount).");
  }
  if (call.functionName !== "transfer") {
    return no("CALLDATA_REFUSED", "The memo's inner call must be USDC.transfer(to, amount).");
  }
  if (
    encodeFunctionData({ abi: ABI, functionName: "transfer", args: call.args }) !==
    inner.toLowerCase()
  ) {
    return no("CALLDATA_REFUSED", "The inner transfer carries extra bytes.");
  }
  const [recipient, amount6] = call.args;
  if (!ourWallets.some((w) => lc(w) === lc(recipient))) {
    return no("DESTINATION_LOCKED", "A memo payment may only go to the desk's own wallet.");
  }
  if (amount6 <= 0n) return no("AMOUNT_NOT_POSITIVE", "The amount must be above zero.");
  const valueWei = amount6 * SCALE;
  if (valueWei > MAX_TRANSFER_WEI) {
    return no("AMOUNT_CAP", "The amount is above the per-transfer cap.");
  }
  return { ok: true, recipient, valueWei, memoId, memoData, inner };
}

export interface ReceiptLog {
  address: string;
  topics: readonly Hex[];
  data: Hex;
}

/**
 * From the transaction's own receipt: Arc's native Transfer log shows the money moving from the
 * sender to our wallet for the exact amount, and Memo's event names this memo id over this exact
 * inner call. Both must be there.
 */
export function checkMemoReceipt(
  logs: readonly ReceiptLog[],
  want: { from: string; to: string; valueWei: bigint; memoId: Hex; inner: Hex },
): { ok: boolean; detail: string } {
  const decoded = logs.flatMap((l) => {
    try {
      return [
        {
          address: l.address,
          ev: decodeEventLog({ abi: ABI, topics: l.topics as [Hex, ...Hex[]], data: l.data }),
        },
      ];
    } catch {
      return [];
    }
  });
  const paid = decoded.some(
    ({ address, ev }) =>
      lc(address) === lc(NATIVE_USDC_EMITTER) &&
      ev.eventName === "Transfer" &&
      lc(ev.args.from) === lc(want.from) &&
      lc(ev.args.to) === lc(want.to) &&
      ev.args.value === want.valueWei,
  );
  if (!paid) {
    return {
      ok: false,
      detail: "The receipt has no USDC transfer of the exact amount from the sender to our wallet.",
    };
  }
  const memo = decoded.some(
    ({ address, ev }) =>
      lc(address) === lc(MEMO_CONTRACT) &&
      ev.eventName === "Memo" &&
      lc(ev.args.sender) === lc(want.from) &&
      lc(ev.args.target) === lc(USDC_ERC20) &&
      lc(ev.args.memoId) === lc(want.memoId) &&
      lc(ev.args.callDataHash) === lc(keccak256(want.inner)),
  );
  if (!memo) {
    return {
      ok: false,
      detail: "The receipt has no Memo event for this memo id over this exact transfer.",
    };
  }
  return {
    ok: true,
    detail:
      "The receipt shows the USDC arriving in our wallet for the exact amount, and the Memo event with this memo id.",
  };
}
