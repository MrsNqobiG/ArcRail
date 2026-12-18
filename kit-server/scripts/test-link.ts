/**
 * A private test link to the production server on this PC. Run `npm run build`, start the server
 * (HOST=127.0.0.1 PORT=3000 npm start), then: node scripts/test-link.ts, and point a tunnel at 127.0.0.1:8090.
 * Every request needs the link's secret key (first visit) or the cookie it sets; everything else gets 401.
 * The key is new each run, so stopping this script and starting it again retires every old link.
 */
import { randomBytes } from "node:crypto";
import { createServer, request } from "node:http";
import { clientAddress, cspPolicy, gate, type HeaderBag, permissionsPolicy, publicPath, RateWindow, secureHeaders } from "../src/lib/arcrail/tunnelgate.ts";

/** Public paths only: 120 requests a minute per address (an open pay page polls about 15). */
const publicRate = new RateWindow(120, 60_000);

// On a host, set ARC_LINK_KEY as a secret so a restart keeps the same link. Unset = a new key each run.
const KEY = process.env.ARC_LINK_KEY || randomBytes(24).toString("base64url");
// Loopback by default (a tunnel in front). ARC_LINK_HOST=0.0.0.0 only inside a container whose one public port is this gate.
const HOST = process.env.ARC_LINK_HOST || "127.0.0.1";
const TARGET = { host: "127.0.0.1", port: Number(process.env.ARC_APP_PORT || 3000) };
const PORT = Number(process.env.ARC_LINK_PORT || process.env.PORT || 8090);
// Browser protections on every response (tunnelgate.ts secureHeaders). Extra CSP sources per directive, e.g. kit-app's
// card widget: ARC_CSP_EXTRA="frame-src https://onramp-sandbox.arc.io". Both settings are checked here, at start-up.
const CSP = cspPolicy(process.env.ARC_CSP_EXTRA);
const PERMISSIONS = permissionsPolicy(process.env.ARC_PERMISSIONS_EXTRA);
const secure = (url: string | undefined, status: number, headers: HeaderBag) => secureHeaders(headers, { path: url || "/", status, csp: CSP, permissions: PERMISSIONS });

createServer((req, res) => {
  // The host's health check is answered here, first, by the gate itself: it never reaches the app or the rate limit.
  if (req.url === "/healthz") { res.writeHead(200, secure(req.url, 200, { "content-type": "text/plain", "cache-control": "no-store" })).end("ok"); return; }
  // A customer's pay page and its read-only data need no key (tunnelgate.ts publicPath); everything else does.
  const isPublic = publicPath(req.method || "GET", req.url || "/");
  if (isPublic) {
    const fwd = req.headers["x-forwarded-for"];
    const who = clientAddress(Array.isArray(fwd) ? fwd.join(",") : fwd, req.socket.remoteAddress);
    if (!publicRate.allow(who)) { res.writeHead(429, secure(req.url, 429, { "content-type": "text/plain", "retry-after": "60" })).end("Too many requests. Try again in a minute."); return; }
  }
  const g = isPublic ? ({ kind: "pass" } as const) : gate(KEY, req.url || "/", req.headers.cookie);
  if (g.kind === "deny") { res.writeHead(401, secure(req.url, 401, { "content-type": "text/plain; charset=utf-8" })).end("Not authorised. Open the full test link you were given."); return; }
  if (g.kind === "redirect") { res.writeHead(302, secure(req.url, 302, { location: g.location, "set-cookie": g.cookie })).end(); return; }
  const up = request({ ...TARGET, path: req.url, method: req.method, headers: req.headers }, (r) => { res.writeHead(r.statusCode || 502, secure(req.url, r.statusCode || 502, r.headers)); r.pipe(res); });
  up.on("error", () => { if (!res.headersSent) res.writeHead(502, secure(req.url, 502, { "content-type": "text/plain" })); res.end("The app is not running on this PC."); });
  req.pipe(up);
}).listen(PORT, HOST, () => console.log(`gate on ${HOST}:${PORT} -> ${TARGET.host}:${TARGET.port}` + (process.env.ARC_LINK_KEY ? "" : ` key=${KEY}`)));
