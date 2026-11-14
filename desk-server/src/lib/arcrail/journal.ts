/**
 * A sealed, append-only journal. Pure: callers do the file I/O.
 *
 * Every line carries the seal of the line before it, so an edited, removed or reordered
 * line breaks every seal after it. This makes tampering evident; it does not prevent it.
 */
import { createHash } from "node:crypto";

export const GENESIS = "0".repeat(64);

export interface Sealed<T> {
  seal: string;
  prev: string;
  body: T;
}

function sealOf(prev: string, body: unknown): string {
  return createHash("sha256").update(prev).update("\n").update(JSON.stringify(body)).digest("hex");
}

export function sealLine<T>(prev: string, body: T): string {
  const line: Sealed<T> = { seal: sealOf(prev, body), prev, body };
  return JSON.stringify(line);
}

export interface ChainRead<T> {
  bodies: T[];
  /** Seal of the last good line; the next line must name it. */
  head: string;
  intact: boolean;
  /** 1-based line number of the first broken seal. */
  brokenAt: number | null;
}

export function readChain<T>(text: string): ChainRead<T> {
  const bodies: T[] = [];
  let head = GENESIS;
  let n = 0;
  for (const raw of text.split("\n")) {
    if (!raw.trim()) continue;
    n++;
    let line: Sealed<T>;
    try {
      line = JSON.parse(raw) as Sealed<T>;
    } catch {
      return { bodies, head, intact: false, brokenAt: n };
    }
    if (line.prev !== head || line.seal !== sealOf(head, line.body)) {
      return { bodies, head, intact: false, brokenAt: n };
    }
    bodies.push(line.body);
    head = line.seal;
  }
  return { bodies, head, intact: true, brokenAt: null };
}
