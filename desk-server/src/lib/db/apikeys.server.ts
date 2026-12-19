/** Per-merchant API keys. The key is shown once, at creation; only its SHA-256 hash is stored (the key is 192 random bits). */
import { createHash, randomBytes } from "node:crypto";
import type { Db } from "./db.server.ts";
import { assertMerchantId } from "./merchants.server.ts";

const hash = (key: string) => createHash("sha256").update(key).digest("hex");

export interface ApiKeyInfo { id: string; merchant_id: string; label: string; prefix: string; created_at: string; last_used_at: string | null; revoked_at: string | null }

/** Returns the secret key once. It cannot be read back. */
export async function createApiKey(db: Db, merchantId: string, label = ""): Promise<{ id: string; key: string; prefix: string }> {
  assertMerchantId(merchantId);
  const key = `arc_test_${randomBytes(24).toString("base64url")}`;
  const id = `key_${randomBytes(6).toString("hex")}`;
  const prefix = key.slice(0, 13);
  await db.query("INSERT INTO api_keys (id, merchant_id, label, prefix, key_hash) VALUES ($1, $2, $3, $4, $5)", [id, merchantId, label.slice(0, 80), prefix, hash(key)]);
  return { id, key, prefix };
}

/** The merchant a bearer key belongs to, or null (unknown, malformed or revoked). */
export async function authenticate(db: Db, authorization: string | null): Promise<{ merchantId: string; keyId: string } | null> {
  const m = /^Bearer (arc_test_[A-Za-z0-9_-]{20,80})$/.exec(authorization ?? "");
  if (!m) return null;
  const r = await db.query<{ id: string; merchant_id: string }>("SELECT id, merchant_id FROM api_keys WHERE key_hash = $1 AND revoked_at IS NULL", [hash(m[1]!)]);
  const row = r.rows[0];
  if (!row) return null;
  await db.query("UPDATE api_keys SET last_used_at = now() WHERE id = $1 AND merchant_id = $2", [row.id, row.merchant_id]).catch(() => undefined);
  return { merchantId: row.merchant_id, keyId: row.id };
}

export async function revokeApiKey(db: Db, merchantId: string, id: string): Promise<boolean> {
  return (await db.query("UPDATE api_keys SET revoked_at = now() WHERE id = $1 AND merchant_id = $2 AND revoked_at IS NULL", [id, merchantId])).rowCount === 1;
}

export async function listApiKeys(db: Db, merchantId: string): Promise<ApiKeyInfo[]> {
  return (await db.query<ApiKeyInfo>("SELECT id, merchant_id, label, prefix, created_at, last_used_at, revoked_at FROM api_keys WHERE merchant_id = $1 ORDER BY created_at, id", [merchantId])).rows;
}
