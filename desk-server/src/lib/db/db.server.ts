/**
 * Postgres access (Neon, or any Postgres). `pg` is pinned: the plain, long-supported driver; it works through
 * Neon's pooled connection string. Tests use the same interface over PGlite (real Postgres in WASM).
 * Without DATABASE_URL nothing here is used and the desk keeps its JSON-file store.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";

export interface Queryable {
  query<R = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: R[]; rowCount: number }>;
}
export interface Db extends Queryable {
  /** BEGIN … COMMIT on one connection; ROLLBACK if fn throws. */
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export function pgDb(url: string): Db {
  const pool = new pg.Pool({ connectionString: url, max: 5, idleTimeoutMillis: 10_000 });
  pool.on("error", () => undefined); // an idle connection dropped by the pooler must not crash the server
  const wrap = (c: pg.Pool | pg.PoolClient): Queryable => ({
    query: async (sql, params) => { const r = await c.query(sql, params as unknown[]); return { rows: r.rows, rowCount: r.rowCount ?? 0 }; },
  });
  return {
    ...wrap(pool),
    async tx(fn) {
      const c = await pool.connect();
      try {
        await c.query("BEGIN");
        const out = await fn(wrap(c));
        await c.query("COMMIT");
        return out;
      } catch (e) {
        await c.query("ROLLBACK").catch(() => undefined);
        throw e;
      } finally { c.release(); }
    },
    close: () => pool.end(),
  };
}

export const migrationsDir = () => process.env.ARC_MIGRATIONS_DIR || join(process.cwd(), "migrations");

/** Applies migrations/NNN_name.sql in order, once each, each in its own transaction. Safe to run on every start. */
export async function migrate(db: Db, dir = migrationsDir()): Promise<string[]> {
  if (!existsSync(dir)) throw new Error(`Migrations folder not found: ${dir}`);
  await db.query("CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
  const applied: string[] = [];
  for (const f of readdirSync(dir).filter((x) => /^\d+_.+\.sql$/.test(x)).sort()) {
    await db.tx(async (q) => {
      await q.query("LOCK TABLE schema_migrations IN EXCLUSIVE MODE"); // two instances starting at once: one waits, then sees it applied
      if ((await q.query("SELECT 1 FROM schema_migrations WHERE name = $1", [f])).rowCount) return;
      await q.query(readFileSync(join(dir, f), "utf8"));
      await q.query("INSERT INTO schema_migrations (name) VALUES ($1)", [f]);
      applied.push(f);
    });
  }
  return applied;
}

let shared: Promise<Db> | null = null;
/** The process-wide database, migrated on first use. Null when DATABASE_URL is not set. */
export function sharedDb(): Promise<Db> | null {
  const url = process.env.DATABASE_URL;
  if (!url) return null;
  if (!shared) {
    const attempt = (async () => { const d = pgDb(url); await migrate(d); return d; })();
    shared = attempt;
    // A refused connection is the caller's error, never a process crash; the next call tries again.
    attempt.catch((e: unknown) => {
      if (shared === attempt) shared = null;
      console.error("database:", e instanceof Error ? e.message : e);
    });
  }
  return shared;
}
