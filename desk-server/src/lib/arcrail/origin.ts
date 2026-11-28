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
    return origin === new URL(request.url).origin;
  } catch {
    return false;
  }
}
