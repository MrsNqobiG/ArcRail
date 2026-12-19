/** Apply pending SQL migrations to DATABASE_URL. The desk also does this itself on start. */
import "../src/lib/arcrail/keystore.server.ts"; // loads .env
import { migrate, pgDb } from "../src/lib/db/db.server.ts";

const url = process.env.DATABASE_URL;
if (!url) { console.error("DATABASE_URL is not set (put it in .env)."); process.exit(2); }
const db = pgDb(url);
try { console.log("applied:", (await migrate(db)).join(", ") || "nothing (up to date)"); } finally { await db.close(); }
