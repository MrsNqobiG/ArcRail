/**
 * The same-origin gate for POSTs. Pure: reads only the request headers.
 * Fetch metadata first (a browser always sends it); then the Origin header; a request with neither is a local tool.
 */
export function sameOrigin(request: Request): boolean {
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return false;
  const origin = request.headers.get("origin");
  if (!origin) return true;
  try {
    const url = new URL(request.url);
    if (origin === url.origin) return true;
    // Behind a proxy that terminated https (a private tunnel), the server sees http on the same host.
    const proto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
    return proto === "https" && url.protocol === "http:" && origin === `https://${url.host}`;
  } catch {
    return false;
  }
}
