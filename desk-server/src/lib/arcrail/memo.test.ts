import assert from "node:assert/strict";
import { test } from "node:test";
import {
  encodeAbiParameters,
  encodeEventTopics,
  encodeFunctionData,
  keccak256,
  parseAbi,
  type Hex,
} from "viem";
import {
  MEMO_CONTRACT,
  MEMO_DATA_MAX_BYTES,
  NATIVE_USDC_EMITTER,
  USDC_ERC20,
  checkMemoReceipt,
  encodeMemoPayment,
  memoIdFrom,
  reviewMemoCall,
} from "./memo.ts";
import { decodeMemoId } from "../poc/chain.server.ts";

const DESK = "0x1111111111111111111111111111111111111111" as Hex;
const RECEIVER = "0x2222222222222222222222222222222222222222" as Hex;
const STRANGER = "0x3333333333333333333333333333333333333333" as Hex;
const OURS = [RECEIVER, DESK];
const CENT = 10_000_000_000_000_000n; // 0.01 USDC in native wei

const abi = parseAbi([
  "function memo(address target, bytes data, bytes32 memoId, bytes memoData)",
  "function transfer(address to, uint256 value) returns (bool)",
  "function approve(address spender, uint256 value) returns (bool)",
  "function other(address target, bytes data, bytes32 memoId, bytes memoData)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
  "event Memo(address indexed sender, address indexed target, bytes32 callDataHash, bytes32 indexed memoId, bytes memo, uint256 memoIndex)",
]);

const good = () =>
  encodeMemoPayment({
    to: RECEIVER,
    valueWei: CENT,
    memoId: memoIdFrom("inv_42"),
    memoText: "INV-42",
  });

/* ── memo id ─────────────────────────────────────────────────── */

test("a memo id is short text right-padded to 32 bytes, read back the way the books read it", () => {
  const id = memoIdFrom("inv_42");
  assert.equal(id.length, 66);
  assert.equal(decodeMemoId(id), "inv_42");
  const hex = "0x" + "ab".repeat(32);
  assert.equal(memoIdFrom(hex), hex);
  assert.throws(() => memoIdFrom(""), /memo id/);
  assert.throws(() => memoIdFrom("x".repeat(33)), /32 bytes/);
});

/* ── the one allowed shape ───────────────────────────────────── */

test("Memo.memo wrapping USDC.transfer to our own wallet, value 0, passes", () => {
  const m = good();
  const r = reviewMemoCall({ to: MEMO_CONTRACT, value: 0n, data: m.calldata }, OURS);
  assert.ok(r.ok, r.ok ? "" : r.code);
  assert.equal(r.recipient.toLowerCase(), RECEIVER.toLowerCase());
  assert.equal(r.valueWei, CENT);
  assert.equal(r.memoId, memoIdFrom("inv_42"));
  // The inner call really is USDC.transfer(receiver, 10000) at 6 decimals.
  assert.equal(
    m.inner,
    encodeFunctionData({ abi, functionName: "transfer", args: [RECEIVER, 10_000n] }),
  );
});

/* ── refusals ────────────────────────────────────────────────── */

const refuse = (tx: { to: string | null; value: bigint; data: Hex }, code: string) => {
  const r = reviewMemoCall(tx, OURS);
  assert.equal(r.ok, false, `expected ${code}`);
  assert.equal((r as { code: string }).code, code);
};
const outer = (target: Hex, inner: Hex, memoData: Hex = "0x") =>
  encodeFunctionData({
    abi,
    functionName: "memo",
    args: [target, inner, memoIdFrom("x"), memoData],
  });
const transfer = (to: Hex, amount6: bigint) =>
  encodeFunctionData({ abi, functionName: "transfer", args: [to, amount6] });

test("any other contract is refused", () => {
  refuse({ to: USDC_ERC20, value: 0n, data: good().calldata }, "DESTINATION_LOCKED");
  refuse({ to: STRANGER, value: 0n, data: good().calldata }, "DESTINATION_LOCKED");
  refuse({ to: null, value: 0n, data: good().calldata }, "DESTINATION_LOCKED");
});

test("a wrong selector on the Memo contract is refused", () => {
  const other = encodeFunctionData({
    abi,
    functionName: "other",
    args: [USDC_ERC20, transfer(RECEIVER, 10_000n), memoIdFrom("x"), "0x"],
  });
  refuse({ to: MEMO_CONTRACT, value: 0n, data: other }, "CALLDATA_REFUSED");
  refuse({ to: MEMO_CONTRACT, value: 0n, data: "0xdeadbeef" }, "CALLDATA_REFUSED");
  refuse({ to: MEMO_CONTRACT, value: 0n, data: "0x" }, "CALLDATA_REFUSED");
});

test("a non-zero value is refused (memo is not payable)", () => {
  refuse({ to: MEMO_CONTRACT, value: 1n, data: good().calldata }, "MEMO_VALUE");
});

test("a wrong inner target is refused, and a nested memo is named as such", () => {
  refuse(
    { to: MEMO_CONTRACT, value: 0n, data: outer(STRANGER, transfer(RECEIVER, 10_000n)) },
    "CALLDATA_REFUSED",
  );
  refuse({ to: MEMO_CONTRACT, value: 0n, data: outer(RECEIVER, "0x") }, "CALLDATA_REFUSED");
  refuse(
    { to: MEMO_CONTRACT, value: 0n, data: outer(MEMO_CONTRACT, good().calldata) },
    "MEMO_NESTED",
  );
});

test("a wrong inner selector is refused", () => {
  const approve = encodeFunctionData({ abi, functionName: "approve", args: [RECEIVER, 10_000n] });
  refuse({ to: MEMO_CONTRACT, value: 0n, data: outer(USDC_ERC20, approve) }, "CALLDATA_REFUSED");
});

test("a recipient that is not one of our wallets is refused", () => {
  refuse(
    { to: MEMO_CONTRACT, value: 0n, data: outer(USDC_ERC20, transfer(STRANGER, 10_000n)) },
    "DESTINATION_LOCKED",
  );
});

test("amounts outside the caps are refused", () => {
  refuse(
    { to: MEMO_CONTRACT, value: 0n, data: outer(USDC_ERC20, transfer(RECEIVER, 1_000_001n)) },
    "AMOUNT_CAP",
  );
  refuse(
    { to: MEMO_CONTRACT, value: 0n, data: outer(USDC_ERC20, transfer(RECEIVER, 0n)) },
    "AMOUNT_NOT_POSITIVE",
  );
  assert.throws(
    () =>
      encodeMemoPayment({
        to: RECEIVER,
        valueWei: 1_000_000_000_000_000_001n,
        memoId: memoIdFrom("x"),
      }),
    /cap/,
  );
});

test("an oversized memo, or bytes hidden after the call, are refused", () => {
  const long = ("0x" + "61".repeat(MEMO_DATA_MAX_BYTES + 1)) as Hex;
  refuse(
    { to: MEMO_CONTRACT, value: 0n, data: outer(USDC_ERC20, transfer(RECEIVER, 10_000n), long) },
    "MEMO_TOO_LONG",
  );
  const trailing = (good().calldata + "00") as Hex;
  refuse({ to: MEMO_CONTRACT, value: 0n, data: trailing }, "CALLDATA_REFUSED");
  const innerTrailing = outer(USDC_ERC20, (transfer(RECEIVER, 10_000n) + "ab") as Hex);
  refuse({ to: MEMO_CONTRACT, value: 0n, data: innerTrailing }, "CALLDATA_REFUSED");
  assert.throws(
    () =>
      encodeMemoPayment({
        to: RECEIVER,
        valueWei: CENT,
        memoId: memoIdFrom("x"),
        memoText: "a".repeat(257),
      }),
    /memo/,
  );
});

/* ── the receipt ─────────────────────────────────────────────── */

function logs(
  over: { value?: bigint; to?: Hex; memoId?: Hex; inner?: Hex; skipMemo?: boolean } = {},
) {
  const m = good();
  const transferLog = {
    address: NATIVE_USDC_EMITTER as Hex,
    topics: encodeEventTopics({
      abi,
      eventName: "Transfer",
      args: { from: DESK, to: over.to ?? RECEIVER },
    }) as Hex[],
    data: encodeAbiParameters([{ type: "uint256" }], [over.value ?? CENT]),
  };
  const memoLog = {
    address: MEMO_CONTRACT as Hex,
    topics: encodeEventTopics({
      abi,
      eventName: "Memo",
      args: { sender: DESK, target: USDC_ERC20, memoId: over.memoId ?? m.memoId },
    }) as Hex[],
    data: encodeAbiParameters(
      [{ type: "bytes32" }, { type: "bytes" }, { type: "uint256" }],
      [keccak256(over.inner ?? m.inner), m.memoData, 1n],
    ),
  };
  return over.skipMemo ? [transferLog] : [transferLog, memoLog];
}
const expect = () => {
  const m = good();
  return { from: DESK, to: RECEIVER, valueWei: CENT, memoId: m.memoId, inner: m.inner };
};

test("the receipt must show the money arriving and the memo, exactly", () => {
  assert.equal(checkMemoReceipt(logs(), expect()).ok, true);
  assert.equal(checkMemoReceipt(logs({ value: CENT - 1n }), expect()).ok, false);
  assert.equal(checkMemoReceipt(logs({ to: STRANGER }), expect()).ok, false);
  assert.equal(checkMemoReceipt(logs({ skipMemo: true }), expect()).ok, false);
  assert.equal(checkMemoReceipt(logs({ memoId: memoIdFrom("other") }), expect()).ok, false);
  assert.equal(checkMemoReceipt(logs({ inner: "0x1234" }), expect()).ok, false);
});
