/** Live step progress for a money action. Pure, and browser-safe. Steps only move forward. */

export type StepState = "waiting" | "doing" | "done" | "failed";
export interface Step {
  key: string;
  label: string;
  state: StepState;
}
export interface Progress {
  steps: Step[];
}

export function startProgress(steps: readonly (readonly [key: string, label: string])[]): Progress {
  return { steps: steps.map(([key, label]) => ({ key, label, state: "waiting" as const })) };
}

/** Moves one step. Earlier steps become done. Nothing moves after a failure, and nothing goes backwards. */
export function mark(p: Progress, key: string, state: Exclude<StepState, "waiting">): Progress {
  const at = p.steps.findIndex((s) => s.key === key);
  if (at < 0 || p.steps.some((s) => s.state === "failed")) return p;
  const current = p.steps[at]!.state;
  if (current === "done" || (current === "doing" && state === "doing")) return p;
  if (p.steps.slice(at + 1).some((s) => s.state !== "waiting")) return p;
  return {
    steps: p.steps.map((s, i) => (i < at ? { ...s, state: "done" as const } : i === at ? { ...s, state } : s)),
  };
}

/**
 * Maps a kit event name to a step. Only the name is read: an event's contents never reach the screen.
 * The kit sends events for shared-balance and bridge actions; it has none for swap or send.
 */
export function stepFromEvent(name: string): { key: string; state: Exclude<StepState, "waiting"> } | null {
  const m = /^unifiedBalance\.gateway\.deposit\.(started|succeeded|failed)$/.exec(name);
  if (m) return { key: "send", state: m[1] === "started" ? "doing" : m[1] === "succeeded" ? "done" : "failed" };
  // A step event from a payment or a bridge means that step finished. "*" means: whichever step was in progress.
  if (name === "unifiedBalance.gateway.spend.failed") return { key: "*", state: "failed" };
  // Vault and loan steps report each state: the engine sends "<event>:pending|success|error".
  const staged = /^((?:earn|borrow)\.[\w.]+):(\w+)$/.exec(name);
  if (staged) {
    const stagedKey = STAGED_STEPS[staged[1]!];
    const state = staged[2] === "pending" ? "doing" : staged[2] === "success" ? "done" : staged[2] === "error" ? "failed" : null;
    return stagedKey && state ? { key: stagedKey, state } : null;
  }
  // The kit also sends a step's event when that step failed; the engine marks those names with ":error".
  const failed = name.endsWith(":error");
  const key = EVENT_STEPS[failed ? name.slice(0, -":error".length) : name];
  return key ? { key, state: failed ? "failed" : "done" } : null;
}

const STAGED_STEPS: Record<string, string> = {
  "earn.approve": "approve",
  "earn.deposit.execute": "send",
  "earn.withdraw.execute": "send",
  "borrow.approve": "approve",
  "borrow.setAuthorization": "approve",
  "borrow.execute": "send",
};

const EVENT_STEPS: Record<string, string> = {
  "unifiedBalance.gateway.spend.step.buildBurnIntents": "prepare",
  "unifiedBalance.gateway.spend.step.signBurnIntents": "sign",
  "unifiedBalance.gateway.spend.step.fetchAttestation": "attest",
  "unifiedBalance.gateway.spend.step.mint": "arrive",
  "bridge.approve": "approve",
  "bridge.burn": "burn",
  "bridge.fetchAttestation": "attest",
  "bridge.mint": "arrive",
};

/** Marks a step done and starts the one after it. */
export function completeStep(p: Progress, key: string): Progress {
  const done = mark(p, key, "done");
  const next = done.steps[done.steps.findIndex((s) => s.key === key) + 1];
  return next && done !== p ? mark(done, next.key, "doing") : done;
}

/** Fails the step in progress, or the first one still waiting when none is. */
export function failCurrent(p: Progress): Progress {
  const current = p.steps.find((s) => s.state === "doing") ?? p.steps.find((s) => s.state === "waiting");
  return current ? mark(p, current.key, "failed") : p;
}
