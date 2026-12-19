/** Wires the merchant API to the live database, the per-merchant books and the payment engine. */
import { sharedDb } from "../db/db.server.ts";
import { v1Engine } from "./api.server.ts";
import { merchantBooks } from "./store.server.ts";
import { handleV1 } from "./v1.server.ts";

export async function handleV1Live(request: Request): Promise<Response> {
  const dbp = sharedDb();
  return handleV1(request, { db: dbp ? await dbp : null, books: merchantBooks, engine: v1Engine, engineMerchant: "default" });
}
