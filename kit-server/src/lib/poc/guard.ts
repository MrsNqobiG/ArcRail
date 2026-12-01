/**
 * The merchant app's door rule, decided before any action runs. Pure: no store, no key.
 *
 * On a view-only copy (a hosted demo with no keys) reads work and every POST is refused,
 * whatever its type, so a new action can never slip through by not being on a list.
 */

export interface GateRefusal {
  status: 403 | 405;
  body: {
    error: string;
    /** Same shape the pay page already reads from a refused transfer. */
    refused?: { code: "VIEW_ONLY"; stage: "notice"; detail: string };
  };
}

const DETAIL =
  "This is a view-only copy. Signing and changes are off: it holds no keys and saves nothing.";

/** null means the request may go on to the handler. */
export function pocGate(r: {
  method: string;
  type?: unknown;
  viewOnly: boolean;
}): GateRefusal | null {
  const method = r.method.toUpperCase();
  if (method === "GET" || method === "HEAD") return null;
  if (method !== "POST") return { status: 405, body: { error: "Method not allowed" } };
  if (!r.viewOnly) return null;
  return {
    status: 403,
    body: { error: DETAIL, refused: { code: "VIEW_ONLY", stage: "notice", detail: DETAIL } },
  };
}
