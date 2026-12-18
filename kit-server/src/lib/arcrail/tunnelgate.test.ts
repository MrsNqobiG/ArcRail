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

test("publicPath: a customer's pay page and the reads it makes are open; nothing that spends or lists is", async () => {
  const { publicPath } = await import("./tunnelgate.ts");
  // Open: the customer pages and their read-only data, plus the page's own files.
  for (const [m, p] of [["GET", "/pay/pi_00153"], ["GET", "/pay/tpgq095skd"], ["GET", "/i/Zk3_x9QmA7bTq2LwVn8RpA"], ["GET", "/api/poc/intent/pi_00153?s=k3j9x0a7q2mzk3j9x0a7q2mz"], ["GET", "/api/poc/public-invoice/Zk3_x9QmA7bTq2LwVn8RpA"], ["POST", "/api/requestView"], ["GET", "/assets/index-abc.js"], ["GET", "/favicon.svg"]] as const) {
    assert.equal(publicPath(m, p), true, `${m} ${p} should be open`);
  }
  // Closed: the merchant app, every action that moves money, and anything sneaky.
  for (const [m, p] of [["GET", "/app"], ["GET", "/"], ["GET", "/api/status?fresh=1"], ["GET", "/api/poc/public-invoice/short"], ["POST", "/api/poc/action"], ["POST", "/api/poc"], ["POST", "/api/send"], ["GET", "/api/poc/books"],
    ["POST", "/api/payOut"], ["GET", "/pay/../app"], ["GET", "/pay/a/b"], ["POST", "/pay/x"], ["GET", "/api/poc/intent/../books"], ["GET", "/i/"], ["POST", "/api/requestView/x"], ["GET", "/.env"], ["GET", "/assets/../.env"]] as const) {
    assert.equal(publicPath(m, p), false, `${m} ${p} must need the key`);
  }
});

test("publicPath: desk payment data is public only with a link secret", async () => {
  const { publicPath } = await import("./tunnelgate.ts");
  assert.equal(publicPath("GET", "/api/poc/intent/pi_00154?s=k3j9x0a7q2mzk3j9x0a7q2mz"), true);
  assert.equal(publicPath("GET", "/api/poc/intent/pi_00153"), false);
  assert.equal(publicPath("GET", "/api/poc/intent/pi_00153?s=short"), false);
  assert.equal(publicPath("GET", "/api/poc/intent/pi_00153?s=k3j9x0a7q2mzk3j9x0a7q2mz&x=1"), false);
});

test("rate limit: each address gets a fixed number of public requests per minute", async () => {
  const { RateWindow } = await import("./tunnelgate.ts");
  const r = new RateWindow(3, 60_000);
  const t0 = 1_000_000;
  assert.deepEqual([r.allow("1.1.1.1", t0), r.allow("1.1.1.1", t0), r.allow("1.1.1.1", t0), r.allow("1.1.1.1", t0)], [true, true, true, false]);
  assert.equal(r.allow("2.2.2.2", t0), true, "another address has its own allowance");
  assert.equal(r.allow("1.1.1.1", t0 + 60_001), true, "a new minute resets it");
});

test("rate limit: a full table never resets live counters, and newcomers share an overflow allowance instead of being locked out", async () => {
  const { RateWindow } = await import("./tunnelgate.ts");
  const r = new RateWindow(1, 60_000, 2, 3);
  const t0 = 5_000_000;
  assert.equal(r.allow("a", t0), true);
  assert.equal(r.allow("b", t0), true);
  assert.equal(r.allow("a", t0), false, "a's counter survived");
  assert.deepEqual([r.allow("c", t0), r.allow("d", t0), r.allow("e", t0), r.allow("f", t0)], [true, true, true, false], "table full: newcomers share 3");
  assert.equal(r.allow("g", t0 + 60_001), true, "expired entries are swept, then g gets its own place");
});

test("clientAddress: the proxy's own entry (right-most) is used; a client cannot pick its own address", async () => {
  const { clientAddress } = await import("./tunnelgate.ts");
  assert.equal(clientAddress("6.6.6.6, 203.0.113.9", "10.0.0.5"), "203.0.113.9", "a forged first entry is ignored");
  assert.equal(clientAddress("203.0.113.9", "10.0.0.5"), "203.0.113.9");
  assert.equal(clientAddress(undefined, "10.0.0.5"), "10.0.0.5");
  assert.equal(clientAddress("2001:db8:aa:bb:1:2:3:4", "x"), "2001:db8:aa:bb::/64", "IPv6 grouped by /64");
});

test("secureHeaders: every gate response carries the browser protections", async () => {
  const { secureHeaders } = await import("./tunnelgate.ts");
  const h = secureHeaders({ "content-type": "text/html" }, { path: "/app", status: 200 });
  assert.equal(h["content-type"], "text/html", "the response's own headers are kept");
  assert.equal(h["strict-transport-security"], "max-age=63072000; includeSubDomains");
  assert.equal(h["x-content-type-options"], "nosniff");
  assert.equal(h["referrer-policy"], "no-referrer");
  assert.equal(h["x-frame-options"], "DENY");
  assert.equal(h["cross-origin-opener-policy"], "same-origin");
  assert.equal(h["permissions-policy"], "camera=(), microphone=(), geolocation=(), payment=(), usb=()");
  const csp = String(h["content-security-policy"]);
  for (const d of ["default-src 'self'", "object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'", "img-src 'self' data:", "connect-src 'self'"]) {
    assert.ok(csp.split("; ").includes(d), `CSP has ${d}: ${csp}`);
  }
  // TanStack Start streams the router's state as inline <script> tags on every page, so hydration needs inline scripts.
  assert.ok(csp.includes("script-src 'self' 'unsafe-inline'"));
  assert.ok(!csp.includes("unsafe-eval"));
  // Both apps load their typefaces from Google Fonts.
  assert.ok(csp.includes("style-src 'self' 'unsafe-inline' https://fonts.googleapis.com"));
  assert.ok(csp.includes("font-src 'self' https://fonts.gstatic.com"));
});

test("secureHeaders: the gate's policy replaces one the app sent, whatever its case", async () => {
  const { secureHeaders } = await import("./tunnelgate.ts");
  const h = secureHeaders({ "Content-Security-Policy": "default-src *", "x-frame-options": "ALLOWALL", "X-Powered-By": "x" }, { path: "/app", status: 200 });
  assert.equal(Object.keys(h).filter((k) => k.toLowerCase() === "content-security-policy").length, 1);
  assert.ok(String(h["content-security-policy"]).startsWith("default-src 'self'"));
  assert.equal(h["x-frame-options"], "DENY");
  assert.equal(Object.keys(h).filter((k) => k.toLowerCase() === "x-frame-options").length, 1);
});

test("secureHeaders: no-store on 401, 302, 429 and every /api/ response; pages and assets keep their own caching", async () => {
  const { secureHeaders } = await import("./tunnelgate.ts");
  for (const [path, status] of [["/app", 401], ["/app", 302], ["/pay/x", 429], ["/api/poc/books", 200], ["/api/status?fresh=1", 200]] as const) {
    assert.equal(secureHeaders({ "cache-control": "public, max-age=600" }, { path, status })["cache-control"], "no-store", `${status} ${path}`);
  }
  assert.equal(secureHeaders({ "Cache-Control": "public, max-age=31536000, immutable" }, { path: "/assets/a.js", status: 200 })["Cache-Control"], "public, max-age=31536000, immutable");
  assert.equal(secureHeaders({}, { path: "/app", status: 200 })["cache-control"], undefined);
  const api = secureHeaders({ "Cache-Control": "max-age=60" }, { path: "/api/x", status: 200 });
  assert.equal(Object.keys(api).filter((k) => k.toLowerCase() === "cache-control").length, 1);
});

test("cspPolicy: extra sources from the environment are merged per directive", async () => {
  const { cspPolicy } = await import("./tunnelgate.ts");
  const p = cspPolicy("frame-src https://onramp-sandbox.arc.io; connect-src https://rpc.testnet.arc.network wss://rpc.testnet.arc.network ;img-src https://*.circle.com");
  const d = Object.fromEntries(p.split("; ").map((x) => [x.split(" ")[0], x]));
  assert.equal(d["frame-src"], "frame-src 'self' https://onramp-sandbox.arc.io", "a new directive keeps 'self', as default-src gave it");
  assert.equal(d["connect-src"], "connect-src 'self' https://rpc.testnet.arc.network wss://rpc.testnet.arc.network");
  assert.equal(d["img-src"], "img-src 'self' data: https://*.circle.com");
  assert.equal(cspPolicy(""), cspPolicy(undefined));
  assert.equal(cspPolicy("connect-src https://a.example https://a.example"), cspPolicy("connect-src https://a.example"), "no duplicates");
});

test("cspPolicy: the environment cannot loosen the policy's locks or smuggle in keywords", async () => {
  const { cspPolicy } = await import("./tunnelgate.ts");
  for (const bad of ["frame-ancestors https://evil.example", "object-src https://x.example", "base-uri https://x.example", "form-action https://x.example", "script-src 'unsafe-eval'", "script-src *", "connect-src https:", "connect-src http://x.example", "connect-src https://x.example,y", "Connect-Src https://x.example", "connect-src", "sandbox allow-scripts"]) {
    assert.throws(() => cspPolicy(bad), Error, bad);
  }
});

test("permissionsPolicy: one feature can be opened for named origins from the environment; the rest stay denied", async () => {
  const { permissionsPolicy } = await import("./tunnelgate.ts");
  assert.equal(permissionsPolicy(undefined), "camera=(), microphone=(), geolocation=(), payment=(), usb=()");
  assert.equal(permissionsPolicy('payment=(self "https://onramp-sandbox.arc.io")'), 'camera=(), microphone=(), geolocation=(), payment=(self "https://onramp-sandbox.arc.io"), usb=()');
  for (const bad of ["payment=*", "payment=(*)", "fullscreen=(self)", 'payment=("http://x.example")', "payment=(self) usb=(self)"]) {
    assert.throws(() => permissionsPolicy(bad), Error, bad);
  }
});
