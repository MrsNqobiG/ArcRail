/**
 * Idempotency keys, stored in the database. The key is claimed (a row inserted and committed) BEFORE the work runs:
 * the same key again returns the first response and never acts twice; the same key with a different request is refused;
 * the same key while the first is still running is refused with a "try again" (409). Keys are scoped per merchant
 * and kept 24 hours. Every outcome, including a failure, is stored, so a retry never repeats a half-done action.
 */
import { createHash } from "node:crypto";
import type { Db } from "./db.server.ts";

export const requestHash = (method: string, target: string, body: string) =>
  createHash("sha256").update(`${method} ${target}\n${body}`).digest("hex");

export type Begin =
  | { kind: "new" }
  | { kind: "replay"; status: number; body: unknown }
  | { kind: "mismatch" }
  | { kind: "in_progress" };

export async function beginIdempotent(db: Db, merchantId: string, key: string, hash: string): Promise<Begin> {
  return db.tx(async (q) => {
    await q.query("DELETE FROM idempotency_keys WHERE merchant_id = $1 AND key = $2 AND created_at < now() - interval '24 hours'", [merchantId, key]);
    const ins = await q.query("INSERT INTO idempotency_keys (merchant_id, key, request_hash, status) VALUES ($1, $2, $3, 'in_progress') ON CONFLICT DO NOTHING", [merchantId, key, hash]);
    if (ins.rowCount === 1) return { kind: "new" } as const;
    const row = (await q.query<{ request_hash: string; status: string; response_status: number | null; response_body: unknown }>(
      "SELECT request_hash, status, response_status, response_body FROM idempotency_keys WHERE merchant_id = $1 AND key = $2 FOR UPDATE", [merchantId, key])).rows[0]!;
    if (row.request_hash !== hash) return { kind: "mismatch" } as const;
    if (row.status !== "done") return { kind: "in_progress" } as const;
    return { kind: "replay", status: row.response_status!, body: row.response_body } as const;
  });
}

export async function finishIdempotent(db: Db, merchantId: string, key: string, status: number, body: unknown): Promise<void> {
  await db.query("UPDATE idempotency_keys SET status = 'done', response_status = $3, response_body = $4::jsonb WHERE merchant_id = $1 AND key = $2",
    [merchantId, key, status, JSON.stringify(body, (_k, v) => (typeof v === "bigint" ? v.toString() : v))]);
}
