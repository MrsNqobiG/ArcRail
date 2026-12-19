/**
 * One send at a time across every copy of the engine: a reloaded module, a second dev server,
 * a script. The in-process queue only covers one copy, so this lock is a file created with
 * O_EXCL in the data folder: only one process can create it.
 *
 * A lock older than `staleMs` belongs to a process that died mid-send and is taken over. The
 * journal, not the lock, is what makes a takeover safe: the next send re-reads it first.
 */
import { openSync, closeSync, readFileSync, rmSync, writeSync, mkdirSync } from "node:fs";
import { join } from "node:path";

export interface LockOptions {
  /** How long to wait for another send to finish. Default 3 minutes. */
  timeoutMs?: number;
  /** After this, a lock is from a dead process. Default 5 minutes (longer than any send). */
  staleMs?: number;
  pollMs?: number;
}

export async function acquireSendLock(dir: string, o: LockOptions = {}): Promise<() => void> {
  const timeoutMs = o.timeoutMs ?? 180_000;
  const staleMs = o.staleMs ?? 300_000;
  const pollMs = o.pollMs ?? 200;
  const file = join(dir, "send.lock");
  mkdirSync(dir, { recursive: true });
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const fd = openSync(file, "wx");
      writeSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }));
      closeSync(fd);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        rmSync(file, { force: true });
      };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    let at = 0;
    try {
      at = Number((JSON.parse(readFileSync(file, "utf8")) as { at?: number }).at) || 0;
    } catch {
      at = 0; // half-written by a process that died: treat as stale
    }
    if (Date.now() - at > staleMs) {
      rmSync(file, { force: true });
      continue;
    }
    if (Date.now() >= deadline) {
      throw new Error(
        "Another send is still running on this desk. Nothing was signed; try again shortly.",
      );
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }
}
