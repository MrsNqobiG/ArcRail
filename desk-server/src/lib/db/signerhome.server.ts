/**
 * One signer per wallet pair. The send lock and the write-ahead journal are local files, so two copies of the desk
 * (a laptop and a cloud host) on the same wallets could each sign. The database names the one copy that may;
 * every other copy refuses before any key is used. No database or no claim = a lone copy, unrestricted.
 */
import { sharedDb, type Db } from "./db.server.ts";

/** This copy's name: ARC_INSTANCE, or "local". */
export const instanceName = () => process.env.ARC_INSTANCE?.trim() || "local";

export async function signerHome(db: Db): Promise<string | null> {
  const r = await db.query<{ instance: string }>("SELECT instance FROM signer_home");
  return r.rows[0]?.instance ?? null;
}

export async function claimSignerHome(db: Db, instance: string): Promise<void> {
  const name = instance.trim();
  if (!/^[a-z0-9-]{1,40}$/.test(name)) throw new Error("An instance name is 1 to 40 lowercase letters, digits or dashes.");
  await db.query("INSERT INTO signer_home (only_one, instance) VALUES (true, $1) ON CONFLICT (only_one) DO UPDATE SET instance = $1, claimed_at = now()", [name]);
}

export type MaySign = { ok: true } | { ok: false; detail: string };
/** Whether this copy may sign. Fails closed: a database that cannot be read means nothing is signed. */
export async function maySign(dbp: Promise<Db> | null = sharedDb(), me = instanceName()): Promise<MaySign> {
  if (!dbp) return { ok: true };
  let home: string | null;
  try {
    if (process.env.ARC_SIGNER_HOME === "1" && me === instanceName()) await claimSignerHome(await dbp, me); // the configured home claims before it first signs
    home = await signerHome(await dbp);
  } catch {
    return { ok: false, detail: "Could not check which copy of the desk may send (the database did not answer). Nothing was signed." };
  }
  if (home === null || home === me) return { ok: true };
  return { ok: false, detail: `Sending is switched to the "${home}" copy of the desk. This copy ("${me}") can show and edit the books but does not send. Nothing was signed.` };
}

/** At start-up: a copy started with ARC_SIGNER_HOME=1 takes the signer role. */
export async function claimIfConfigured(dbp: Promise<Db> | null = sharedDb()): Promise<void> {
  if (dbp && process.env.ARC_SIGNER_HOME === "1") await claimSignerHome(await dbp, instanceName());
}
