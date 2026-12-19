import { formatUsdc } from "./policy.ts";
import { healthyRpc, pulseWitnesses } from "./rpc.ts";
import { logDetail, plainError } from "./plainerror.ts";
import { VIEW_ONLY } from "./keystore.server.ts";
import { sameOrigin } from "./origin.ts";
import { indexSource, quoteSource } from "./source.server.ts";
import {
  evidenceFor,
  readJob,
  sendTestnet,
  sweepReceiver,
  treasuryStatus,
  verifyHash,
  type SendResult,
  type TraceStep,
} from "./treasury.server.ts";

const HEADERS = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
} as const;

function json(body: unknown, status = 200, extra?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...HEADERS, ...extra },
  });
}

function fail(e: unknown): Response {
  const err = e as Error & { statusCode?: number };
  const code = typeof err.statusCode === "number" ? err.statusCode : 500;
  logDetail("api", e);
  const message = plainError(e, "failed").slice(0, 400);
  return json({ error: message }, code >= 400 && code < 600 ? code : 500);
}

async function readBody(req: Request): Promise<Record<string, unknown>> {
  const text = await req.text();
  if (text.length > 8_000) {
    throw Object.assign(new Error("Request is too large."), { statusCode: 413 });
  }
  if (!text.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    throw Object.assign(new Error("Request was not JSON."), { statusCode: 400 });
  }
}

/**
 * Browsers attach Origin (and Sec-Fetch-Site) to every cross-site POST, so a page on another
 * site cannot drive this desk. A request with neither header is a local tool such as curl.
 */
/** Untrusted JSON: keep a field only when it is a string of sane length. */
function str(value: unknown, max = 120): string | undefined {
  return typeof value === "string" && value.length <= max ? value : undefined;
}

/** One JSON line per server step, as it happens, then the result. */
function stream(run: (onStep: (step: TraceStep) => void) => Promise<SendResult>): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      let open = true;
      const push = (row: unknown) => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(row)}\n`));
        } catch {
          open = false;
        }
      };
      try {
        const result = await run((step) => push({ type: "step", step }));
        push({ type: "done", result });
      } catch (e) {
        push({ type: "done", result: { ok: false, error: String(e).slice(0, 200), trace: [] } });
      }
      try {
        controller.close();
      } catch {
        /* the reader left; the transfer finished anyway */
      }
    },
  });
  return new Response(body, {
    headers: {
      "content-type": "application/x-ndjson; charset=utf-8",
      "x-accel-buffering": "no",
      ...HEADERS,
    },
  });
}

/** A recent plain transfer by someone else, so the verifier can be tried before funding. */
async function sampleHash(): Promise<{ hash: string; amount: string } | null> {
  const { client } = await healthyRpc();
  const latest = await client.getBlockNumber();
  for (let back = 0n; back < 30n; back += 6n) {
    const blocks = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        client.getBlock({ blockNumber: latest - back - BigInt(i), includeTransactions: true }),
      ),
    );
    for (const block of blocks) {
      const plain = block.transactions.find((tx) => tx.value > 0n && tx.input === "0x");
      if (plain) return { hash: plain.hash, amount: formatUsdc(plain.value) };
    }
    const any = blocks.find((b) => b.transactions.length > 0)?.transactions[0];
    if (any && back >= 24n) return { hash: any.hash, amount: formatUsdc(any.value) };
  }
  return null;
}

export async function handleArcApi(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const route = url.pathname.split("/").filter(Boolean).slice(1);
  const method = request.method.toUpperCase();
  const at = (...path: string[]) =>
    route.length === path.length && path.every((p, i) => p === "*" || p === route[i]);

  try {
    if (method === "GET") {
      if (at("status")) return json(await treasuryStatus(url.searchParams.get("fresh") === "1"));
      if (at("pulse")) return json({ operators: await pulseWitnesses() });
      if (at("source")) {
        const q = url.searchParams;
        if (!q.get("fn") && !q.get("file")) {
          const ix = indexSource(q.get("part") ?? "");
          return ix.ok ? json(ix.index) : json({ error: ix.error }, ix.status);
        }
        const r = quoteSource(q.get("part") ?? "", q.get("fn"), q.get("file"));
        return r.ok ? json(r.quote) : json({ error: r.error }, r.status);
      }
      if (at("jobs", "*")) {
        const job = readJob(decodeURIComponent(route[1]!));
        return json({ steps: job?.steps ?? [], result: job?.result ?? null });
      }
      if (at("verify", "*")) return json(await verifyHash(route[1]!));
      if (at("sample")) {
        const sample = await sampleHash();
        return sample ? json(sample) : json({ error: "No recent transaction found." }, 404);
      }
      if (at("evidence", "*")) {
        const evidence = await evidenceFor(route[1]!);
        if (!evidence) return json({ error: "No evidence for this hash." }, 404);
        return json(evidence, 200, {
          "content-disposition": `attachment; filename="arcrail-evidence-${route[1]!.slice(0, 12)}.json"`,
        });
      }
      return json({ error: "Not found." }, 404);
    }
    if (method !== "POST") return json({ error: "Method not allowed." }, 405);
    if (!sameOrigin(request)) return json({ error: "Cross-origin requests are refused." }, 403);
    if (VIEW_ONLY) {
      return json(
        { ok: false, error: "This is a view-only copy. Signing is off: it holds no keys." },
        403,
      );
    }

    const raw = await readBody(request);
    if (raw.from !== undefined && raw.from !== "desk" && raw.from !== "receiver") {
      return json({ ok: false, error: "Sender must be the desk or the receiver." }, 422);
    }
    if (raw.to !== undefined) {
      return json({ ok: false, error: "The destination is fixed. It cannot be supplied." }, 422);
    }
    const input = {
      amount: str(raw.amount, 40),
      requestId: str(raw.requestId, 80),
      from: raw.from as "desk" | "receiver" | undefined,
      ack: raw.ack === true,
    };
    if (at("send")) return stream((onStep) => sendTestnet(input, onStep));
    if (at("sweep")) return stream((onStep) => sweepReceiver(input.requestId, input.ack, onStep));
    return json({ error: "Not found." }, 404);
  } catch (e) {
    return fail(e);
  }
}
