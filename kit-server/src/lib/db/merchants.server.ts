/** The merchant registry. A merchant id is on every record; ids are validated here, once, before any query uses them. */
import type { Db } from "./db.server.ts";

export const MERCHANT_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export interface Merchant { id: string; name: string; created_at: string }

export function assertMerchantId(id: string): string {
  if (!MERCHANT_ID.test(id)) throw new Error("Bad merchant id (lowercase letters, digits, - and _; up to 64).");
  return id;
}

export async function createMerchant(db: Db, id: string, name: string): Promise<Merchant> {
  assertMerchantId(id);
  if (!name.trim()) throw new Error("A merchant needs a name.");
  const r = await db.query<Merchant>("INSERT INTO merchants (id, name) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING id, name, created_at", [id, name.trim()]);
  if (!r.rowCount) throw new Error(`Merchant ${id} already exists.`);
  return r.rows[0]!;
}

export const listMerchants = async (db: Db): Promise<Merchant[]> =>
  (await db.query<Merchant>("SELECT id, name, created_at FROM merchants ORDER BY created_at, id")).rows;
