/** A public pay link must not be guessable: a new payment request's id carries 12 random characters after its number. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createIntent, emptyBooks } from "./books.ts";
import { usdc } from "./money.ts";

test("payment request ids: number, then 12 random characters, never repeated", () => {
  const b = emptyBooks("0x" + "2".repeat(40));
  const a = createIntent(b, usdc("1.00"), "A"), c = createIntent(b, usdc("1.00"), "B");
  assert.match(a.id, /^pi_\d{5}-[a-z0-9]{12}$/);
  assert.notEqual(a.id.split("-")[1], c.id.split("-")[1]);
  assert.ok(a.id.length <= 32, "fits a 32-byte memo id");
});
