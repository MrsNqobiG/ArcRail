import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CIRCLE_ENV,
  CircleRequestError,
  autoResumable,
  checkWallets,
  ARC_TESTNET_NATIVE_USDC,
  circleErrorText,
  circleLowFee,
  readCircleLowFee,
  driveCircleTransfer,
  idempotencyKeyFor,
  memoRequest,
  readCircleConfig,
  transferRequest,
  type CircleApi,
  type CircleConfig,
  type CircleTransferRequest,
  type CircleTx,
} from "./circle.ts";

const DESK = "0x" + "1".repeat(40);
const RECEIVER = "0x" + "2".repeat(40);
const DESK_ID = "11111111-1111-4111-8111-111111111111";
const RECEIVER_ID = "22222222-2222-4222-8222-222222222222";
const FULL = {
  [CIRCLE_ENV.apiKey]: "TEST_API_KEY:abc:def",
  [CIRCLE_ENV.entitySecret]: "ab".repeat(32),
  [CIRCLE_ENV.deskWalletId]: DESK_ID,
  [CIRCLE_ENV.deskAddress]: DESK,
  [CIRCLE_ENV.receiverWalletId]: RECEIVER_ID,
  [CIRCLE_ENV.receiverAddress]: RECEIVER,
};
const config = (): CircleConfig => {
  const c = readCircleConfig(FULL);
  assert.equal(c.mode, "on");
  return (c as { config: CircleConfig }).config;
};

/* ── configuration ────────────────────────────────────────────── */

test("no Circle settings means local keys", () => {
  assert.deepEqual(readCircleConfig({}), { mode: "off" });
  assert.deepEqual(readCircleConfig({ [CIRCLE_ENV.apiKey]: "" }), { mode: "off" });
});

test("all six settings turn Circle on", () => {
  const c = config();
  assert.deepEqual(c.wallets.desk, { id: DESK_ID, address: DESK });
  assert.deepEqual(c.wallets.receiver, { id: RECEIVER_ID, address: RECEIVER });
});

test("partial settings refuse instead of falling back to local keys, naming what is missing", () => {
  const { [CIRCLE_ENV.receiverWalletId]: _gone, ...partial } = FULL;
  const c = readCircleConfig(partial);
  assert.equal(c.mode, "broken");
  assert.ok(
    (c as { problems: string[] }).problems.some((p) => p.includes(CIRCLE_ENV.receiverWalletId)),
  );
});

test("malformed settings are refused, and the message never repeats a secret", () => {
  const c = readCircleConfig({
    ...FULL,
    [CIRCLE_ENV.entitySecret]: "not-hex-secret-value",
    [CIRCLE_ENV.deskAddress]: "0x123",
    [CIRCLE_ENV.deskWalletId]: "wallet-1",
  });
  assert.equal(c.mode, "broken");
  const text = (c as { problems: string[] }).problems.join(" ");
  assert.match(text, /CIRCLE_ENTITY_SECRET/);
  assert.match(text, /CIRCLE_DESK_ADDRESS/);
  assert.match(text, /CIRCLE_DESK_WALLET_ID/);
  assert.ok(!text.includes("not-hex-secret-value"));
  assert.ok(!text.includes("TEST_API_KEY:abc:def"));
});

test("the two Circle wallets must be different", () => {
  const c = readCircleConfig({ ...FULL, [CIRCLE_ENV.receiverAddress]: DESK });
  assert.equal(c.mode, "broken");
});

/* ── idempotency ──────────────────────────────────────────────── */

test("the idempotency key is a fixed UUID v4 per request id", () => {
  const a = idempotencyKeyFor("send-1");
  assert.equal(a, idempotencyKeyFor("send-1"));
  assert.notEqual(a, idempotencyKeyFor("send-2"));
  assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

/* ── the request ──────────────────────────────────────────────── */

const base = {
  from: "desk" as const,
  valueWei: 10_000_000_000_000_000n, // 0.01 USDC
  gas: 21_000n,
  // Circle's "low" on ARC-TESTNET as read on 28 Nov 2026 (gwei): base 20, priority 11.907795739.
  maxFeePerGas: 51_907_795_739n,
  priorityFeePerGas: 11_907_795_739n,
  requestId: "send-1",
};

test("a native transfer to the desk's other wallet, at the fee it was given (Circle's low)", () => {
  const r = transferRequest(base, config());
  assert.deepEqual(r, {
    walletId: DESK_ID,
    tokenId: ARC_TESTNET_NATIVE_USDC,
    amount: ["0.01"],
    destinationAddress: RECEIVER,
    refId: "send-1",
    idempotencyKey: idempotencyKeyFor("send-1"),
    fee: {
      type: "absolute",
      config: { maxFee: "51.907795739", priorityFee: "11.907795739", gasLimit: "21000" },
    },
  } satisfies CircleTransferRequest);
  const back = transferRequest({ ...base, from: "receiver" }, config());
  assert.equal(back.walletId, RECEIVER_ID);
  assert.equal(back.destinationAddress, DESK);
});

test("the request is refused outside the caps the local signer also enforces", () => {
  const c = config();
  assert.throws(() => transferRequest({ ...base, valueWei: 0n }, c), /cap/);
  assert.throws(() => transferRequest({ ...base, valueWei: 1_000_000_000_000_000_001n }, c), /cap/);
  assert.throws(() => transferRequest({ ...base, valueWei: 1n }, c), /6 decimal/);
  assert.throws(() => transferRequest({ ...base, gas: 20_000n }, c), /gas/);
  assert.throws(() => transferRequest({ ...base, gas: 200_000n }, c), /gas/);
  assert.throws(
    () => transferRequest({ ...base, priorityFeePerGas: base.maxFeePerGas + 1n }, c),
    /priority fee/,
  );
  assert.throws(() => transferRequest({ ...base, priorityFeePerGas: -1n }, c), /priority fee/);
});

/* ── wallets ──────────────────────────────────────────────────── */

function fakeApi(over: Partial<CircleApi> = {}, log: string[] = []): CircleApi {
  return {
    async getWallet(id) {
      log.push(`wallet:${id}`);
      return id === DESK_ID
        ? { address: DESK.toUpperCase().replace("0X", "0x"), blockchain: "ARC-TESTNET" }
        : { address: RECEIVER, blockchain: "ARC-TESTNET" };
    },
    async getToken(id) {
      log.push(`token:${id}`);
      return { symbol: "USDC", blockchain: "ARC-TESTNET", isNative: true };
    },
    async createTransfer() {
      log.push("create");
      return { id: "tx-1", state: "INITIATED" };
    },
    async createContractExecution() {
      log.push("create-memo");
      return { id: "tx-1", state: "INITIATED" };
    },
    async findByRefId(walletId, refId) {
      log.push(`find:${refId}`);
      return null;
    },
    async lowFee() {
      log.push("fee:low");
      return { baseFee: "20", priorityFee: "11.907795739", maxFee: "51.907795739" };
    },
    async getTransaction(id) {
      log.push(`get:${id}`);
      return { id, state: "SENT", txHash: ("0x" + "a".repeat(64)) as `0x${string}` };
    },
    ...over,
  };
}

test("wallets must exist at Circle on ARC-TESTNET with the configured addresses", async () => {
  assert.equal(await checkWallets(config(), fakeApi()), null);
  const wrongChain = fakeApi({
    async getWallet() {
      return { address: DESK, blockchain: "ARC" };
    },
  });
  assert.match(String(await checkWallets(config(), wrongChain)), /ARC-TESTNET/);
  const wrongAddress = fakeApi({
    async getWallet() {
      return { address: "0x" + "9".repeat(40), blockchain: "ARC-TESTNET" };
    },
  });
  assert.match(String(await checkWallets(config(), wrongAddress)), /address/);
  const wrongToken = fakeApi({ async getToken() { return { symbol: "USDC", blockchain: "ARC-TESTNET", isNative: false }; } });
  assert.match(String(await checkWallets(config(), wrongToken)), /native USDC/);
});

/* ── the ordering ─────────────────────────────────────────────── */

function deps(api: CircleApi, log: string[], timeoutMs = 5_000) {
  let clock = 0;
  return {
    api,
    seal: (what: string) => void log.push(`seal:${what}`),
    now: () => clock,
    sleep: async (ms: number) => void (clock += ms),
    timeoutMs,
  };
}

test("the request is sealed before Circle is called, and the id is sealed after", async () => {
  const log: string[] = [];
  const out = await driveCircleTransfer(deps(fakeApi({}, log), log), {
    request: transferRequest(base, config()),
    circleId: null,
  });
  assert.equal(out.kind, "hash");
  assert.deepEqual(log.slice(0, 5), [
    "seal:request",
    "find:send-1",
    "create",
    "seal:id",
    "get:tx-1",
  ]);
});

test("a resumed transfer with a known Circle id never creates again", async () => {
  const log: string[] = [];
  const out = await driveCircleTransfer(deps(fakeApi({}, log), log), {
    request: transferRequest(base, config()),
    circleId: "tx-1",
  });
  assert.equal(out.kind, "hash");
  assert.ok(!log.includes("create"));
});

test("a crash before the id was sealed re-sends the identical request", async () => {
  const sent: CircleTransferRequest[] = [];
  const api = fakeApi({
    async createTransfer(req) {
      sent.push(structuredClone(req));
      return { id: "tx-1", state: "INITIATED" };
    },
  });
  const request = transferRequest(base, config());
  await driveCircleTransfer(deps(api, []), { request, circleId: null });
  await driveCircleTransfer(deps(api, []), { request: structuredClone(request), circleId: null });
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[0], sent[1]);
});

test("Circle's terminal failure is final and is never retried", async () => {
  let gets = 0;
  const api = fakeApi({
    async getTransaction(id): Promise<CircleTx> {
      gets++;
      return { id, state: "FAILED", errorReason: "INSUFFICIENT_NATIVE_TOKEN" };
    },
  });
  const out = await driveCircleTransfer(deps(api, []), {
    request: transferRequest(base, config()),
    circleId: "tx-1",
  });
  assert.deepEqual(out, { kind: "failed", state: "FAILED", reason: "INSUFFICIENT_NATIVE_TOKEN" });
  assert.equal(gets, 1);
});

test("no hash within the time limit is pending, not failed", async () => {
  const api = fakeApi({
    async getTransaction(id) {
      return { id, state: "QUEUED" };
    },
  });
  const out = await driveCircleTransfer(deps(api, [], 3_000), {
    request: transferRequest(base, config()),
    circleId: "tx-1",
  });
  assert.deepEqual(out, { kind: "pending", circleId: "tx-1", state: "QUEUED" });
});

/* ── errors ───────────────────────────────────────────────────── */

test("Circle errors become a fixed message with only status and code", () => {
  const e = Object.assign(new Error("Request failed: Authorization Bearer TEST_API_KEY:abc:def"), {
    response: {
      status: 401,
      data: { code: 401, message: "Bearer TEST_API_KEY:abc:def is invalid" },
    },
    config: { headers: { Authorization: "Bearer TEST_API_KEY:abc:def" } },
  });
  const text = circleErrorText(e);
  assert.equal(text, "Circle refused the request (HTTP 401, code 401).");
  // Circle's field list is passed on by field name only, never the value it rejected.
  const invalid = Object.assign(new Error("API parameter invalid TEST_API_KEY:x"), {
    status: 400,
    code: 2,
    response: {
      status: 400,
      data: {
        code: 2,
        errors: [
          { error: "invalid_value", location: "feeConfig.priorityFee", invalidValue: "SECRET-0" },
          { location: "bad field <script>", invalidValue: "x" },
        ],
      },
    },
  });
  const said = circleErrorText(invalid);
  assert.equal(said, "Circle refused the request (HTTP 400, code 2). Field: feeConfig.priorityFee.");
  assert.ok(!said.includes("SECRET") && !said.includes("TEST_API_KEY"));
  assert.equal(
    circleErrorText(new Error("socket hang up TEST_API_KEY:x")),
    "Circle could not be reached.",
  );
  // The SDK's own validation fails before any request: "API parameter invalid", no response. Not "unreachable".
  assert.equal(circleErrorText(new Error("API parameter invalid")), "Circle refused the request: a parameter was invalid. Nothing was sent.");
  // Circle's SDK puts the HTTP status and Circle code on the error itself, not under response.
  const sdkErr = Object.assign(new Error("API parameter invalid"), { status: 400, code: 2, url: "/v1/w3s/developer/transactions/transfer", method: "POST" });
  assert.equal(circleErrorText(sdkErr), "Circle refused the request (HTTP 400, code 2).");
  assert.equal(CircleRequestError.from(sdkErr).status, 400, "a 4xx from the SDK is a refusal, not an outage");
});

test("a Circle failure that still reached the chain goes to the proof, which reads the chain", async () => {
  const hash = ("0x" + "b".repeat(64)) as `0x${string}`;
  const api = fakeApi({
    async getTransaction(id): Promise<CircleTx> {
      return { id, state: "FAILED", txHash: hash, errorReason: "REVERTED" };
    },
  });
  const out = await driveCircleTransfer(deps(api, []), {
    request: transferRequest(base, config()),
    circleId: "tx-1",
  });
  assert.deepEqual(out, { kind: "hash", circleId: "tx-1", txHash: hash, state: "FAILED" });
});

/* ── never paying twice when Circle had no id yet ─────────────── */

test("before creating again, an earlier transfer with the same reference is found and followed", async () => {
  const log: string[] = [];
  const api = fakeApi(
    {
      async findByRefId(_walletId, refId) {
        log.push(`find:${refId}`);
        return "tx-earlier";
      },
    },
    log,
  );
  const out = await driveCircleTransfer(deps(api, log), {
    request: transferRequest(base, config()),
    circleId: null,
  });
  assert.equal(out.kind, "hash");
  assert.ok(!log.includes("create"), "no second create");
  assert.deepEqual(log.slice(0, 4), ["seal:request", "find:send-1", "seal:id", "get:tx-earlier"]);
});

test("a definite refusal from Circle (4xx) ends the transfer and is never retried", async () => {
  let creates = 0;
  const api = fakeApi({
    async createTransfer() {
      creates++;
      throw new CircleRequestError("Circle refused the request (HTTP 400, code 155101).", 400);
    },
  });
  const out = await driveCircleTransfer(deps(api, []), {
    request: transferRequest(base, config()),
    circleId: null,
  });
  assert.deepEqual(out, {
    kind: "failed",
    state: "REFUSED",
    reason: "Circle refused the request (HTTP 400, code 155101).",
  });
  assert.equal(creates, 1);
});

test("a temporary Circle problem (5xx, 429, 409, no answer) is not a refusal", async () => {
  for (const status of [500, 503, 429, 409, null]) {
    const api = fakeApi({
      async createTransfer() {
        throw new CircleRequestError("temporary", status);
      },
    });
    await assert.rejects(
      driveCircleTransfer(deps(api, []), {
        request: transferRequest(base, config()),
        circleId: null,
      }),
      /temporary/,
      String(status),
    );
  }
});

test("a restart only resumes transfers Circle accepted, never a bare request", () => {
  const hash = "0x" + "c".repeat(64);
  assert.equal(autoResumable({ status: "submitted", txHash: null, circle: { id: null } }), false);
  assert.equal(autoResumable({ status: "submitted", txHash: null, circle: { id: "tx-1" } }), true);
  assert.equal(autoResumable({ status: "pending", txHash: hash, circle: { id: "tx-1" } }), true);
  assert.equal(autoResumable({ status: "signed", txHash: hash }), true);
  assert.equal(autoResumable({ status: "dropped", txHash: null, circle: { id: "tx-1" } }), false);
  assert.equal(autoResumable({ status: "success", txHash: hash }), false);
});

test("errors from the SDK keep their HTTP status but not their text", () => {
  const e = Object.assign(new Error("Bearer secret-in-message"), {
    response: { status: 400, data: { code: 155101 } },
  });
  const typed = CircleRequestError.from(e);
  assert.equal(typed.status, 400);
  assert.equal(typed.message, "Circle refused the request (HTTP 400, code 155101).");
  assert.equal(CircleRequestError.from(new Error("socket")).status, null);
});

/* ── memo payments through Circle ─────────────────────────────── */

test("a Circle memo payment is a contract execution on Memo, value 0, with our exact calldata", async () => {
  const { MEMO_CONTRACT, memoIdFrom, reviewMemoCall } = await import("./memo.ts");
  const m = memoRequest(
    { ...base, gas: 90_000n, memoId: memoIdFrom("inv_42"), memoText: "INV-42" },
    config(),
  );
  assert.equal(m.request.walletId, DESK_ID);
  assert.equal(m.request.contractAddress, MEMO_CONTRACT);
  assert.equal("amount" in m.request, false, "no native value");
  assert.equal(m.request.refId, "send-1");
  assert.equal(m.request.idempotencyKey, idempotencyKeyFor("send-1"));
  assert.deepEqual(m.request.fee, {
    type: "absolute",
    config: { maxFee: "51.907795739", priorityFee: "11.907795739", gasLimit: "90000" },
  });
  const r = reviewMemoCall({ to: MEMO_CONTRACT, value: 0n, data: m.request.callData }, [RECEIVER]);
  assert.ok(r.ok);
  assert.equal(r.ok && r.recipient.toLowerCase(), RECEIVER.toLowerCase());
});

test("a Circle memo request is refused outside the caps and gas bounds", async () => {
  const { memoIdFrom } = await import("./memo.ts");
  const id = memoIdFrom("x");
  assert.throws(() => memoRequest({ ...base, valueWei: 0n, memoId: id }, config()), /cap/);
  assert.throws(() => memoRequest({ ...base, gas: 400_000n, memoId: id }, config()), /gas/);
});

test("a memo request is created through contract execution, never as a transfer", async () => {
  const { memoIdFrom } = await import("./memo.ts");
  const log: string[] = [];
  const m = memoRequest({ ...base, gas: 90_000n, memoId: memoIdFrom("x") }, config());
  const out = await driveCircleTransfer(deps(fakeApi({}, log), log), {
    request: m.request,
    circleId: null,
  });
  assert.equal(out.kind, "hash");
  assert.ok(log.includes("create-memo"));
  assert.ok(!log.includes("create"));
});

/* ── fee: Circle's "low", only for testnet USDC on ARC-TESTNET ── */
// GUARD for the 28 Nov 2026 refusals (HTTP 400, code 2): the Circle path sent priorityFee 0 and
// maxFee 40 gwei, below Circle's own low tier; these tests pin the fee to Circle's low.

const LOW = { baseFee: "20", priorityFee: "11.907795739", maxFee: "51.907795739" };
const HERE = { chainId: 5042002, tokenId: ARC_TESTNET_NATIVE_USDC };

test("Circle's low fee is used exactly as Circle quotes it, in gwei", () => {
  assert.deepEqual(circleLowFee(LOW, HERE), {
    baseFeePerGas: 20_000_000_000n,
    priorityFeePerGas: 11_907_795_739n,
    maxFeePerGas: 51_907_795_739n,
  });
});

test("Circle's low fee is refused anywhere but ARC-TESTNET with testnet native USDC", () => {
  assert.throws(() => circleLowFee(LOW, { ...HERE, chainId: 5042 }), /ARC-TESTNET/);
  assert.throws(() => circleLowFee(LOW, { ...HERE, chainId: 1 }), /ARC-TESTNET/);
  assert.throws(
    () => circleLowFee(LOW, { ...HERE, tokenId: "00000000-0000-4000-8000-000000000000" }),
    /testnet USDC/,
  );
});

test("a malformed, inverted or excessive low fee is refused, never adjusted", () => {
  assert.throws(() => circleLowFee(undefined, HERE), /no low fee/);
  assert.throws(() => circleLowFee({ ...LOW, maxFee: "" }, HERE), /not a fee/);
  assert.throws(() => circleLowFee({ ...LOW, priorityFee: "-1" }, HERE), /not a fee/);
  assert.throws(() => circleLowFee({ ...LOW, maxFee: "1e3" }, HERE), /not a fee/);
  assert.throws(() => circleLowFee({ ...LOW, maxFee: "0" }, HERE), /not a fee|zero/);
  assert.throws(() => circleLowFee({ ...LOW, priorityFee: "60" }, HERE), /priority fee/);
  assert.throws(() => circleLowFee({ ...LOW, baseFee: "45" }, HERE), /below/);
  assert.throws(
    () => circleLowFee({ baseFee: "20", priorityFee: "1", maxFee: "20001" }, HERE),
    /ceiling/,
  );
});

test("the low fee is read from Circle for ARC-TESTNET each time, never cached", async () => {
  const log: string[] = [];
  const api = fakeApi({}, log);
  assert.equal((await readCircleLowFee(api, HERE)).maxFeePerGas, 51_907_795_739n);
  await readCircleLowFee(api, HERE);
  assert.deepEqual(log, ["fee:low", "fee:low"]);
  await assert.rejects(
    readCircleLowFee(fakeApi({ async lowFee() { throw new Error("down"); } }), HERE),
    /down/,
  );
});

test("a Circle sweep holds back gas at Circle's low fee, so its own dry run can pass", async () => {
  const { sweepAmount, parseUsdc, GAS_RESERVE_WEI } = await import("./policy.ts");
  const { circleGasReserve } = await import("./circle.ts");
  const max = 113_049_834_912n; // Circle's low max fee on 28 Nov 2026, in wei per gas
  const reserve = circleGasReserve(max);
  assert.equal(reserve, 21_000n * max);
  assert.equal(circleGasReserve(1_000_000_000n), GAS_RESERVE_WEI, "never below the fixed reserve");
  const balance = parseUsdc("0.0124");
  const plain = sweepAmount(balance, 0n);
  assert.ok(plain.ok && plain.amountWei + 21_000n * max > balance, "the fixed reserve is too small");
  const held = sweepAmount(balance, 0n, reserve);
  assert.ok(held.ok);
  assert.ok(held.ok && held.amountWei + 21_000n * max <= balance, "amount plus fee fits");
  assert.equal(sweepAmount(parseUsdc("0.002"), 0n, reserve).ok, false);
});
