/** The private test link's gate: only a request carrying the link's secret key (once, then as a cookie) gets through. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { gate } from "./tunnelgate.ts";

const KEY = "k".repeat(32);

test("gate: the key in the link is swapped for an http-only cookie and removed from the address", () => {
  const r = gate(KEY, "/app?key=" + KEY + "&x=1", undefined);
  assert.equal(r.kind, "redirect");
  assert.equal(r.kind === "redirect" && r.location, "/app?x=1");
  assert.match(r.kind === "redirect" ? r.cookie : "", /^arc_link=k{32}; HttpOnly; Secure; SameSite=Lax; Path=\/; Max-Age=\d+$/);
  // Lax, not Strict: a link clicked in email or chat is a cross-site navigation, and a Strict cookie set on the
  // redirect is not sent to the page it redirects to, so the tester saw "Not authorised" with a correct key.
  assert.ok(!(r.kind === "redirect" ? r.cookie : "").includes("Strict"));
  assert.match(r.kind === "redirect" ? r.cookie : "", /Max-Age=604800$/, "a tester coming back within a week stays signed in");
});

test("gate: the cookie lets every later request through; nothing else does", () => {
  assert.equal(gate(KEY, "/api/poc/books", `other=1; arc_link=${KEY}`).kind, "pass");
  assert.equal(gate(KEY, "/api/poc/books", undefined).kind, "deny");
  assert.equal(gate(KEY, "/api/poc/books", "arc_link=wrong").kind, "deny");
  assert.equal(gate(KEY, "/app?key=wrong", undefined).kind, "deny");
  assert.equal(gate(KEY, "/app?key=" + KEY.slice(0, 31), undefined).kind, "deny");
});

test("gate: refuses to run with a short key", () => {
  assert.throws(() => gate("short", "/", undefined));
});
