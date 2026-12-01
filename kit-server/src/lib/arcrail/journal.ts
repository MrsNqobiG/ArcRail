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

export type Reseal =
  | {
      ok: true;
      /** The repaired journal: every entry, in order, each chained to the one before. */
      text: string;
      lines: number;
      /** 1-based lines that named a different previous seal (where writers forked). */
      forkedAt: number[];
    }
  | { ok: false; reason: string };

/**
 * Repair a journal whose lines are each genuine but no longer form one chain: two writers that
 * each appended from their own view of the last line. Every line must still carry the seal of its
 * own content (else it was edited: tampering, which is refused). Entries are kept exactly and in
 * order; only `prev` and `seal` are recomputed. The caller keeps the original file.
 */
export function resealAll(text: string): Reseal {
  const raw = text.split("\n").filter((l) => l.trim() !== "");
  const bodies: unknown[] = [];
  const forkedAt: number[] = [];
  let expected = GENESIS;
  for (let i = 0; i < raw.length; i++) {
    let line: Sealed<unknown>;
    try {
      line = JSON.parse(raw[i]!) as Sealed<unknown>;
    } catch {
      return {
        ok: false,
        reason: `line ${i + 1} is not a whole journal line (torn). Nothing was changed.`,
      };
    }
    if (typeof line?.seal !== "string" || typeof line.prev !== "string" || !("body" in line)) {
      return { ok: false, reason: `line ${i + 1} is not a journal line. Nothing was changed.` };
    }
    if (line.seal !== sealOf(line.prev, line.body)) {
      return {
        ok: false,
        reason: `line ${i + 1}'s content does not match its own seal: it was edited. That is tampering, not a fork. Nothing was changed.`,
      };
    }
    if (line.prev !== expected) forkedAt.push(i + 1);
    expected = line.seal;
    bodies.push(line.body);
  }
  let head = GENESIS;
  const out = bodies.map((body) => {
    const l = sealLine(head, body);
    head = (JSON.parse(l) as { seal: string }).seal;
    return l;
  });
  return { ok: true, text: out.length ? out.join("\n") + "\n" : "", lines: out.length, forkedAt };
}
