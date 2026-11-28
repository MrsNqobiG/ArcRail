import assert from "node:assert/strict";
import { test } from "node:test";
import { pocGate } from "./guard.ts";

test("reads always pass, view-only or not", () => {
  for (const viewOnly of [true, false]) {
    for (const method of ["GET", "HEAD"]) assert.equal(pocGate({ method, viewOnly }), null);
  }
});

test("a full desk lets POSTs through to the actions", () => {
  assert.equal(pocGate({ method: "POST", type: "pay.simulate", viewOnly: false }), null);
  assert.equal(pocGate({ method: "POST", type: "reset", viewOnly: false }), null);
});

test("a view-only copy refuses every POST, signing or not, before any action runs", () => {
  const types = [
    "pay.simulate",
    "purchase.pay",
    "sync",
    "sales.create",
    "risk.update",
    "journal.create",
    "close.run",
    "reset",
    "anything-new",
    undefined,
  ];
  for (const type of types) {
    const r = pocGate({ method: "POST", type, viewOnly: true });
    assert.ok(r, String(type));
    assert.equal(r.status, 403);
    assert.equal(r.body.refused?.code, "VIEW_ONLY");
    assert.equal(r.body.refused?.stage, "notice");
    assert.match(r.body.error, /view-only/i);
  }
});

test("other methods are refused everywhere", () => {
  for (const viewOnly of [true, false]) {
    for (const method of ["PUT", "DELETE", "PATCH"]) {
      assert.equal(pocGate({ method, viewOnly })?.status, 405);
    }
  }
});
