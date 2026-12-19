import { useEffect, useRef, useState } from "react";
import { ChevronDown, EyeOff, ExternalLink, FileCode2, KeyRound, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { Copy } from "./bits";
import type { Part } from "./parts";

interface IndexRow {
  name: string;
  file: string;
  start: number;
  end: number;
  line: string;
}

interface SecretFile {
  file: string;
  present: boolean;
  lines: { n: number; text: string }[];
  keys: { name: string; line: number; set: boolean }[];
}

interface SourceIndex {
  fns: IndexRow[];
  files: { file: string; totalLines: number }[];
  /** Missing from an older server. */
  secrets?: SecretFile[];
}

interface Quote {
  file: string;
  start: number;
  end: number;
  shownEnd: number;
  lines: { n: number; text: string }[];
  url: string;
}

/** Answers for this page's life: the files do not change under a running page often enough to matter. */
const indexCache = new Map<string, Promise<SourceIndex | null>>();
const quoteCache = new Map<string, Promise<Quote | { error: string }>>();

function getIndex(part: string): Promise<SourceIndex | null> {
  let hit = indexCache.get(part);
  if (!hit) {
    hit = fetch(`/api/source?part=${encodeURIComponent(part)}`)
      .then((r) => (r.ok ? (r.json() as Promise<SourceIndex>) : null))
      .catch(() => null);
    indexCache.set(part, hit);
  }
  return hit;
}

function getQuote(
  part: string,
  q: { fn?: string; file?: string },
): Promise<Quote | { error: string }> {
  const query = new URLSearchParams({ part, ...q }).toString();
  let hit = quoteCache.get(query);
  if (!hit) {
    hit = fetch(`/api/source?${query}`)
      .then((r) => r.json() as Promise<Quote | { error: string }>)
      .catch(() => ({ error: "The desk server did not answer." }));
    quoteCache.set(query, hit);
  }
  return hit;
}

const base = (file: string) => file.split("/").at(-1)!;

/**
 * The functions and files of one part, each with its exact line in the repo.
 * Tap one to read the code itself, quoted from the files on this server.
 */
export function PartSource({ part }: { part: Part }) {
  const [index, setIndex] = useState<{ part: string; data: SourceIndex | null } | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void getIndex(part.id).then((data) => live && setIndex({ part: part.id, data }));
    return () => {
      live = false;
    };
  }, [part.id]);

  const rows = index?.part === part.id ? index.data : undefined;
  const where = (name: string) => rows?.fns.find((r) => r.name === name);
  const lines = (file: string) => rows?.files.find((f) => f.file === file)?.totalLines;
  const toggle = (key: string) => setOpen((now) => (now === key ? null : key));

  return (
    <>
      {rows?.secrets?.map((secret) => (
        <Secrets
          key={secret.file}
          secret={secret}
          loader={where("loadDotEnv")}
          open={open === `${part.id}:secret:${secret.file}`}
          onToggle={() => toggle(`${part.id}:secret:${secret.file}`)}
        />
      ))}

      {part.fns.length > 0 && (
        <ul className="mt-4 space-y-1.5 border-t border-border pt-3" aria-label="Functions">
          {part.fns.map((fn) => {
            const at = where(fn.name);
            const key = `${part.id}:fn:${fn.name}`;
            const isOpen = open === key;
            return (
              <li key={fn.name}>
                <button
                  type="button"
                  onClick={() => toggle(key)}
                  aria-expanded={isOpen}
                  className="group w-full rounded-lg px-2 py-1.5 text-left hover:bg-twilight/50"
                >
                  <span className="flex items-baseline gap-2">
                    <span className="font-mono text-xs font-semibold text-sky">{fn.name}</span>
                    {at && (
                      <span className="font-mono text-[0.6875rem] text-haze">
                        {base(at.file)}:{at.start}
                      </span>
                    )}
                    <ChevronDown
                      className={cn(
                        "ml-auto h-3.5 w-3.5 shrink-0 text-haze transition-transform",
                        isOpen && "rotate-180",
                      )}
                      aria-hidden="true"
                    />
                  </span>
                  <span className="block text-[0.8125rem] leading-snug text-mist">{fn.does}</span>
                  {at && (
                    <code className="mt-1 block truncate font-mono text-[0.6875rem] text-ink/80">
                      <span className="mr-2 select-none text-haze">{at.start}</span>
                      {at.line}
                    </code>
                  )}
                </button>
                {isOpen && <QuoteBlock part={part.id} query={{ fn: fn.name }} mark={at?.start} />}
              </li>
            );
          })}
        </ul>
      )}

      <ul className="mt-4 space-y-1 border-t border-border pt-3" aria-label="Files">
        {part.files.map((file) => {
          const key = `${part.id}:file:${file}`;
          const isOpen = open === key;
          const total = lines(file);
          return (
            <li key={file}>
              <button
                type="button"
                onClick={() => toggle(key)}
                aria-expanded={isOpen}
                className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1 text-left font-mono text-[0.6875rem] text-haze hover:bg-twilight/50 hover:text-mist"
              >
                <FileCode2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="min-w-0 truncate">{file}</span>
                {total !== undefined && total > 0 && (
                  <span className="ml-auto shrink-0">{total} lines</span>
                )}
              </button>
              {isOpen && <QuoteBlock part={part.id} query={{ file }} />}
            </li>
          );
        })}
      </ul>
    </>
  );
}

/** The exact lines, as they are in the file on this server, with their line numbers. */
function QuoteBlock({
  part,
  query,
  mark,
}: {
  part: string;
  query: { fn?: string; file?: string };
  mark?: number;
}) {
  const [quote, setQuote] = useState<Quote | { error: string } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const fn = query.fn;
  const file = query.file;

  useEffect(() => {
    let live = true;
    void getQuote(part, fn ? { fn } : { file: file! }).then((q) => live && setQuote(q));
    return () => {
      live = false;
    };
  }, [part, fn, file]);

  if (!quote) {
    return (
      <p className="flex items-center gap-2 px-2 py-2 text-xs text-haze">
        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> Reading the file…
      </p>
    );
  }
  if ("error" in quote) {
    return <p className="px-2 py-2 text-xs text-alert">{quote.error}</p>;
  }
  const range =
    quote.end > quote.start ? `lines ${quote.start}–${quote.end}` : `line ${quote.start}`;
  return (
    <div ref={box} className="mt-1 overflow-hidden rounded-lg border border-border bg-void/80">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-border px-2.5 py-1.5 text-[0.6875rem]">
        <span className="min-w-0 font-mono text-mist [overflow-wrap:anywhere]">
          {quote.file} · {range}
        </span>
        <span className="ml-auto flex items-center gap-1">
          <Copy value={`${quote.file}:${quote.start}`} label="File and line" />
          <a
            href={quote.url}
            target="_blank"
            rel="noopener noreferrer"
            title="The same lines in the copy pushed to GitHub. They match only when that copy is up to date."
            className="inline-flex h-9 items-center gap-1 rounded-full px-2.5 text-sky hover:bg-twilight"
          >
            GitHub <ExternalLink className="h-3 w-3" aria-hidden="true" />
          </a>
        </span>
      </div>
      <pre className="max-h-80 overflow-auto py-1.5 font-mono text-[0.71875rem] leading-[1.55]">
        {quote.lines.map((l) => (
          <div key={l.n} className={cn("flex pr-3", l.n === mark && "bg-ember/10")}>
            <span
              className={cn(
                "w-11 shrink-0 select-none border-r pr-2 text-right",
                l.n === mark ? "border-ember text-ember" : "border-border text-haze",
              )}
            >
              {l.n}
            </span>
            <code className="min-w-0 whitespace-pre-wrap pl-3 text-ink/90 [overflow-wrap:anywhere]">
              {l.text || " "}
            </code>
          </div>
        ))}
      </pre>
      {quote.shownEnd < quote.end && (
        <p className="border-t border-border px-2.5 py-1.5 text-[0.6875rem] text-haze">
          Showing lines {quote.start}–{quote.shownEnd} of {quote.start}–{quote.end}. The rest is on
          GitHub or in <span className="font-mono">{quote.file}</span>.
        </p>
      )}
    </div>
  );
}

/**
 * Where the keys live. The server sends this file's lines with every value already removed,
 * so the page shows exactly which line holds which key without ever holding a key.
 */
function Secrets({
  secret,
  loader,
  open,
  onToggle,
}: {
  secret: SecretFile;
  loader?: IndexRow;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="mt-4 rounded-plate border border-ember/40 bg-ember/[0.06] p-3">
      <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.14em] text-ember">
        <KeyRound className="h-3.5 w-3.5" aria-hidden="true" /> Where the keys live
      </p>
      <p className="mt-1.5 font-mono text-sm text-ink">{secret.file}</p>
      <p className="text-[0.8125rem] leading-snug text-mist">
        {secret.present
          ? "On this server only. Git ignores it, so it is never in the repo or on GitHub."
          : "Not on this server. Copy .env.example to .env and fill in the two keys."}
      </p>

      {secret.keys.length > 0 && (
        <ul className="mt-2 space-y-1">
          {secret.keys.map((k) => (
            <li key={k.name} className="flex flex-wrap items-baseline gap-x-2 font-mono text-xs">
              <span className="text-haze">line {k.line}</span>
              <span className="text-ink">{k.name}</span>
              <span className={k.set ? "text-ember" : "text-alert"}>{k.set ? "set" : "empty"}</span>
            </li>
          ))}
        </ul>
      )}

      {loader && (
        <p className="mt-2 text-xs text-mist">
          Read at start-up by <span className="font-mono text-sky">loadDotEnv</span>,{" "}
          <span className="font-mono">
            {loader.file.split("/").at(-1)}:{loader.start}
          </span>
          .
        </p>
      )}

      {secret.present && (
        <>
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={open}
            className="mt-2 inline-flex min-h-9 items-center gap-1.5 rounded-full border border-ember/40 px-3 text-xs text-ink hover:border-ember"
          >
            <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
            {open ? "Hide" : "Show"} the file, values hidden
          </button>
          {open && (
            <pre className="mt-2 overflow-auto rounded-lg border border-border bg-void/80 py-1.5 font-mono text-[0.71875rem] leading-[1.55]">
              {secret.lines.map((l) => (
                <div key={l.n} className="flex pr-3">
                  <span className="w-9 shrink-0 select-none border-r border-border pr-2 text-right text-haze">
                    {l.n}
                  </span>
                  <code className="min-w-0 whitespace-pre-wrap pl-3 text-ink/90 [overflow-wrap:anywhere]">
                    {l.text || " "}
                  </code>
                </div>
              ))}
            </pre>
          )}
          <p className="mt-2 text-[0.6875rem] text-haze">
            Values are removed on the server. This page never receives a key.
          </p>
        </>
      )}
    </div>
  );
}
