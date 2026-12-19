/**
 * Quotes the desk's own source for the "How it's built" map. Read-only.
 *
 * Only files listed on the map can be read, chosen by part id and function name, never by a
 * path from the request. So `.data/` and anything else off the map stays unreachable.
 *
 * A part's secret files (the key vault's `.env`) are the one exception, and only through
 * `maskEnv`: every value is replaced before anything leaves the server.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PARTS, SOURCE_REPO, fileOf, locate } from "../../desk/parts.ts";

/**
 * Where the map's files are: the project folder when run locally, or a folder beside the
 * server bundle on a host such as Netlify. Secret files are only ever looked for in the
 * working folder, never shipped with the bundle.
 */
let root: string | null = null;
function sourceRoot(): string {
  if (root) return root;
  const tries = [process.cwd()];
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i++) {
    tries.push(dir);
    dir = dirname(dir);
  }
  root = tries.find((d) => existsSync(join(d, "src/desk/parts.ts"))) ?? process.cwd();
  return root;
}

/** Longest excerpt shown inline. The GitHub link covers the rest. */
const MAX_LINES = 40;
const MAX_WIDTH = 240;

export interface Quote {
  part: string;
  name: string | null;
  file: string;
  /** First and last line of the definition (or of the excerpt, for a whole file). */
  start: number;
  end: number;
  /** Last line actually included in `lines`. */
  shownEnd: number;
  totalLines: number;
  lines: { n: number; text: string }[];
  /** The same lines in the pushed copy on GitHub. */
  url: string;
}

export type QuoteResult = { ok: true; quote: Quote } | { ok: false; status: number; error: string };

export function quoteSource(
  partId: string,
  fnName?: string | null,
  fileName?: string | null,
): QuoteResult {
  const part = PARTS.find((p) => p.id === partId);
  if (!part) return { ok: false, status: 404, error: "No such part." };

  let file: string;
  let span: { start: number; end: number } | null = null;
  if (fnName) {
    const fn = part.fns.find((f) => f.name === fnName);
    if (!fn) return { ok: false, status: 404, error: "No such function in this part." };
    file = fileOf(part, fn);
  } else {
    if (!fileName || !part.files.includes(fileName)) {
      return { ok: false, status: 404, error: "No such file in this part." };
    }
    file = fileName;
  }

  const full = join(sourceRoot(), file);
  if (!existsSync(full)) {
    return { ok: false, status: 404, error: "The source files are not on this server." };
  }
  const text = readFileSync(full, "utf8");
  const all = text.split("\n");
  if (all.at(-1) === "") all.pop();

  if (fnName) {
    const spans = locate(text, fnName);
    if (spans.length !== 1) {
      return { ok: false, status: 500, error: `Found ${spans.length} definitions of ${fnName}.` };
    }
    span = spans[0]!;
  }
  const start = span?.start ?? 1;
  const end = span?.end ?? Math.min(all.length, MAX_LINES);
  const shownEnd = Math.min(end, start + MAX_LINES - 1);
  const lines = all.slice(start - 1, shownEnd).map((line, i) => ({
    n: start + i,
    text: line.length > MAX_WIDTH ? `${line.slice(0, MAX_WIDTH)} …` : line,
  }));
  return {
    ok: true,
    quote: {
      part: part.id,
      name: fnName ?? null,
      file,
      start,
      end,
      shownEnd,
      totalLines: all.length,
      lines,
      url: `${SOURCE_REPO}${file}#L${start}${end > start ? `-L${end}` : ""}`,
    },
  };
}

export interface SecretFile {
  file: string;
  present: boolean;
  /** Every line, with every value hidden. */
  lines: { n: number; text: string }[];
  /** The settings it holds, in order. */
  keys: { name: string; line: number; set: boolean }[];
}

const HIDDEN = "••••••••••••";

/**
 * A `.env` file with every value removed. Names, comments and line numbers stay, so the map
 * can say exactly where each key is. Long hex runs inside comments are hidden too, in case a
 * key was pasted there.
 */
export function maskEnv(text: string): Omit<SecretFile, "file" | "present"> {
  const raw = text.split(/\r?\n/);
  if (raw.at(-1) === "") raw.pop();
  const keys: SecretFile["keys"] = [];
  const lines = raw.map((line, i) => {
    const n = i + 1;
    const set = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(line);
    if (set) {
      const has = set[2]!.trim() !== "";
      keys.push({ name: set[1]!, line: n, set: has });
      return { n, text: `${set[1]}=${has ? `${HIDDEN}  (set, hidden)` : "  (empty)"}` };
    }
    return { n, text: line.replace(/[0-9a-fA-F]{16,}/g, HIDDEN).slice(0, MAX_WIDTH) };
  });
  return { lines, keys };
}

export interface SourceIndex {
  part: string;
  fns: { name: string; file: string; start: number; end: number; line: string }[];
  files: { file: string; totalLines: number }[];
  secrets: SecretFile[];
}

/** For one part: where each of its functions is defined, and the defining line itself. */
export function indexSource(
  partId: string,
): { ok: true; index: SourceIndex } | { ok: false; status: number; error: string } {
  const part = PARTS.find((p) => p.id === partId);
  if (!part) return { ok: false, status: 404, error: "No such part." };
  const read = new Map<string, string>();
  const text = (file: string) => {
    if (!read.has(file)) {
      const full = join(sourceRoot(), file);
      read.set(file, existsSync(full) ? readFileSync(full, "utf8") : "");
    }
    return read.get(file)!;
  };
  const fns = part.fns.flatMap((fn) => {
    const file = fileOf(part, fn);
    const spans = locate(text(file), fn.name);
    if (spans.length !== 1) return [];
    const { start, end } = spans[0]!;
    const line = text(file).split("\n")[start - 1]!.trim();
    return [{ name: fn.name, file, start, end, line: line.slice(0, MAX_WIDTH) }];
  });
  const files = part.files.map((file) => ({
    file,
    totalLines: text(file) ? text(file).replace(/\n$/, "").split("\n").length : 0,
  }));
  const secrets = (part.secrets ?? []).map((file): SecretFile => {
    const full = join(process.cwd(), file);
    const present = existsSync(full);
    return { file, present, ...maskEnv(present ? readFileSync(full, "utf8") : "") };
  });
  return { ok: true, index: { part: part.id, fns, files, secrets } };
}
