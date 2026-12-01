import { createFileRoute } from "@tanstack/react-router";
import { ACTIONS } from "../server/actions.ts";
import { sameOrigin } from "../shared/desk.ts";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

/**
 * In the cloud the server listens on loopback behind the key gate, which is then the only way in
 * (set in the Dockerfile). Everywhere else the app answers on this machine only.
 */
const BEHIND_GATE = process.env.ARC_BEHIND_GATE === "1";

/** One JSON door for the screens. Local machine (or the key gate) only, same origin only. */
async function handle({ request, params }: { request: Request; params: { _splat?: string } }) {
  const host = new URL(request.url).hostname;
  if (!BEHIND_GATE && host !== "127.0.0.1" && host !== "localhost") return json({ error: "This app only answers on this machine." }, 403);
  if (!sameOrigin(request)) return json({ error: "Request refused." }, 403);
  const action = ACTIONS[(params._splat ?? "") as keyof typeof ACTIONS];
  if (!action) return json({ error: "Unknown action." }, 404);
  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    return json(await action(body));
  } catch (e) {
    return json({ error: e instanceof Error ? e.message.slice(0, 300) : "Something went wrong." }, 400);
  }
}

export const Route = createFileRoute("/api/$")({ server: { handlers: { POST: handle } } });
