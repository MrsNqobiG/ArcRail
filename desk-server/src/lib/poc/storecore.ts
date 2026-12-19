/**
 * The books store, independent of where the books live. A Persistence hands out exclusive access (a lease) to one
 * merchant's books; the store keeps the cache, the in-process queue, and the reset/fresh-start rules.
 * Backends: JSON file (store.server.ts) and Postgres (pgstore.server.ts). The same tests run on both.
 */
import { migrateBooks, type Books } from "./books.ts";

export const DEFAULT_MERCHANT = "default";

export interface Lease {
  /** The freshest stored books, or null when none exist yet (the store then seeds them). */
  books: Books | null;
  /** Durably save; the write is fenced, so a lease that was lost cannot overwrite newer books. */
  save(b: Books): Promise<void>;
  release(): Promise<void>;
}
export interface Persistence {
  acquire(merchantId: string): Promise<Lease>;
  /** Read without locking; null if none. */
  read(merchantId: string): Promise<Books | null>;
  /** Backends on the local disk can also serve load() before ready(), so the older sync callers keep working. */
  local?: { readSync(merchantId: string): Books | null; writeSync(merchantId: string, b: Books): void };
}

export interface Store {
  load(merchantId?: string): Books;
  /** Await before load(): fills the cache, and refreshes it if another instance changed the books. */
  ready(merchantId?: string): Promise<void>;
  mutate<T>(fn: (b: Books) => T | Promise<T>, merchantId?: string): Promise<T>;
  persist(b: Books): Promise<void>;
  exclusive<T>(fn: (b: Books, replace: (next: Books) => void) => T | Promise<T>, merchantId?: string): Promise<T>;
}

const STALE_MS = 1000;

/** Called after every saved change with a snapshot taken before it (webhooks use this). Its failure never fails the change. */
export interface Observe { snap(b: Books): unknown; changed(merchantId: string, before: unknown, after: Books): Promise<void> }

export function createStore(p: Persistence, seed: (merchantId: string) => Books, opts: { remote: boolean; observe?: Observe }): Store {
  const cache = new Map<string, { b: Books; at: number }>();
  let chain: Promise<unknown> = Promise.resolve();
  let current: { lease: Lease; merchantId: string } | null = null;

  const adopt = (id: string, raw: Books | null) => {
    const b = raw ? migrateBooks(raw) : null;
    if (b) cache.set(id, { b, at: Date.now() });
    return b;
  };
  async function ready(id = DEFAULT_MERCHANT) {
    const hit = cache.get(id);
    if (hit && (!opts.remote || Date.now() - hit.at < STALE_MS)) return;
    // Never replace the cache while a change is running: that change holds the live object.
    if (current) { if (hit) return; await chain; return ready(id); }
    const got = adopt(id, await p.read(id));
    if (!got) await exclusive(() => undefined, id); // first use: seeds and saves
  }
  function exclusive<T>(fn: (b: Books, replace: (next: Books) => void) => T | Promise<T>, id = DEFAULT_MERCHANT): Promise<T> {
    const run = chain.then(async () => {
      const lease = await p.acquire(id);
      let b = lease.books && cache.get(id)?.b === lease.books ? lease.books : adopt(id, lease.books);
      let seeded = false;
      if (!b) { b = seed(id); cache.set(id, { b, at: Date.now() }); seeded = true; }
      const before = opts.observe ? opts.observe.snap(b) : null;
      let next = b;
      current = { lease, merchantId: id };
      try {
        const out = await fn(b, (n) => { next = n; });
        cache.set(id, { b: next, at: Date.now() });
        await lease.save(next);
        if (opts.observe) await opts.observe.changed(id, before, next).catch((e) => console.error("observe:", e instanceof Error ? e.message : e));
        return out;
      } catch (e) {
        if (!seeded) cache.delete(id); // a half-done change may have edited the cached object: reload from storage next time
        throw e;
      } finally { current = null; await lease.release().catch(() => undefined); }
    });
    chain = run.catch(() => undefined);
    return run;
  }
  return {
    load(id = DEFAULT_MERCHANT) {
      const hit = cache.get(id);
      if (hit) return hit.b;
      if (!p.local) throw new Error("Books are not loaded yet (await ready() first).");
      let b = adopt(id, p.local.readSync(id));
      if (!b) { b = seed(id); cache.set(id, { b, at: Date.now() }); p.local.writeSync(id, b); }
      return b;
    },
    ready,
    exclusive,
    mutate: (fn, id) => exclusive((b) => fn(b), id),
    persist: (b) => (current ? current.lease.save(b) : Promise.reject(new Error("persist() runs inside a change"))),
  };
}
