/** The same-origin gate behind a TLS-terminating tunnel: the page is https, the server sees http. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { sameOrigin } from "./origin.ts";

const req = (url: string, h: Record<string, string>) => new Request(url, { method: "POST", headers: h });

test("sameOrigin: same host behind a proxy that terminated https is accepted only when the proxy says https", () => {
  const o = "https://x.trycloudflare.com";
  assert.equal(sameOrigin(req("http://x.trycloudflare.com/api/poc", { origin: o, "sec-fetch-site": "same-origin", "x-forwarded-proto": "https" })), true);
  assert.equal(sameOrigin(req("http://x.trycloudflare.com/api/poc", { origin: o, "sec-fetch-site": "same-origin" })), false, "no proxy header: scheme must match");
  assert.equal(sameOrigin(req("http://x.trycloudflare.com/api/poc", { origin: "https://evil.example", "x-forwarded-proto": "https" })), false, "another host is still refused");
  assert.equal(sameOrigin(req("http://x.trycloudflare.com/api/poc", { origin: o, "sec-fetch-site": "cross-site", "x-forwarded-proto": "https" })), false);
});

test("sameOrigin: unchanged locally", () => {
  assert.equal(sameOrigin(req("http://127.0.0.1:8080/api/poc", { origin: "http://127.0.0.1:8080" })), true);
  assert.equal(sameOrigin(req("http://127.0.0.1:8080/api/poc", { origin: "http://localhost:3000" })), false);
  assert.equal(sameOrigin(req("http://127.0.0.1:8080/api/poc", {})), true);
});
