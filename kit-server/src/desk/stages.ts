/**
 * What the screen knows about a run. Pure: every state here is folded from steps the
 * server reported. Nothing is animated ahead of the server.
 */
import type { SendResult, SentRecord, TraceStep } from "@/lib/arcrail/treasury.server";
import type { ProviderPulse } from "@/lib/arcrail/rpc";

export type { SendResult, TraceStep, ProviderPulse };
export type { TreasuryStatus } from "@/lib/arcrail/treasury.server";
export type { Check, Verdict, Attestation } from "@/lib/arcrail/proof";
/** What the screen reads from a transfer, from a run result or the status list alike. */
export type Settlement = Omit<SentRecord, "raw" | "circle">;
export type StageId = TraceStep["stage"];

/** Where the work happens. The rail is drawn through these lanes. */
export const LANES = ["You", "Desk server", "Operators", "Arc chain"] as const;

export interface StageMeta {
  id: StageId;
  label: string;
  lane: 0 | 1 | 2 | 3;
  /** One plain sentence: who does what. */
  say: string;
}

export const STAGE_META: readonly StageMeta[] = [
  { id: "notice", label: "Confirm", lane: 0, say: "You confirm these are valueless test tokens." },
  {
    id: "policy",
    label: "Rules",
    lane: 1,
    say: "The desk checks its own rules, and this hour's spending on chain. No signature.",
  },
  { id: "chain", label: "Network", lane: 2, say: "An operator proves it is Arc testnet." },
  { id: "balance", label: "Balance", lane: 3, say: "The sender's balance is read from the chain." },
  {
    id: "simulate",
    label: "Dry run",
    lane: 2,
    say: "An operator rehearses the transfer and prices the gas.",
  },
  {
    id: "sign",
    label: "Sign",
    lane: 1,
    say: "The key is used once. The bytes are sealed in the journal, then sent to every operator.",
  },
  { id: "block", label: "Block", lane: 3, say: "Arc places the transfer in a block." },
  {
    id: "proof",
    label: "Proof",
    lane: 1,
    say: "The desk recomputes the block itself. Two operators must name the same block.",
  },
];

/** The Sign stage when Circle wallets sign: Circle holds the key and broadcasts. */
export const CIRCLE_SIGN_SAY =
  "Circle signs from the desk's Circle wallet and broadcasts. The request and its idempotency key are sealed in the journal first, so a retry never pays twice.";

/** The sentence for a stage, for the signer that is active. */
export function stageSay(meta: StageMeta, signer: "circle" | "local" | "none" | undefined): string {
  return meta.id === "sign" && signer === "circle" ? CIRCLE_SIGN_SAY : meta.say;
}

export type StageState = "idle" | "now" | "ok" | "fail";

const order = STAGE_META.map((s) => s.id);

/** Fold the server's steps into one state per stage. `busy` means the run has not ended. */
export function stageStates(
  steps: readonly TraceStep[],
  busy: boolean,
): Record<StageId, StageState> {
  const out = Object.fromEntries(order.map((id) => [id, "idle"])) as Record<StageId, StageState>;
  for (const step of steps) {
    if (step.level === "fail") out[step.stage] = "fail";
    else if (step.level === "ok" && out[step.stage] !== "fail") out[step.stage] = "ok";
  }
  if (!busy) return out;
  const last = steps.at(-1);
  if (!last) {
    out.notice = "now";
    return out;
  }
  const at = order.indexOf(last.stage);
  // The server reports a stage when it finishes it, so the work is now one stage on.
  // Proof reports each check as it goes and only ends with the run.
  const working = last.level === "ok" && last.stage !== "proof" ? Math.min(at + 1, 7) : at;
  out[order[working]!] = "now";
  for (let i = 0; i < working; i++) if (out[order[i]!] === "idle") out[order[i]!] = "ok";
  return out;
}

/** The stage the eye should be on: the one in progress, else the failure, else the furthest reached. */
export function focusStage(states: Record<StageId, StageState>): StageId | null {
  const find = (want: StageState) => order.find((id) => states[id] === want);
  return find("now") ?? find("fail") ?? order.findLast((id) => states[id] === "ok") ?? null;
}

/** The server's own latest words for a stage. */
export function lastSaid(steps: readonly TraceStep[], stage: StageId): TraceStep | undefined {
  return steps.findLast((s) => s.stage === stage);
}

export function short(value: string | null | undefined, lead = 6, tail = 4): string {
  if (!value) return "—";
  return value.length <= lead + tail + 1 ? value : `${value.slice(0, lead)}…${value.slice(-tail)}`;
}

/** Read newline-delimited JSON from a streamed response, tolerating rows split across chunks. */
export async function readNdjson(res: Response, onRow: (row: unknown) => void): Promise<void> {
  const reader = res.body?.getReader();
  if (!reader) return;
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    buffer += decoder.decode(value, { stream: !done });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        onRow(JSON.parse(line));
      } catch {
        /* a torn row is dropped; the job endpoint has the full list */
      }
    }
    if (done) return;
  }
}
