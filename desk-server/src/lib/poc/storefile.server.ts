/** JSON-file persistence: .data/poc-books.json (default merchant) and poc-books.<id>.json. One writer at a time (the store's queue). */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Books } from "./books.ts";
import { DEFAULT_MERCHANT, type Persistence } from "./storecore.ts";

export function filePersistence(dir: string, viewOnly: boolean): Persistence {
  const mem = new Map<string, Books>();
  const file = (id: string) => {
    if (!/^[a-z0-9_-]{1,64}$/.test(id)) throw new Error("Bad merchant id");
    return join(dir, id === DEFAULT_MERCHANT ? "poc-books.json" : `poc-books.${id}.json`);
  };
  const readSync = (id: string): Books | null => {
    if (viewOnly) return mem.get(id) ?? null; // memory is the only copy
    return existsSync(file(id)) ? (JSON.parse(readFileSync(file(id), "utf8")) as Books) : null; // disk is the truth: a failed change never lingers
  };
  const writeSync = (id: string, b: Books) => {
    if (viewOnly) { mem.set(id, b); return; } // a view-only copy keeps its books in memory and writes nothing
    mkdirSync(dir, { recursive: true });
    writeFileSync(file(id) + ".tmp", JSON.stringify(b, null, 1));
    renameSync(file(id) + ".tmp", file(id));
  };
  return {
    read: async (id) => readSync(id),
    acquire: async (id) => ({ books: readSync(id), save: async (b) => writeSync(id, b), release: async () => undefined }),
    local: { readSync, writeSync },
  };
}
