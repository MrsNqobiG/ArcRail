/**
 * A public pay link must not be guessable, and its secret must never go on chain: the request id rides as the payment's
 * memo, so the id stays a plain number and the link carries a separate 24-character secret.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createIntent, emptyBooks, intentSecretOk } from "./books.ts";
import { usdc } from "./money.ts";

test("payment requests: plain number as id (it goes on chain), a separate random secret for the public link", () => {
  const b = emptyBooks("0x" + "2".repeat(40));
  const a = createIntent(b, usdc("1.00"), "A"), c = createIntent(b, usdc("1.00"), "B");
  assert.match(a.id, /^pi_\d{5}$/);
  assert.match(a.secret ?? "", /^[a-z0-9]{24}$/);
  assert.notEqual(a.secret, c.secret);
  assert.ok(!a.id.includes(a.secret!), "the secret is not part of what goes on chain");
});

test("intentSecretOk: a public read must carry the exact secret; the keyed merchant (no secret given) may read", () => {
  const b = emptyBooks("0x" + "2".repeat(40));
  const a = createIntent(b, usdc("1.00"), "A");
  assert.equal(intentSecretOk(a, a.secret), true);
  assert.equal(intentSecretOk(a, "x".repeat(24)), false);
  assert.equal(intentSecretOk(a, ""), false);
  assert.equal(intentSecretOk(a, undefined), true, "only reachable through the key gate");
  assert.equal(intentSecretOk({ ...a, secret: undefined }, "anything"), false, "an old request without a secret is never public");
});
