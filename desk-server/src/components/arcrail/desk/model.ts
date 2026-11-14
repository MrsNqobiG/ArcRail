/** Shapes the Desk reads from the server, and the pure helpers that fold a trace into what is drawn. */

export type StageId =
  "notice" | "screen" | "pin" | "funds" | "simulate" | "broadcast" | "include" | "corroborate";
export type StageLevel = "wait" | "run" | "ok" | "fail";

export interface Wallet {
  address: string;
  balance: string;
  funded?: boolean;
}

export interface Settlement {
  id: string;
  at: string;
  from: string;
  to: string;
  amount: string;
  txHash: string;
  blockNumber: string | null;
  status: string;
  gasUsed?: string | null;
  gasUsdc: string | null;
  paymentId: string | null;
  attached: boolean;
  explorerUrl: string;
  providers?: string[];
  corroborated?: boolean;
}

export interface TraceStep {
  at: string;
  level: "info" | "ok" | "fail";
  stage?: StageId;
  title: string;
  detail: string;
  facts?: Record<string, string>;
}

export interface Witness {
  provider: string;
  kind: string;
  ok: boolean;
  status?: string;
  blockNumber?: string;
  error?: string;
}

export interface Proof {
  hash: string;
  found: boolean;
  onChain: boolean;
  corroborated: boolean;
  verdict: string;
  status?: string;
  blockNumber?: string;
  from?: string;
  to?: string | null;
  value?: string;
  explorerUrl?: string;
  agreed: number;
  witnesses: Witness[];
  /** Set by the browser: true only when this desk signed the hash in this session or its log. */
  ours?: boolean;
}

export interface Status {
  error?: string;
  legal?: string;
  legalPoints?: string[];
  keyStore?: "disk" | "memory" | "env";
  faucet: string;
  explorer: string;
  rpc: string;
  chain: {
    chainId: number;
    chainIdOk: boolean;
    blockNumber: string;
    ageSeconds: number;
    baseFeeGwei: string | null;
    txCount: number;
  } | null;
  caps: { perTx: string; perHour: string; gasReserve: string; spentThisHour: string };
  desk: Wallet;
  receiver: Wallet;
  settlements: Settlement[];
  rules: string[];
}

export interface ProviderPulse {
  provider: string;
  ok: boolean;
  block?: string;
  ms: number;
  error?: string;
}

export interface Pulse {
  ok: boolean;
  block?: string;
  spread?: string;
  providers: ProviderPulse[];
}

export interface Preview {
  ok: boolean;
  code?: string;
  detail: string;
  wouldSign: false;
}

export interface DoneMsg {
  ok?: boolean;
  error?: string;
  code?: string;
  trace?: TraceStep[];
  settlement?: Settlement;
  replay?: boolean;
}

export interface StageView {
  level: StageLevel;
  /** Last title the server wrote for this stage. */
  title: string;
  /** Last detail the server wrote, or the static blurb while waiting. */
  detail: string;
  /** Timestamp of the first server step in this stage. */
  startedAt?: string;
  /** Timestamp of the latest server step in this stage. */
  updatedAt?: string;
}

export const STAGES: readonly { id: StageId; label: string; blurb: string; signed: boolean }[] = [
  {
    id: "notice",
    label: "Notice",
    blurb: "The server must receive the no-value confirmation before the key is touched.",
    signed: false,
  },
  {
    id: "screen",
    label: "Policy screen",
    blurb: "Own-wallet lock, empty calldata, caps and the static sanctions list.",
    signed: false,
  },
  {
    id: "pin",
    label: "Chain pin",
    blurb: "eth_chainId must be 5042002. Mainnet 5042 is never contacted.",
    signed: false,
  },
  {
    id: "funds",
    label: "Balance",
    blurb: "The sender’s live balance, read from Arc.",
    signed: false,
  },
  {
    id: "simulate",
    label: "Simulate",
    blurb: "eth_estimateGas and the worst-case fee. Still no signature.",
    signed: false,
  },
  {
    id: "broadcast",
    label: "Sign and broadcast",
    blurb: "One EIP-1559 native transfer with the chain id inside the signature.",
    signed: true,
  },
  {
    id: "include",
    label: "Inclusion",
    blurb: "The first receipt from the broadcasting node. One source is not settlement.",
    signed: true,
  },
  {
    id: "corroborate",
    label: "Second source",
    blurb: "A different operator, or the explorer, must return the same receipt.",
    signed: true,
  },
];

export const OPERATORS = ["circle", "drpc", "blockdaemon", "quicknode"] as const;

export function emptyStages(): Record<StageId, StageView> {
  return Object.fromEntries(
    STAGES.map((s) => [s.id, { level: "wait", title: s.label, detail: s.blurb }]),
  ) as Record<StageId, StageView>;
}

/** Fold one server step into the stage map. A failed stage stays failed; earlier running stages close as passed. */
export function applyStep(
  prev: Record<StageId, StageView>,
  step: TraceStep,
): Record<StageId, StageView> {
  const id: StageId = step.stage && STAGES.some((s) => s.id === step.stage) ? step.stage : "screen";
  const next = { ...prev };
  const idx = STAGES.findIndex((s) => s.id === id);
  for (const stage of STAGES.slice(0, idx)) {
    if (next[stage.id].level === "run") next[stage.id] = { ...next[stage.id], level: "ok" };
  }
  const cur = next[id];
  if (cur.level === "fail" && step.level !== "fail") return next;
  const stamped = { startedAt: cur.startedAt ?? step.at, updatedAt: step.at };
  if (step.level === "fail") {
    next[id] = { level: "fail", title: step.title, detail: step.detail, ...stamped };
    return next;
  }
  const level: StageLevel = step.level === "ok" || cur.level === "ok" ? "ok" : "run";
  next[id] = { level, title: step.title, detail: step.detail, ...stamped };
  return next;
}

export function stepKey(step: TraceStep): string {
  return `${step.at}|${step.title}|${step.detail}`;
}

/** Later facts win. Every value here was written by the server from something it observed. */
export function foldFacts(steps: readonly TraceStep[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const step of steps) if (step.facts) Object.assign(out, step.facts);
  return out;
}

export function short(value: string | null | undefined, head = 6, tail = 4): string {
  if (!value) return "—";
  if (value.length <= head + tail + 1) return value;
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}

export function clock(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

/** Milliseconds between two ISO stamps, formatted. Empty when either is missing. */
export function elapsed(from?: string, to?: string): string {
  if (!from || !to) return "";
  const ms = Date.parse(to) - Date.parse(from);
  if (!Number.isFinite(ms) || ms < 0) return "";
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** Reads the desk's NDJSON stream: one `step` line per server event, then one `done` line. */
export async function readNdjson(
  res: Response,
  onStep: (step: TraceStep) => void,
): Promise<DoneMsg> {
  const ctype = res.headers.get("content-type") ?? "";
  if (!res.body || (ctype.includes("application/json") && !ctype.includes("ndjson"))) {
    return (await res.json()) as DoneMsg;
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let doneMsg: DoneMsg | null = null;
  const take = (line: string) => {
    if (!line.trim()) return;
    let msg: { type?: string; step?: TraceStep };
    try {
      msg = JSON.parse(line) as { type?: string; step?: TraceStep };
    } catch {
      return; // a torn line is not an event
    }
    if (msg.type === "step" && msg.step) onStep(msg.step);
    if (msg.type === "done") doneMsg = msg as DoneMsg;
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop() ?? "";
    for (const line of lines) take(line);
  }
  if (buf.trim()) take(buf);
  return doneMsg ?? { ok: false, error: "The desk closed the stream without a result." };
}

/** The parts of the back end that take part in a transfer, as drawn on the map. */
export type NodeId = "browser" | "policy" | "signer" | "log" | "operator" | "witness" | "chain";
export type WireId = "browser-server" | "server-operators" | "operators-chain";

/** Which parts act at each stage, and one sentence on what they do. Mirrors treasury.server.ts. */
export const STAGE_FLOW: Record<
  StageId,
  { short: string; nodes: readonly NodeId[]; wires: readonly WireId[]; say: string }
> = {
  notice: {
    short: "Notice",
    nodes: ["browser", "policy"],
    wires: ["browser-server"],
    say: "Your browser sends the confirmation. Without it the server stops here.",
  },
  screen: {
    short: "Policy",
    nodes: ["policy"],
    wires: [],
    say: "The policy engine checks the destination lock, the caps and the sanctions list. No network, no key.",
  },
  pin: {
    short: "Chain",
    nodes: ["policy", "operator"],
    wires: ["server-operators"],
    say: "The server asks an operator which chain it is on. Anything but 5042002 stops here.",
  },
  funds: {
    short: "Balance",
    nodes: ["policy", "operator", "chain"],
    wires: ["server-operators", "operators-chain"],
    say: "The server reads the sender’s live balance from Arc.",
  },
  simulate: {
    short: "Simulate",
    nodes: ["policy", "operator"],
    wires: ["server-operators"],
    say: "The operator dry-runs the transfer and returns the gas. The worst-case fee is checked against a ceiling.",
  },
  broadcast: {
    short: "Sign",
    nodes: ["signer", "operator", "chain"],
    wires: ["server-operators", "operators-chain"],
    say: "The signer uses the key once, fixes the hash locally, and hands the signed transfer to the operator.",
  },
  include: {
    short: "Block",
    nodes: ["chain", "operator", "policy"],
    wires: ["operators-chain", "server-operators"],
    say: "Arc includes it in a block. The server compares the receipt, field by field, with what it signed.",
  },
  corroborate: {
    short: "Witness",
    nodes: ["witness", "chain", "log"],
    wires: ["operators-chain", "server-operators"],
    say: "A different operator must return the same receipt. Only then is it written to the log as settled.",
  },
};

/** The stage the server is on now, or the one that stopped the run, or the last one passed. */
export function currentStage(stages: Record<StageId, StageView>): StageId | null {
  const order = STAGES.map((s) => s.id);
  const failed = order.find((id) => stages[id].level === "fail");
  if (failed) return failed;
  const running = order.findLast((id) => stages[id].level === "run");
  if (running) return running;
  return order.findLast((id) => stages[id].level === "ok") ?? null;
}
