import assert from "node:assert/strict";
import test from "node:test";
import {
  beginPayout,
  emptyState,
  knownPayees,
  finishPayout,
  matchIncoming,
  newRequest,
  requestVisible,
  type Incoming,
} from "./state.ts";

const USDC = 10n ** 18n;
const NOW = 1_800_000_000_000;
const pay = (over: Partial<Incoming>): Incoming => ({
  txHash: "0xaa",
  logIndex: 0,
  from: "0x3333333333333333333333333333333333333333",
  valueWei: (USDC / 2n).toString(),
  memoId: null,
  block: 10,
  ...over,
});

test("a new request gets a reference that fits a memo id, and starts open", () => {
  const s = newRequest(emptyState(), { id: "a1b2c3", amount: "0.5", note: "Invoice 7", now: NOW });
  const r = s.requests[0]!;
  assert.equal(r.ref, "KIT-a1b2c3");
  assert.ok(new TextEncoder().encode(r.ref).length <= 32);
  assert.equal(r.wei, (USDC / 2n).toString());
  assert.equal(r.status, "open");
});

test("requests are limited to the 1 USDC testnet cap and need a real amount", () => {
  assert.throws(() => newRequest(emptyState(), { id: "x", amount: "1.5", note: "", now: NOW }));
  assert.throws(() => newRequest(emptyState(), { id: "x", amount: "0", note: "", now: NOW }));
  assert.throws(() => newRequest(emptyState(), { id: "bad id!", amount: "1", note: "", now: NOW }));
});

test("a payment with the request's reference and exact amount marks it paid", () => {
  let s = newRequest(emptyState(), { id: "a1", amount: "0.5", note: "", now: NOW });
  s = matchIncoming(s, [pay({ memoId: "KIT-a1" })]);
  assert.equal(s.requests[0]!.status, "paid");
  assert.equal(s.requests[0]!.txHash, "0xaa");
  assert.equal(s.received[0]!.requestId, "a1");
});

test("the right reference with the wrong amount is flagged, not paid", () => {
  let s = newRequest(emptyState(), { id: "a1", amount: "0.5", note: "", now: NOW });
  s = matchIncoming(s, [pay({ memoId: "KIT-a1", valueWei: (USDC / 4n).toString() })]);
  assert.equal(s.requests[0]!.status, "wrong-amount");
});

test("a payment with no reference is kept as unmatched money in", () => {
  let s = newRequest(emptyState(), { id: "a1", amount: "0.5", note: "", now: NOW });
  s = matchIncoming(s, [pay({})]);
  assert.equal(s.requests[0]!.status, "open");
  assert.equal(s.received.length, 1);
  assert.equal(s.received[0]!.requestId, null);
});

test("the same transfer seen twice is counted once, and a paid request is not paid again", () => {
  let s = newRequest(emptyState(), { id: "a1", amount: "0.5", note: "", now: NOW });
  s = matchIncoming(s, [pay({ memoId: "KIT-a1" })]);
  s = matchIncoming(s, [pay({ memoId: "KIT-a1" }), pay({ memoId: "KIT-a1", txHash: "0xbb" })]);
  assert.equal(s.received.length, 2);
  assert.equal(s.requests[0]!.txHash, "0xaa");
  assert.equal(s.received[1]!.requestId, null);
});

test("a pay-out id can be begun once only, so a double-click cannot send twice", () => {
  const args = { id: "p1", to: "0x2222222222222222222222222222222222222222", wei: USDC, now: NOW };
  const s = beginPayout(emptyState(), args);
  assert.equal(s.payouts[0]!.status, "sending");
  assert.throws(() => beginPayout(s, args), /already/);
});

test("a pay-out finishes as sent, failed or checking, once", () => {
  const begun = beginPayout(emptyState(), {
    id: "p1",
    to: "0x2222222222222222222222222222222222222222",
    wei: USDC,
    now: NOW,
  });
  const sent = finishPayout(begun, "p1", { status: "sent", txHash: "0xcc", explorerUrl: "https://x/tx/0xcc" });
  assert.equal(sent.payouts[0]!.status, "sent");
  assert.equal(sent.payouts[0]!.txHash, "0xcc");
  const checking = finishPayout(begun, "p1", { status: "checking", reason: "No answer from the network." });
  assert.equal(checking.payouts[0]!.status, "checking");
  assert.throws(() => finishPayout(sent, "p1", { status: "failed", reason: "x" }), /already finished/);
  assert.throws(() => finishPayout(begun, "nope", { status: "failed", reason: "x" }), /No pay-out/);
});

test("a wallet is known only if the app paid it or it settled a payment request; sending money in is not enough", () => {
  let s = newRequest(emptyState(), { id: "k1", amount: "0.5", note: "", now: NOW });
  const customer = "0x1111111111111111111111111111111111111111";
  const stranger = "0x2222222222222222222222222222222222222222";
  const wrong = "0x3333333333333333333333333333333333333333";
  s = newRequest(s, { id: "k2", amount: "0.5", note: "", now: NOW });
  s = matchIncoming(s, [
    pay({ txHash: "0xk1", from: customer, valueWei: (USDC / 2n).toString(), memoId: "KIT-k1" }),
    pay({ txHash: "0xk2", from: stranger, valueWei: "1", memoId: null }),
    pay({ txHash: "0xk3", from: wrong, valueWei: "1", memoId: "KIT-k2" }),
  ]);
  s = { ...s, payouts: [{ id: "p1", to: "0x4444444444444444444444444444444444444444", wei: "1", createdAt: NOW, status: "sent" }, { id: "p2", to: "0x5555555555555555555555555555555555555555", wei: "1", createdAt: NOW, status: "failed" }] };
  assert.deepEqual(knownPayees(s), [customer, "0x4444444444444444444444444444444444444444"]);
});

test("a request made with a link secret keeps it, and only that exact secret opens it publicly", () => {
  const secret = "s3cr3tS3cr3tS3cr3tS3cr3t";
  const s = newRequest(emptyState(), { id: "p1", amount: "0.5", note: "", now: NOW, secret });
  const r = s.requests[0]!;
  assert.equal(r.secret, secret);
  assert.equal(requestVisible(r, secret), true);
  assert.equal(requestVisible(r, secret.slice(0, -1) + "X"), false);
  assert.equal(requestVisible(r, ""), false);
  assert.equal(requestVisible(r, undefined), false);
});

test("a request made before link secrets existed is never opened publicly", () => {
  const s = newRequest(emptyState(), { id: "p2", amount: "0.5", note: "", now: NOW });
  assert.equal(s.requests[0]!.secret, undefined);
  assert.equal(requestVisible(s.requests[0]!, ""), false);
  assert.equal(requestVisible(s.requests[0]!, "anything"), false);
});

test("a link secret must be long and plain enough to be unguessable and safe in a link", () => {
  assert.throws(() => newRequest(emptyState(), { id: "p3", amount: "0.5", note: "", now: NOW, secret: "short" }));
  assert.throws(() => newRequest(emptyState(), { id: "p4", amount: "0.5", note: "", now: NOW, secret: "has spaces and /slashes/ in it ok" }));
});
