/**
 * Local proof of inclusion. Pure: no network, no key, no clock.
 *
 * An RPC operator can say anything. These functions let the desk (or anyone holding an
 * evidence file) recompute, from raw block data, that
 *   1. the signed bytes hash to the transaction hash and recover to the sender,
 *   2. that transaction sits at its index under the block's transactionsRoot,
 *   3. a success receipt sits at the same index under the block's receiptsRoot,
 *   4. the header carrying those two roots hashes to the block hash.
 * What is left to trust is only that the block hash is on the canonical chain, which is
 * what the operator quorum and the finalized tag are for.
 */
import {
  hexToBytes,
  keccak256,
  parseTransaction,
  recoverTransactionAddress,
  toHex,
  toRlp,
  type Hex,
  type TransactionSerialized,
} from "viem";

type RlpInput = Hex | RlpInput[];

/** Minimal big-endian integer for RLP: zero is the empty string. */
export function rlpInt(value: bigint | number | string | null | undefined): Hex {
  if (value === null || value === undefined) return "0x";
  const n = BigInt(value);
  if (n === 0n) return "0x";
  const hex = n.toString(16);
  return `0x${hex.length % 2 ? "0" : ""}${hex}`;
}

function nibbles(bytes: Uint8Array): number[] {
  const out: number[] = [];
  for (const b of bytes) out.push(b >> 4, b & 15);
  return out;
}

/** Hex-prefix encoding of a nibble path (Yellow Paper, appendix C). */
function compact(path: number[], leaf: boolean): Hex {
  const odd = path.length % 2 === 1;
  const head = (leaf ? 2 : 0) + (odd ? 1 : 0);
  const full = odd ? [head, ...path] : [head, 0, ...path];
  const bytes = new Uint8Array(full.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = (full[2 * i]! << 4) | full[2 * i + 1]!;
  return toHex(bytes);
}

interface Item {
  key: number[];
  value: Hex;
}

function build(items: Item[], depth: number): RlpInput {
  if (items.length === 1) {
    const only = items[0]!;
    return [compact(only.key.slice(depth), true), only.value];
  }
  const first = items[0]!.key;
  let shared = first.length - depth;
  for (const item of items) {
    let i = 0;
    while (i < shared && item.key[depth + i] === first[depth + i]) i++;
    shared = i;
  }
  if (shared > 0) {
    return [
      compact(first.slice(depth, depth + shared), false),
      reference(build(items, depth + shared)),
    ];
  }
  const branch: RlpInput[] = [];
  for (let n = 0; n < 16; n++) {
    const under = items.filter((item) => item.key[depth] === n);
    branch.push(under.length ? reference(build(under, depth + 1)) : "0x");
  }
  // RLP-encoded keys are prefix-free, so no value ever ends at a branch.
  branch.push("0x");
  return branch;
}

/** A child shorter than 32 bytes is embedded; anything longer is referenced by hash. */
function reference(node: RlpInput): RlpInput {
  const encoded = toRlp(node);
  return (encoded.length - 2) / 2 < 32 ? node : keccak256(encoded);
}

export const EMPTY_ROOT: Hex = keccak256("0x80");

/** Root of the index-keyed trie Ethereum uses for a block's transactions and receipts. */
export function orderedTrieRoot(values: readonly Hex[]): Hex {
  if (values.length === 0) return EMPTY_ROOT;
  const items = values.map((value, index) => ({
    key: nibbles(hexToBytes(toRlp(rlpInt(index)))),
    value,
  }));
  return keccak256(toRlp(build(items, 0)));
}

export interface RawLog {
  address: Hex;
  topics: Hex[];
  data: Hex;
}

export interface RawReceipt {
  type: Hex | string;
  status: Hex | string;
  cumulativeGasUsed: Hex | string;
  logsBloom: Hex;
  logs: RawLog[];
}

/** Consensus encoding of a receipt, as it is stored under receiptsRoot. */
export function encodeReceipt(r: RawReceipt): Hex {
  const ok = r.status === "success" || BigInt(r.status) === 1n;
  const body = toRlp([
    ok ? "0x01" : "0x",
    rlpInt(r.cumulativeGasUsed),
    r.logsBloom,
    r.logs.map((log) => [log.address, log.topics, log.data]),
  ]);
  const type = Number(BigInt(r.type || "0x0"));
  return type === 0 ? body : (`0x${type.toString(16).padStart(2, "0")}${body.slice(2)}` as Hex);
}

/** The JSON-RPC header fields, exactly as an operator returns them. */
export interface RawHeader {
  hash: Hex;
  parentHash: Hex;
  sha3Uncles: Hex;
  miner: Hex;
  stateRoot: Hex;
  transactionsRoot: Hex;
  receiptsRoot: Hex;
  logsBloom: Hex;
  difficulty: Hex;
  number: Hex;
  gasLimit: Hex;
  gasUsed: Hex;
  timestamp: Hex;
  extraData: Hex;
  mixHash: Hex;
  nonce: Hex;
  baseFeePerGas?: Hex | null;
  withdrawalsRoot?: Hex | null;
  blobGasUsed?: Hex | null;
  excessBlobGas?: Hex | null;
  parentBeaconBlockRoot?: Hex | null;
  requestsHash?: Hex | null;
}

/** keccak256 of the RLP header. Later-fork fields are appended only when the chain reports them. */
export function headerHash(h: RawHeader): Hex {
  const fields: Hex[] = [
    h.parentHash,
    h.sha3Uncles,
    h.miner,
    h.stateRoot,
    h.transactionsRoot,
    h.receiptsRoot,
    h.logsBloom,
    rlpInt(h.difficulty),
    rlpInt(h.number),
    rlpInt(h.gasLimit),
    rlpInt(h.gasUsed),
    rlpInt(h.timestamp),
    h.extraData,
    h.mixHash,
    h.nonce,
  ];
  if (h.baseFeePerGas != null) fields.push(rlpInt(h.baseFeePerGas));
  if (h.withdrawalsRoot != null) fields.push(h.withdrawalsRoot);
  if (h.blobGasUsed != null) fields.push(rlpInt(h.blobGasUsed));
  if (h.excessBlobGas != null) fields.push(rlpInt(h.excessBlobGas));
  if (h.parentBeaconBlockRoot != null) fields.push(h.parentBeaconBlockRoot);
  if (h.requestsHash != null) fields.push(h.requestsHash);
  return keccak256(toRlp(fields));
}

export interface Attestation {
  /** Operator name, e.g. "circle". */
  provider: string;
  ok: boolean;
  blockHash?: Hex;
  blockNumber?: string;
  status?: "success" | "reverted";
  error?: string;
}

/** Everything needed to re-check one transfer with no network and no trust in this desk. */
export interface Evidence {
  version: 1;
  chainId: number;
  txHash: Hex;
  /** Raw signed transactions of the whole block, in order. */
  blockTransactions: Hex[];
  /** Raw receipts of the whole block, in order. */
  blockReceipts: RawReceipt[];
  header: RawHeader;
  /** Position of the transfer in the block. */
  index: number;
  /** What each independent operator said about the same hash. */
  attestations: Attestation[];
  /** Highest block the chain reported as final when this was gathered, if the operator exposes it. */
  finalizedBlock: string | null;
  gatheredAt: string;
}

export interface Expected {
  from: string;
  to: string;
  valueWei: string;
  chainId: number;
}

export interface Check {
  id: "signature" | "intent" | "tx-root" | "receipt-root" | "header" | "quorum" | "final";
  label: string;
  ok: boolean;
  detail: string;
}

export interface Verdict {
  /** Every cryptographic check passed and no operator dissented. */
  proven: boolean;
  /** Proven, and the chain reported the block as final. */
  final: boolean;
  status: "success" | "reverted" | "unknown";
  blockNumber: string;
  blockHash: Hex;
  from: string;
  to: string | null;
  valueWei: string;
  agreeing: string[];
  dissenting: string[];
  checks: Check[];
}

const same = (a?: string | null, b?: string | null) =>
  (a ?? "").toLowerCase() === (b ?? "").toLowerCase();

/**
 * Re-derive the whole claim from raw bytes. `expected` is the signed intent when the desk
 * made the transfer; leave it out to verify a stranger's transaction.
 */
export async function verifyEvidence(ev: Evidence, expected?: Expected): Promise<Verdict> {
  const checks: Check[] = [];
  const raw = ev.blockTransactions[ev.index];
  const parsed = raw ? parseTransaction(raw as TransactionSerialized) : null;
  let signer = "";
  try {
    if (raw) {
      signer = await recoverTransactionAddress({
        serializedTransaction: raw as TransactionSerialized,
      });
    }
  } catch {
    signer = "";
  }
  const hashOk = !!raw && keccak256(raw) === ev.txHash.toLowerCase();
  checks.push({
    id: "signature",
    label: "Signature",
    ok: hashOk && signer !== "",
    detail: hashOk
      ? `The raw bytes hash to this transaction and the signature recovers to ${signer}.`
      : "The raw bytes at this index do not hash to this transaction.",
  });

  const to = parsed?.to ?? null;
  const valueWei = (parsed?.value ?? 0n).toString();
  if (expected) {
    const ok =
      same(signer, expected.from) &&
      same(to, expected.to) &&
      valueWei === expected.valueWei &&
      parsed?.chainId === expected.chainId &&
      (parsed?.data ?? "0x") === "0x";
    checks.push({
      id: "intent",
      label: "Matches what was signed",
      ok,
      detail: ok
        ? "Sender, receiver, amount and chain id in the block equal the signed intent. No calldata."
        : "The transaction in the block differs from the signed intent.",
    });
  }

  const txRoot = orderedTrieRoot(ev.blockTransactions);
  const txOk = txRoot === ev.header.transactionsRoot.toLowerCase();
  checks.push({
    id: "tx-root",
    label: "In the block",
    ok: txOk,
    detail: txOk
      ? `Recomputed the transactions root over ${ev.blockTransactions.length} transactions. It equals the header.`
      : `Recomputed transactions root ${txRoot} is not the header's.`,
  });

  const receipt = ev.blockReceipts[ev.index];
  const receiptRoot = orderedTrieRoot(ev.blockReceipts.map(encodeReceipt));
  const rcOk = receiptRoot === ev.header.receiptsRoot.toLowerCase();
  const succeeded = !!receipt && (receipt.status === "success" || BigInt(receipt.status) === 1n);
  checks.push({
    id: "receipt-root",
    label: "Executed",
    ok: rcOk && succeeded,
    detail: !rcOk
      ? `Recomputed receipts root ${receiptRoot} is not the header's.`
      : succeeded
        ? "Recomputed the receipts root. It equals the header, and this receipt's status is success."
        : "The receipts root is right, and this receipt's status is reverted.",
  });

  const computed = headerHash(ev.header);
  const headerOk = computed === ev.header.hash.toLowerCase();
  checks.push({
    id: "header",
    label: "Block hash",
    ok: headerOk,
    detail: headerOk
      ? "The header that carries both roots hashes to the block hash."
      : `The header hashes to ${computed}, not the block hash.`,
  });

  const placed = ev.attestations.filter((a) => a.ok && a.blockHash);
  const agreeing = placed.filter((a) => same(a.blockHash, ev.header.hash)).map((a) => a.provider);
  const dissenting = placed
    .filter((a) => !same(a.blockHash, ev.header.hash))
    .map((a) => a.provider);
  const quorumOk = agreeing.length >= 2 && dissenting.length === 0;
  checks.push({
    id: "quorum",
    label: "Independent operators",
    ok: quorumOk,
    detail:
      dissenting.length > 0
        ? `${dissenting.join(", ")} placed this transaction in a different block.`
        : `${agreeing.length} of ${ev.attestations.length} operators place it in this exact block${agreeing.length ? ` (${agreeing.join(", ")})` : ""}.`,
  });

  const blockNumber = BigInt(ev.header.number).toString();
  const finalKnown = ev.finalizedBlock !== null;
  const isFinal = finalKnown && BigInt(ev.finalizedBlock!) >= BigInt(ev.header.number);
  checks.push({
    id: "final",
    label: "Final",
    ok: isFinal,
    detail: !finalKnown
      ? "The operator did not report a finalized block."
      : isFinal
        ? `The chain reports block ${ev.finalizedBlock} as final, at or past this one.`
        : `Finality is at block ${ev.finalizedBlock}, before this one.`,
  });

  const proven = checks.filter((c) => c.id !== "final").every((c) => c.ok);
  return {
    proven,
    final: proven && isFinal,
    status: !rcOk || !receipt ? "unknown" : succeeded ? "success" : "reverted",
    blockNumber,
    blockHash: ev.header.hash,
    from: signer,
    to,
    valueWei,
    agreeing,
    dissenting,
    checks,
  };
}
