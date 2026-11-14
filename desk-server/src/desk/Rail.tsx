import {
  Blocks,
  Check,
  FlaskConical,
  Gauge,
  Globe,
  KeyRound,
  Scale,
  ShieldCheck,
  Wallet,
  X,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { LANES, STAGE_META, type StageId, type StageState } from "./stages";

const ICON: Record<StageId, LucideIcon> = {
  notice: FlaskConical,
  policy: Scale,
  chain: Globe,
  balance: Wallet,
  simulate: Gauge,
  sign: KeyRound,
  block: Blocks,
  proof: ShieldCheck,
};

/** Percent positions. `along` is the direction of travel, `lane` is across it. */
const ALONG = STAGE_META.map((_, i) => 17 + i * (78 / 7));
const LANE = [14, 38, 62, 86];
/** Phone columns are narrow. */
const SHORT_LANES = ["You", "Desk", "Operators", "Chain"];

interface Props {
  states: Record<StageId, StageState>;
  focus: StageId | null;
  onPick: (id: StageId) => void;
  amount: string;
  /** Draw travel downwards (phones) instead of across. */
  vertical?: boolean;
  className?: string;
}

/**
 * The transfer's route through the back end, drawn as a rail through four lanes.
 * A station lights only when the server has reported it.
 */
export function Rail({ states, focus, onPick, amount, vertical = false, className }: Props) {
  const at = (i: number) => {
    const a = ALONG[i]!;
    const l = LANE[STAGE_META[i]!.lane]!;
    return vertical ? { x: l, y: a } : { x: a, y: l };
  };
  const segment = (i: number) => {
    const p = at(i);
    const q = at(i + 1);
    if (vertical) {
      const m = (p.y + q.y) / 2;
      return `M ${p.x} ${p.y} C ${p.x} ${m}, ${q.x} ${m}, ${q.x} ${q.y}`;
    }
    const m = (p.x + q.x) / 2;
    return `M ${p.x} ${p.y} C ${m} ${p.y}, ${m} ${q.y}, ${q.x} ${q.y}`;
  };
  const reached = (id: StageId) => states[id] !== "idle";
  const focusIndex = focus ? STAGE_META.findIndex((s) => s.id === focus) : -1;
  const capsule = focusIndex >= 0 ? at(focusIndex) : null;
  const failed = focus ? states[focus] === "fail" : false;

  return (
    <div
      className={cn("relative select-none", vertical ? "mb-10 h-[39rem]" : "h-[21rem]", className)}
      role="group"
      aria-label="Route of the transfer through the back end"
    >
      {/* lanes */}
      {LANES.map((name, i) => (
        <div
          key={name}
          aria-hidden="true"
          className={cn(
            "absolute rounded-full bg-sky/[0.045]",
            vertical
              ? "bottom-0 top-9 w-[21%] -translate-x-1/2"
              : "left-0 right-0 h-[21%] -translate-y-1/2",
          )}
          style={vertical ? { left: `${LANE[i]}%` } : { top: `${LANE[i]}%` }}
        >
          <span
            className={cn(
              "absolute whitespace-nowrap text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-haze",
              vertical ? "-top-7 left-1/2 -translate-x-1/2" : "left-4 top-1/2 -translate-y-1/2",
            )}
          >
            {vertical ? SHORT_LANES[i] : name}
          </span>
        </div>
      ))}

      {/* track */}
      <svg
        className="absolute inset-0 h-full w-full overflow-visible"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <defs>
          <linearGradient
            id={vertical ? "rail-v" : "rail-h"}
            x1="0"
            y1="0"
            x2={vertical ? "0" : "1"}
            y2={vertical ? "1" : "0"}
          >
            <stop offset="0" stopColor="var(--color-rail)" />
            <stop offset="0.55" stopColor="var(--color-cobalt)" />
            <stop offset="1" stopColor="var(--color-volt)" />
          </linearGradient>
        </defs>
        {STAGE_META.slice(0, -1).map((s, i) => {
          const lit = reached(s.id) && reached(STAGE_META[i + 1]!.id);
          return (
            <path
              key={s.id}
              d={segment(i)}
              fill="none"
              vectorEffect="non-scaling-stroke"
              strokeLinecap="round"
              stroke={lit ? `url(#${vertical ? "rail-v" : "rail-h"})` : "var(--color-twilight)"}
              strokeWidth={lit ? 5 : 3}
              strokeDasharray={lit ? undefined : "2 9"}
              className="transition-[stroke-width] duration-300"
            />
          );
        })}
      </svg>

      {/* the transfer itself */}
      {capsule && (
        <div
          aria-hidden="true"
          className={cn(
            "capsule pointer-events-none absolute z-20 -translate-x-1/2 rounded-full px-2.5 py-1 font-mono text-[0.6875rem] font-semibold tabular-nums",
            failed ? "bg-alert text-void" : "bg-ember text-void",
            "-translate-y-[2.9rem]",
          )}
          style={{ left: `${capsule.x}%`, top: `${capsule.y}%` }}
        >
          {amount}
        </div>
      )}

      {/* stations */}
      {STAGE_META.map((s, i) => {
        const p = at(i);
        const state = states[s.id];
        const Icon = state === "fail" ? X : state === "ok" ? Check : ICON[s.id];
        return (
          <button
            key={s.id}
            type="button"
            onClick={() => onPick(s.id)}
            aria-pressed={focus === s.id}
            aria-label={`${i + 1}. ${s.label}: ${state === "ok" ? "passed" : state === "fail" ? "stopped here" : state === "now" ? "in progress" : "not reached"}`}
            className="group absolute z-10 flex -translate-x-1/2 -translate-y-1/2 flex-col items-center outline-none"
            style={{ left: `${p.x}%`, top: `${p.y}%` }}
          >
            <span
              className={cn(
                "flex h-12 w-12 items-center justify-center rounded-full border transition-[background-color,border-color,scale] duration-300 group-hover:scale-110 group-focus-visible:ring-2 group-focus-visible:ring-rail",
                state === "idle" && "border-sky/25 bg-night text-haze",
                state === "now" && "station-now border-sky bg-dusk text-ink",
                state === "ok" && "station-lit border-ember bg-ember text-void",
                state === "fail" && "border-alert bg-alert text-void",
                focus === s.id && state === "idle" && "border-sky text-ink",
              )}
            >
              <Icon className="h-5 w-5" aria-hidden="true" strokeWidth={state === "ok" ? 3 : 2} />
            </span>
            <span
              className={cn(
                "absolute whitespace-nowrap text-xs font-semibold",
                "top-full mt-1.5",
                state === "idle" ? "text-haze" : "text-ink",
              )}
            >
              {s.label}
            </span>
          </button>
        );
      })}
    </div>
  );
}
