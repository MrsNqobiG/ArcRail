/** The app's state as one JSON file, and a lock file so two requests never write at once. */
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { emptyState, type State } from "./state.ts";

export interface Store {
  read(): State;
  write(s: State): void;
}

/** A missing file is an empty state. A file that cannot be understood refuses: it is never replaced by an empty one. */
export function fileStore(path: string): Store {
  return {
    read() {
      if (!existsSync(path)) return emptyState();
      let v: unknown;
      try {
        v = JSON.parse(readFileSync(path, "utf8"));
      } catch {
        throw new Error("The app's saved data is unreadable. Nothing was changed.");
      }
      const s = v as Partial<State> | null;
      if (!s || !Array.isArray(s.requests) || !Array.isArray(s.received) || !Array.isArray(s.payouts)) {
        throw new Error("The app's saved data is unreadable. Nothing was changed.");
      }
      // Data saved before swaps existed has no actions list: that is an empty list, not a broken file.
      if (s.actions !== undefined && !Array.isArray(s.actions)) {
        throw new Error("The app's saved data is unreadable. Nothing was changed.");
      }
      return { requests: s.requests, received: s.received, payouts: s.payouts, actions: s.actions ?? [], cursor: s.cursor ?? null };
    },
    write(s) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(`${path}.tmp`, JSON.stringify(s, null, 2));
      renameSync(`${path}.tmp`, path);
    },
  };
}

function pause(ms: number) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Runs `fn` while holding an exclusive lock file. A lock older than `staleMs` was left by a crash and is taken over. */
export function withLock<T>(path: string, fn: () => T, opts: { waitMs?: number; staleMs?: number } = {}): T {
  const waitMs = opts.waitMs ?? 3000;
  const staleMs = opts.staleMs ?? 30_000;
  const deadline = Date.now() + waitMs;
  mkdirSync(dirname(path), { recursive: true });
  for (;;) {
    try {
      closeSync(openSync(path, "wx"));
      break;
    } catch {
      let age = 0;
      try {
        age = Date.now() - statSync(path).mtimeMs;
      } catch {
        continue; // the holder just released it
      }
      if (age >= staleMs) {
        rmSync(path, { force: true });
        continue;
      }
      if (Date.now() >= deadline) throw new Error("The app is busy with another money action. Try again.");
      pause(25);
    }
  }
  try {
    return fn();
  } finally {
    rmSync(path, { force: true });
  }
}
