/**
 * The only module that touches private keys. It exposes addresses and one narrow signing
 * function that re-checks the hard limits itself, so a bug elsewhere in the desk cannot
 * get a signature for anything but a capped transfer between the desk's own two wallets.
 */
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { keccak256, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { ARC_TESTNET_CHAIN_ID } from "./arc-chain.ts";
import { MAX_TRANSFER_WEI } from "./policy.ts";
import { readCircleConfig, type CircleSetting } from "./circle.ts";
import { MEMO_CONTRACT, MEMO_GAS_MAX, encodeMemoPayment, reviewMemoCall } from "./memo.ts";

/**
 * Settings and keys come from `.env` at the project root (gitignored), whichever way the
 * server was started. Values already set in the real environment win over the file.
 */
const ENV_FILE = resolve(process.cwd(), ".env");
function loadDotEnv() {
  if (!existsSync(ENV_FILE)) return;
  const already = new Set(Object.keys(process.env));
  const saved = Object.fromEntries([...already].map((k) => [k, process.env[k]]));
  process.loadEnvFile(ENV_FILE);
  for (const k of already) process.env[k] = saved[k];
}
loadDotEnv();

/** Server-only state. Defaults to `.data/` under the process root (gitignored). */
export const DATA_DIR = resolve(process.env.ARC_DATA_DIR?.trim() || join(process.cwd(), ".data"));
const KEY_FILE = join(DATA_DIR, "arc-keys.json");

interface Keys {
  desk: Hex;
  receiver: Hex;
}

interface Envelope {
  v: 1;
  kdf: "scrypt";
  salt: string;
  iv: string;
  tag: string;
  data: string;
}

export type KeyStore = "env" | "disk-encrypted" | "disk" | "memory" | "none" | "circle";

/**
 * A public, view-only copy (such as a hosted demo). It never loads, generates or uses a key:
 * it shows the two wallets from plain public addresses and the server refuses to sign.
 * Set by ARC_VIEW_ONLY=1, and assumed on any serverless host, where a generated key could
 * not be kept and must not be made.
 */
export const VIEW_ONLY =
  process.env.ARC_VIEW_ONLY === "1" ||
  !!process.env.AWS_LAMBDA_FUNCTION_NAME ||
  !!process.env.NETLIFY;

const isAddress = (v: unknown): v is Hex => typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v);

let keys: Keys | null = null;
let store: KeyStore = "memory";

const isKey = (v: unknown): v is Hex => typeof v === "string" && /^0x[0-9a-fA-F]{64}$/.test(v);
const isEnvelope = (v: unknown): v is Envelope =>
  !!v && typeof v === "object" && (v as Envelope).kdf === "scrypt";

function wrap(plain: Keys, passphrase: string): Envelope {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = scryptSync(passphrase, salt, 32, { N: 1 << 15, r: 8, p: 1, maxmem: 1 << 26 });
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(plain), "utf8"), cipher.final()]);
  return {
    v: 1,
    kdf: "scrypt",
    salt: salt.toString("hex"),
    iv: iv.toString("hex"),
    tag: cipher.getAuthTag().toString("hex"),
    data: data.toString("hex"),
  };
}

function unwrap(env: Envelope, passphrase: string): Keys {
  const key = scryptSync(passphrase, Buffer.from(env.salt, "hex"), 32, {
    N: 1 << 15,
    r: 8,
    p: 1,
    maxmem: 1 << 26,
  });
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(env.iv, "hex"));
  decipher.setAuthTag(Buffer.from(env.tag, "hex"));
  try {
    const plain = Buffer.concat([decipher.update(Buffer.from(env.data, "hex")), decipher.final()]);
    return JSON.parse(plain.toString("utf8")) as Keys;
  } catch {
    throw new Error(
      "The key file could not be opened with ARC_KEY_PASSPHRASE. Nothing was signed.",
    );
  }
}

function save(next: Keys, passphrase: string | undefined) {
  const tmp = `${KEY_FILE}.tmp`;
  writeFileSync(tmp, JSON.stringify(passphrase ? wrap(next, passphrase) : next), { mode: 0o600 });
  renameSync(tmp, KEY_FILE);
  try {
    chmodSync(KEY_FILE, 0o600);
  } catch {
    /* the volume does not support modes */
  }
}

function load(): Keys {
  if (keys) return keys;
  if (circleSetting().mode !== "off") {
    throw new Error("Local keys are not used while Circle wallet settings are present.");
  }
  const passphrase = process.env.ARC_KEY_PASSPHRASE || undefined;
  const envDesk = process.env.ARC_DESK_KEY;
  const envRecv = process.env.ARC_RECEIVER_KEY;
  if (envDesk || envRecv) {
    if (!isKey(envDesk) || !isKey(envRecv)) {
      throw new Error("Server key configuration is incomplete. Nothing was signed.");
    }
    keys = { desk: envDesk, receiver: envRecv };
    store = "env";
    return keys;
  }
  let onDisk: unknown;
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    onDisk = existsSync(KEY_FILE) ? JSON.parse(readFileSync(KEY_FILE, "utf8")) : undefined;
  } catch {
    onDisk = null;
  }
  if (isEnvelope(onDisk)) {
    if (!passphrase) {
      throw new Error("The key file is encrypted. Set ARC_KEY_PASSPHRASE. Nothing was signed.");
    }
    keys = unwrap(onDisk, passphrase);
    store = "disk-encrypted";
  } else if (onDisk && typeof onDisk === "object") {
    const plain = onDisk as Keys;
    if (!isKey(plain.desk) || !isKey(plain.receiver)) {
      throw new Error("The key file is present but unreadable. It was not overwritten.");
    }
    keys = { desk: plain.desk, receiver: plain.receiver };
    store = "disk";
    if (passphrase) {
      // A passphrase arrived after the file was written: encrypt it in place.
      save(keys, passphrase);
      store = "disk-encrypted";
    }
  } else if (onDisk === undefined) {
    keys = { desk: generatePrivateKey(), receiver: generatePrivateKey() };
    try {
      save(keys, passphrase);
      store = passphrase ? "disk-encrypted" : "disk";
    } catch {
      store = "memory";
    }
  } else {
    throw new Error("The key file is present but unreadable. It was not overwritten.");
  }
  if (!isKey(keys.desk) || !isKey(keys.receiver)) {
    keys = null;
    throw new Error("The key file is present but unreadable. It was not overwritten.");
  }
  return keys;
}

export type Wallet = "desk" | "receiver";

/**
 * Which signer this desk uses. View-only always wins. With any Circle setting present the
 * local keys are never loaded or generated, even if the Circle settings are incomplete.
 */
export function circleSetting(): CircleSetting {
  if (VIEW_ONLY) return { mode: "off" };
  return readCircleConfig(process.env);
}

function circleOrThrow() {
  const c = circleSetting();
  if (c.mode === "broken") {
    throw new Error(
      `Circle wallet settings are incomplete: ${c.problems.join("; ")}. Nothing was signed.`,
    );
  }
  return c;
}

export function addresses(): Record<Wallet, Hex> {
  if (VIEW_ONLY) {
    const desk = process.env.ARC_DESK_ADDRESS;
    const receiver = process.env.ARC_RECEIVER_ADDRESS;
    if (!isAddress(desk) || !isAddress(receiver)) {
      throw new Error(
        "This view-only copy has no wallet addresses set (ARC_DESK_ADDRESS, ARC_RECEIVER_ADDRESS).",
      );
    }
    return { desk, receiver };
  }
  const circle = circleOrThrow();
  if (circle.mode === "on") {
    return {
      desk: circle.config.wallets.desk.address,
      receiver: circle.config.wallets.receiver.address,
    };
  }
  const k = load();
  return {
    desk: privateKeyToAccount(k.desk).address,
    receiver: privateKeyToAccount(k.receiver).address,
  };
}

export function keyStore(): KeyStore {
  if (VIEW_ONLY) return "none";
  if (circleSetting().mode !== "off") return "circle";
  load();
  return store;
}

export interface TransferToSign {
  from: Wallet;
  valueWei: bigint;
  gas: bigint;
  maxFeePerGas: bigint;
  nonce: number;
}

/**
 * Sign one native transfer from one of the desk's wallets to the other. The destination,
 * chain id, calldata and tip are not parameters: they cannot be chosen by the caller.
 */
export async function signTransfer(t: TransferToSign): Promise<{ raw: Hex; hash: Hex; to: Hex }> {
  if (VIEW_ONLY) throw new Error("Signer refused: this is a view-only copy with no keys.");
  if (circleSetting().mode !== "off") {
    throw new Error("Signer refused: Circle wallets are configured, so local keys are not used.");
  }
  if (t.valueWei <= 0n || t.valueWei > MAX_TRANSFER_WEI) {
    throw new Error("Signer refused: amount is outside the per-transfer cap.");
  }
  if (t.gas < 21_000n || t.gas > 100_000n) {
    throw new Error("Signer refused: gas is not that of a plain transfer.");
  }
  const k = load();
  const account = privateKeyToAccount(t.from === "desk" ? k.desk : k.receiver);
  const to = privateKeyToAccount(t.from === "desk" ? k.receiver : k.desk).address;
  const raw = await account.signTransaction({
    type: "eip1559",
    chainId: ARC_TESTNET_CHAIN_ID,
    to,
    value: t.valueWei,
    data: "0x",
    gas: t.gas,
    nonce: t.nonce,
    maxFeePerGas: t.maxFeePerGas,
    maxPriorityFeePerGas: 0n,
  });
  return { raw, hash: keccak256(raw), to };
}

/**
 * The desk's one exception (see memo.ts): a USDC payment to the desk's other wallet, carried by
 * Arc's Memo contract with value 0. The recipient is not a parameter; the call is built here and
 * checked against the exception before the key is used.
 */
export async function signMemoPayment(
  t: TransferToSign & { memoId: Hex; memoText?: string },
): Promise<{ raw: Hex; hash: Hex; to: Hex; calldata: Hex; inner: Hex }> {
  if (VIEW_ONLY) throw new Error("Signer refused: this is a view-only copy with no keys.");
  if (circleSetting().mode !== "off") {
    throw new Error("Signer refused: Circle wallets are configured, so local keys are not used.");
  }
  if (t.gas < 21_000n || t.gas > MEMO_GAS_MAX) {
    throw new Error("Signer refused: gas is not that of a memo payment.");
  }
  const k = load();
  const account = privateKeyToAccount(t.from === "desk" ? k.desk : k.receiver);
  const to = privateKeyToAccount(t.from === "desk" ? k.receiver : k.desk).address;
  const m = encodeMemoPayment({ to, valueWei: t.valueWei, memoId: t.memoId, memoText: t.memoText });
  const review = reviewMemoCall({ to: MEMO_CONTRACT, value: 0n, data: m.calldata }, [to]);
  if (!review.ok) throw new Error(`Signer refused: ${review.detail}`);
  const raw = await account.signTransaction({
    type: "eip1559",
    chainId: ARC_TESTNET_CHAIN_ID,
    to: MEMO_CONTRACT,
    value: 0n,
    data: m.calldata,
    gas: t.gas,
    nonce: t.nonce,
    maxFeePerGas: t.maxFeePerGas,
    maxPriorityFeePerGas: 0n,
  });
  return { raw, hash: keccak256(raw), to, calldata: m.calldata, inner: m.inner };
}
