import {
  applyEvent,
  createPayment,
  fmt,
  resetDemo,
  runRecon,
  actOnCase,
  type EventType,
} from "./engine.ts";
import { db, serialized } from "./memory.ts";
import { probeChain, pulseChain, sampleNativeTransfer } from "./chain.server.ts";
import { ARC_EXPLORER } from "./arc-chain.ts";
import {
  previewSend,
  sendTestnet,
  sweepReceiver,
  treasuryStatus,
  readJob,
  type SendResult,
  type TraceStep,
} from "./treasury.server.ts";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

function fail(e: unknown): Response {
  const err = e as Error & { statusCode?: number };
  const code = typeof err.statusCode === "number" ? err.statusCode : 500;
  const message = (err.message || "failed")
    .replace(/0x[0-9a-fA-F]{64}\b/g, "0x[redacted]")
    .slice(0, 400);
  return json({ error: message }, code >= 400 && code < 600 ? code : 500);
}

async function readBody(req: Request): Promise<unknown> {
  const claimed = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(claimed) && claimed > 8_000) {
    throw Object.assign(new Error("Request is too large."), { statusCode: 413 });
  }
  const text = await req.text();
  if (text.length > 8_000)
    throw Object.assign(new Error("Request is too large."), { statusCode: 413 });
  if (!text.trim()) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw Object.assign(new Error("Request was not JSON."), { statusCode: 400 });
  }
}

type Idem = { digest: string; paymentId: string };
const idempotency = new Map<string, Idem>();

function explorerFor(live: unknown, txHash: unknown): string | null {
  if (
    live === true &&
    typeof txHash === "string" &&
    txHash.startsWith("0x") &&
    txHash.length === 66
  ) {
    return `${ARC_EXPLORER}/tx/${txHash}`;
  }
  return null;
}
function digestOf(body: {
  payIn?: string;
  payout?: string;
  amount?: string;
  beneficiaryRef?: string;
  fee?: string;
}): string {
  return JSON.stringify({
    payIn: body.payIn,
    payout: body.payout,
    amount: body.amount,
    beneficiaryRef: body.beneficiaryRef,
    fee: body.fee ?? "0.25",
  });
}

async function paymentsGet(): Promise<Response> {
  const payments = await db.payment.findMany({ orderBy: { createdAt: "desc" } });
  const rail = await db.railState.findUnique({ where: { id: "rail" } });
  return json({
    paused: Boolean(rail?.paused),
    pausedReason: (rail?.pausedReason as string | null) ?? null,
    broadcasts: false,
    payments: payments.map((p) => ({
      id: p.id,
      payIn: p.payIn,
      payout: p.payout,
      amount: p.amountMinor,
      amountText: fmt(Number(p.amountMinor)),
      fee: p.feeMinor,
      status: p.status,
      stage: p.stage,
      reason: p.reason,
      dfnsState: p.dfnsState,
      txHash: p.txHash,
      live: p.live === true,
      explorerUrl: explorerFor(p.live, p.txHash),
      beneficiaryRef: p.beneficiaryRef,
      createdAt: p.createdAt,
    })),
  });
}

async function paymentsPost(req: Request): Promise<Response> {
  const body = (await readBody(req)) as {
    payIn: string;
    payout: string;
    amount: string;
    fee?: string;
    beneficiaryRef: string;
  };
  const key = req.headers.get("idempotency-key") ?? `auto-${Date.now()}`;
  const digest = digestOf(body);
  const existing = idempotency.get(key);
  if (existing) {
    if (existing.digest === digest) {
      return json({
        replay: true,
        id: existing.paymentId,
        paymentId: existing.paymentId,
        note: "200 replay: same key, same request — no second reservation",
      });
    }
    return json(
      { error: "409 KEY_CONFLICT: same Idempotency-Key with a different request body" },
      409,
    );
  }
  const r = await createPayment(body);
  idempotency.set(key, { digest, paymentId: r.id });
  if (idempotency.size > 200) {
    const oldest = idempotency.keys().next().value;
    if (oldest) idempotency.delete(oldest);
  }
  return json({ ...r, idempotencyKey: key, broadcasts: false }, 201);
}

async function paymentGet(id: string): Promise<Response> {
  const p = await db.payment.findUnique({ where: { id } });
  if (!p) return json({ error: "404 NOT_FOUND (existence is not disclosed)" }, 404);
  const entries = await db.ledgerEntry.findMany({
    where: { paymentId: id },
    orderBy: { createdAt: "asc" },
  });
  const hist = await db.historyEvent.findMany({
    where: { paymentId: id, eventId: { startsWith: `hist:${id}:` } },
    orderBy: { createdAt: "asc" },
  });
  const cases = await db.opsCase.findMany({
    where: { paymentId: id },
    orderBy: { createdAt: "asc" },
  });
  const txHash = (p.txHash as string | null) ?? null;
  return json({
    id: p.id,
    payIn: p.payIn,
    payout: p.payout,
    amount: p.amountMinor,
    amountText: fmt(Number(p.amountMinor)),
    feeText: fmt(Number(p.feeMinor)),
    gas: p.gasMinor,
    status: p.status,
    stage: p.stage,
    reason: p.reason,
    dfnsState: p.dfnsState,
    externalRef: p.externalRef,
    txHash,
    live: p.live === true,
    submitMarker: p.submitMarker,
    beneficiaryRef: p.beneficiaryRef,
    payerAccount: p.payerAccount,
    legs: p.legs,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    broadcasts: p.live === true,
    explorerUrl: explorerFor(p.live, txHash),
    chainNote: !txHash
      ? null
      : p.live === true
        ? "Included on Arc testnet. The journal moved to SETTLED only after a receipt was read back and a second provider agreed."
        : "Rehearsal hash only. It was not submitted to Arc. Use Testnet settle to broadcast, or the chain probe to show this hash is absent.",
    postings: entries.map((e) => ({ ...e, amountText: fmt(Number(e.amountMinor)) })),
    history: hist.map((h) => ({
      eventId: h.eventId,
      body: JSON.parse(String(h.body)),
      createdAt: h.createdAt,
    })),
    cases,
  });
}

async function journalGet(): Promise<Response> {
  const entries = await db.ledgerEntry.findMany({ orderBy: { createdAt: "asc" } });
  const balances = new Map<string, number>();
  for (const e of entries) {
    const amt = Number(e.amountMinor);
    const dr = String(e.debitAccount);
    const cr = String(e.creditAccount);
    balances.set(dr, (balances.get(dr) ?? 0) + amt);
    balances.set(cr, (balances.get(cr) ?? 0) - amt);
  }
  const totalDr = entries.reduce((s, e) => s + Number(e.amountMinor), 0);
  const totalCr = totalDr;
  return json({
    entries: entries.map((e) => ({ ...e, amountText: fmt(Number(e.amountMinor)) })),
    balances: [...balances.entries()]
      .map(([account, minor]) => ({ account, minor, text: fmt(minor) }))
      .sort((a, b) => a.account.localeCompare(b.account)),
    conservation: {
      totalDr,
      totalCr,
      balanced: totalDr === totalCr,
      note: "For every business event, debits equal credits",
    },
  });
}

async function metaGet(): Promise<Response> {
  const rail = await db.railState.findUnique({ where: { id: "rail" } });
  const openCases = await db.opsCase.count({ where: { status: "OPEN" } });
  const settled = await db.payment.count({ where: { status: "SETTLED" } });
  return json({
    payments: await db.payment.count(),
    entries: await db.ledgerEntry.count(),
    cases: await db.opsCase.count(),
    audit: await db.auditEntry.count(),
    history: await db.historyEvent.count(),
    openCases,
    settled,
    paused: Boolean(rail?.paused),
    pausedReason: (rail?.pausedReason as string | null) ?? null,
    broadcasts: false,
    treasuryBroadcasts: true,
    chainId: 5042002,
    mainnet: "disabled",
  });
}

async function casesGet(): Promise<Response> {
  const cases = await db.opsCase.findMany({ orderBy: { createdAt: "desc" } });
  const audit = await db.auditEntry.findMany({ orderBy: { seq: "desc" }, take: 60 });
  return json({
    cases: cases.map((c) => ({
      id: c.id,
      kind: c.kind,
      reason: c.reason,
      paymentId: c.paymentId,
      status: c.status,
      options: c.options,
      closedAt: c.closedAt,
      closedBy: c.closedBy,
      decision: c.decision,
      createdAt: c.createdAt,
    })),
    audit,
  });
}

async function reconGet(): Promise<Response> {
  const rail = await db.railState.findUnique({ where: { id: "rail" } });
  const r = await runRecon("run");
  return json({
    ...r,
    paused: Boolean(rail?.paused),
    pausedReason: (rail?.pausedReason as string | null) ?? null,
  });
}

function streamSettlement(
  run: (onStep: (step: TraceStep) => void) => Promise<SendResult>,
): Response {
  const encoder = new TextEncoder();
  let closed = false;
  const stream = new ReadableStream({
    async start(controller) {
      const push = (obj: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(obj)}\n`));
        } catch {
          closed = true;
        }
      };
      try {
        const result = await run((step) => push({ type: "step", step }));
        push({ type: "done", ...result });
      } catch (e) {
        push({
          type: "done",
          ok: false,
          error: e instanceof Error ? e.message : "failed",
          trace: [],
        });
      } finally {
        closed = true;
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      }
    },
    cancel() {
      closed = true;
    },
  });
  return new Response(stream, {
    headers: {
      "content-type": "application/x-ndjson; charset=utf-8",
      "cache-control": "no-store",
      "x-accel-buffering": "no",
    },
  });
}

/**
 * Browsers attach Origin (and Sec-Fetch-Site) to every cross-site POST, so a page on another
 * site cannot drive this desk. A request with neither header is a local tool such as curl.
 */
function sameOrigin(request: Request): boolean {
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return false;
  const origin = request.headers.get("origin");
  if (!origin) return true;
  try {
    return origin === new URL(request.url).origin;
  } catch {
    return false;
  }
}

/** Untrusted JSON: keep a field only when it is a string of sane length. */
function str(value: unknown, max = 120): string | undefined {
  return typeof value === "string" && value.length <= max ? value : undefined;
}

function sender(value: unknown): "desk" | "receiver" | undefined | null {
  if (value === undefined || value === null) return undefined;
  return value === "desk" || value === "receiver" ? value : null;
}

export async function handleArcApi(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const parts = url.pathname.split("/").filter(Boolean); // api / ...
  const method = request.method.toUpperCase();
  const route = parts.slice(1); // drop "api"

  try {
    if (method !== "GET" && method !== "HEAD" && !sameOrigin(request)) {
      return json({ ok: false, error: "Cross-origin requests are refused." }, 403);
    }
    if (route[0] === "treasury" && route[1] === "jobs" && route[2] && method === "GET") {
      const id = decodeURIComponent(route[2]);
      const job = readJob(id);
      if (!job) return json({ id, steps: [], pending: true });
      return json({
        id: job.id,
        steps: job.steps,
        result: job.result ?? null,
        pending: !job.result,
        updated: job.updated,
      });
    }
    if (route[0] === "treasury" && route.length === 1 && method === "GET") {
      return json(await treasuryStatus(url.searchParams.get("fresh") === "1"));
    }
    if (route[0] === "treasury" && route[1] === "preview" && method === "POST") {
      const raw = (await readBody(request)) as Record<string, unknown>;
      const from = sender(raw.from);
      if (from === null) {
        return json(
          { ok: false, wouldSign: false, detail: "Sender must be the desk or the receiver." },
          422,
        );
      }
      return json(await previewSend({ to: str(raw.to), amount: str(raw.amount, 40), from }));
    }
    if (route[0] === "treasury" && route[1] === "send" && method === "POST") {
      const raw = (await readBody(request)) as Record<string, unknown>;
      const from = sender(raw.from);
      if (from === null) {
        return json({ ok: false, error: "Sender must be the desk or the receiver." }, 422);
      }
      const body = {
        to: str(raw.to),
        amount: str(raw.amount, 40),
        paymentId: str(raw.paymentId) ?? null,
        requestId: str(raw.requestId, 80),
        from,
        ack: raw.ack === true,
      };
      const wantsStream =
        url.searchParams.get("stream") === "1" ||
        (request.headers.get("accept") ?? "").includes("application/x-ndjson");
      if (wantsStream) return streamSettlement((onStep) => sendTestnet(body, onStep));
      const result = await sendTestnet(body);
      return json(result, result.ok ? 200 : 422);
    }
    if (route[0] === "treasury" && route[1] === "sweep" && method === "POST") {
      const raw = (await readBody(request)) as Record<string, unknown>;
      const body = { requestId: str(raw.requestId, 80), ack: raw.ack === true };
      const wantsStream =
        url.searchParams.get("stream") === "1" ||
        (request.headers.get("accept") ?? "").includes("application/x-ndjson");
      if (wantsStream) {
        return streamSettlement((onStep) =>
          sweepReceiver(body.requestId, body.ack === true, onStep),
        );
      }
      const result = await sweepReceiver(body.requestId, body.ack === true);
      return json(result, result.ok ? 200 : 422);
    }
    if (route[0] === "chain" && method === "GET") {
      if (url.searchParams.get("pulse") === "1") {
        return json(await pulseChain());
      }
      if (url.searchParams.get("sample") === "1") {
        const sample = await sampleNativeTransfer();
        if (!sample) return json({ error: "No transaction in the last forty blocks." }, 404);
        const proof = await probeChain(sample.hash);
        return json({ sample, ...proof });
      }
      return json(await probeChain(url.searchParams.get("tx")));
    }
    if (route[0] === "meta" && method === "GET") return metaGet();
    if (route[0] === "meta" && method === "POST") {
      const body = (await readBody(request).catch(() => ({}))) as { action?: string };
      if (body.action === "reset") {
        await serialized(async () => {
          idempotency.clear();
          await resetDemo();
        });
        return json({ reset: true });
      }
      return json({ error: "unknown action" }, 400);
    }
    if (route[0] === "reset" && method === "POST") {
      await serialized(async () => {
        idempotency.clear();
        await resetDemo();
      });
      return json({ reset: true });
    }
    if (route[0] === "journal" && method === "GET") return journalGet();
    if (route[0] === "payments" && route.length === 1 && method === "GET") return paymentsGet();
    if (route[0] === "payments" && route.length === 1 && method === "POST") {
      return serialized(() => paymentsPost(request));
    }
    if (route[0] === "payments" && route.length === 2 && method === "GET") {
      return paymentGet(decodeURIComponent(route[1]!));
    }
    if (route[0] === "payments" && route[2] === "events" && method === "POST") {
      const id = decodeURIComponent(route[1]!);
      const body = (await readBody(request)) as { type: EventType };
      const r = await serialized(() => applyEvent(id, body.type));
      return json({ ...r, broadcasts: false });
    }
    if (route[0] === "cases" && method === "GET") return casesGet();
    if (route[0] === "cases" && method === "POST") {
      const body = (await readBody(request)) as {
        caseId: string;
        action: string;
        approver1: string;
        approver2?: string;
        proofId?: string;
        consentDigest?: string;
      };
      const r = await serialized(() => actOnCase(body));
      return json(r);
    }
    if (route[0] === "recon" && method === "GET") return reconGet();
    if (route[0] === "recon" && method === "POST") {
      const body = (await readBody(request)) as {
        mode: "run" | "inject-drift" | "unpause";
        approver1?: string;
        approver2?: string;
      };
      const r = await serialized(() =>
        runRecon(body.mode, { a1: body.approver1, a2: body.approver2 }),
      );
      return json(r);
    }
    return json({ error: "404 NOT_FOUND" }, 404);
  } catch (e) {
    return fail(e);
  }
}
