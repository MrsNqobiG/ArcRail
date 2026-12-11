/**
 * Create a merchant (if new) and an API key for it. The key is printed once and cannot be shown again.
 *   npm run api:key -- default "my first key"
 *   npm run api:key -- acme "Acme Cafe key" --name "Acme Cafe"     (creates merchant "acme")
 */
import "../src/lib/arcrail/keystore.server.ts"; // loads .env
import { createApiKey } from "../src/lib/db/apikeys.server.ts";
import { migrate, pgDb } from "../src/lib/db/db.server.ts";
import { createMerchant } from "../src/lib/db/merchants.server.ts";

const [merchant, label = ""] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const nameAt = process.argv.indexOf("--name");
const url = process.env.DATABASE_URL;
if (!url || !merchant) { console.error('Usage: npm run api:key -- <merchant-id> ["label"] [--name "Merchant name"]  (needs DATABASE_URL)'); process.exit(2); }
const db = pgDb(url);
try {
  await migrate(db);
  if (!(await db.query("SELECT 1 FROM merchants WHERE id = $1", [merchant])).rowCount) {
    await createMerchant(db, merchant, nameAt > 0 ? process.argv[nameAt + 1]! : merchant);
    console.log(`merchant created: ${merchant}`);
  }
  const k = await createApiKey(db, merchant, label);
  console.log(`API key for ${merchant} (${k.id}). Copy it now; it is not stored and cannot be shown again:\n\n${k.key}\n`);
} finally { await db.close(); }
