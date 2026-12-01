import { useRef, useState } from "react";
import { ArrowRight, Globe, KeyRound, Sigma } from "lucide-react";
import { cn } from "@/lib/utils";
import { GLOSSARY, LAYERS, PARTS, partsFor, type Part } from "./parts";
import { PartSource } from "./Source";
import { STAGE_META, type StageId } from "./stages";

const byId = new Map(PARTS.map((p) => [p.id, p]));

/** The most specific active part first: the one that acts in the fewest stages. */
function defaultPart(active: Set<string>): string {
  const lit = PARTS.filter((p) => active.has(p.id)).sort(
    (a, b) => a.stages.length - b.stages.length,
  );
  return lit[0]?.id ?? "engine";
}

interface Props {
  /** The stage the rail is showing. Its parts light up. */
  focus: StageId | null;
}

/** "How it's built": every part of the desk's code, what it does, and which ones act right now. */
export function CodeMap({ focus }: Props) {
  const active = partsFor(focus);
  const [chosen, setChosen] = useState<{ id: string; stage: StageId | null } | null>(null);
  // A choice holds until the rail moves to another stage.
  const selectedId = chosen && chosen.stage === focus ? chosen.id : defaultPart(active);
  const part = byId.get(selectedId) ?? PARTS[0]!;
  const card = useRef<HTMLElement>(null);
  const pick = (id: string) => {
    setChosen({ id, stage: focus });
    // Below the wide layout the card sits under every layer, so bring it into view.
    if (window.matchMedia("(max-width: 1023px)").matches) {
      // After React has drawn the new card. An instant jump: no motion to opt out of.
      setTimeout(() => card.current?.scrollIntoView({ block: "start" }));
    }
  };
  const stageLabel = STAGE_META.find((s) => s.id === focus)?.label;

  return (
    <section aria-labelledby="codemap-title" className="glass rounded-panel p-5 sm:p-7">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
        <div>
          <h2 id="codemap-title" className="text-2xl font-semibold tracking-tight">
            How it’s built
          </h2>
          <p className="mt-1 text-sm text-mist">
            {stageLabel ? (
              <>
                Lit: the code at work in{" "}
                <span className="font-semibold text-ember">{stageLabel}</span>. Tap a station on the
                rail, or any part below.
              </>
            ) : (
              "Tap any part to see what it does."
            )}
          </p>
          <details className="mt-2 text-sm text-mist">
            <summary className="cursor-pointer select-none">Words used here</summary>
            <dl className="mt-1.5 space-y-1">
              {GLOSSARY.map((g) => (
                <div key={g.word}>
                  <dt className="inline font-semibold text-ink">{g.word}:</dt>{" "}
                  <dd className="inline">{g.means}</dd>
                </div>
              ))}
            </dl>
          </details>
        </div>
        <p className="flex items-center gap-3 text-xs text-haze" aria-hidden="true">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-ember" /> at work now
          </span>
          <span className="inline-flex items-center gap-1.5">
            <KeyRound className="h-3.5 w-3.5" /> key
          </span>
          <span className="inline-flex items-center gap-1.5">
            <Globe className="h-3.5 w-3.5" /> network
          </span>
        </p>
      </div>

      <div className="mt-5 grid gap-5 lg:grid-cols-[minmax(0,1fr)_30rem]">
        {/* the layers, top to bottom: from your screen down to the chain */}
        <ol className="relative space-y-2" aria-label="Parts of the code, by layer">
          {LAYERS.map((layer, i) => {
            const parts = PARTS.filter((p) => p.layer === layer.id);
            const lit = parts.some((p) => active.has(p.id));
            return (
              <li
                key={layer.id}
                className={cn(
                  "grid gap-2 rounded-plate border px-3 py-2.5 transition-colors sm:grid-cols-[9.5rem_minmax(0,1fr)] sm:items-center",
                  lit ? "border-ember/30 bg-ember/[0.04]" : "border-border bg-void/30",
                )}
              >
                <div className="flex items-baseline gap-2 sm:block">
                  <span className="font-mono text-[0.6875rem] text-haze">
                    {String(i + 1).padStart(2, "0")}
                  </span>{" "}
                  <span className="text-sm font-semibold">{layer.label}</span>
                  <span className="block text-[0.6875rem] text-haze max-sm:inline">
                    {layer.where}
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {parts.map((p) => (
                    <PartChip
                      key={p.id}
                      part={p}
                      lit={active.has(p.id)}
                      selected={p.id === part.id}
                      onPick={pick}
                    />
                  ))}
                </div>
              </li>
            );
          })}
        </ol>

        {/* the chosen part */}
        <article
          ref={card}
          aria-live="polite"
          className="rounded-plate border border-border bg-void/40 p-4 lg:sticky lg:top-4 lg:self-start"
        >
          <p className="text-xs font-semibold uppercase tracking-[0.16em] text-sky">
            {LAYERS.find((l) => l.id === part.layer)?.label}
          </p>
          <h3 className="mt-0.5 font-display text-2xl font-semibold tracking-tight">{part.name}</h3>
          <p className="mt-2 text-[0.9375rem] leading-relaxed text-ink">{part.does}</p>

          <div className="mt-3 flex flex-wrap gap-1.5 text-xs">
            {part.key && (
              <Tag icon={KeyRound} tone="ember">
                Holds the signing keys
              </Tag>
            )}
            {part.network && <Tag icon={Globe}>Reaches outside the desk (Arc or Circle)</Tag>}
            {part.pure && <Tag icon={Sigma}>Pure: same input, same answer</Tag>}
          </div>

          {part.stages.length > 0 && (
            <Row label="Acts in">
              {STAGE_META.filter((s) => part.stages.includes(s.id)).map((s) => (
                <span
                  key={s.id}
                  className={cn(
                    "rounded-full border px-2 py-0.5 text-xs",
                    s.id === focus ? "border-ember bg-ember text-void" : "border-border text-mist",
                  )}
                >
                  {s.label}
                </span>
              ))}
            </Row>
          )}

          {part.calls.length > 0 && (
            <Row label="Uses">
              {part.calls.map((id) => {
                const to = byId.get(id);
                return to ? (
                  <button
                    key={id}
                    type="button"
                    onClick={() => pick(id)}
                    className="inline-flex min-h-8 items-center gap-1 rounded-full border border-border px-2.5 text-xs text-sky hover:border-sky"
                  >
                    <ArrowRight className="h-3 w-3" aria-hidden="true" />
                    {to.name}
                  </button>
                ) : null;
              })}
            </Row>
          )}

          <PartSource part={part} />
        </article>
      </div>
    </section>
  );
}

function PartChip({
  part,
  lit,
  selected,
  onPick,
}: {
  part: Part;
  lit: boolean;
  selected: boolean;
  onPick: (id: string) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onPick(part.id)}
      aria-pressed={selected}
      aria-label={`${part.name}${lit ? ", at work now" : ""}`}
      className={cn(
        "glass inline-flex min-h-10 items-center gap-1.5 rounded-full px-3.5 text-sm font-medium",
        selected ? "glass-cobalt text-white" : "glass-dusk",
        lit && "node-active",
      )}
    >
      {lit && <span className="h-2 w-2 shrink-0 rounded-full bg-ember" aria-hidden="true" />}
      {part.name}
      {part.key && <KeyRound className="h-3.5 w-3.5 text-ember" aria-hidden="true" />}
      {part.network && <Globe className="h-3.5 w-3.5 text-sky" aria-hidden="true" />}
    </button>
  );
}

function Tag({
  icon: Icon,
  tone,
  children,
}: {
  icon: typeof Globe;
  tone?: "ember";
  children: React.ReactNode;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1",
        tone === "ember" ? "border-ember/60 text-ember" : "border-border text-mist",
      )}
    >
      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
      {children}
    </span>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="mt-3 flex flex-wrap items-center gap-1.5">
      <span className="mr-1 text-xs text-haze">{label}</span>
      {children}
    </div>
  );
}
