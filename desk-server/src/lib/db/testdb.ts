/** Test helper: an in-process Postgres (PGlite) behind the same Db interface. Never imported by the server. */
import { PGlite } from "@electric-sql/pglite";
import type { Db, Queryable } from "./db.server.ts";

type Conn = Pick<PGlite, "query" | "exec">;

export async function memDb(): Promise<Db> {
  const lite = new PGlite();
  const wrap = (c: Conn): Queryable => ({
    query: async (sql, params) => {
      // The extended protocol (params) takes one statement; plain text may hold several (migrations).
      if (params?.length) { const r = await c.query(sql, params); return { rows: r.rows as never[], rowCount: r.affectedRows ?? r.rows.length }; }
      const last = (await c.exec(sql)).at(-1);
      return { rows: (last?.rows ?? []) as never[], rowCount: last?.affectedRows ?? last?.rows.length ?? 0 };
    },
  });
  return { ...wrap(lite), tx: (fn) => lite.transaction((t) => fn(wrap(t as unknown as Conn))), close: () => lite.close() };
}
