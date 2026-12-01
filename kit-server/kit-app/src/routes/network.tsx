import { createFileRoute } from "@tanstack/react-router";
import { useLoad } from "../call.ts";
import { Card, Notice, Shell } from "../ui.tsx";

export const Route = createFileRoute("/network")({ component: Network });

interface View {
  chainId: number;
  name: string;
  explorer: string;
  wallet: string | null;
  ownNode: string | null;
  nodes: { url: string; ok: boolean; block: number | null; ageSec: number | null; gasGwei: number | null; ms: number }[];
}

function Network() {
  const { data, error } = useLoad<View>("networkView", {}, 10000);
  const up = data?.nodes.filter((n) => n.ok) ?? [];
  return (
    <Shell>
      <h1 className="mb-2 font-display text-3xl font-semibold">Network</h1>
      <p className="mb-5 text-sm text-mist">Which Arc operators this app reads from, and whether they are answering. The app does not run a node itself.</p>
      {error && <Notice tone="bad">{error}</Notice>}
      {!data && !error && <p className="text-mist">Asking the network…</p>}
      {data && (
        <div className="space-y-5">
          <section className="rounded-panel border border-border bg-night p-6">
            <p className="text-sm text-mist">
              {data.name} · chain {data.chainId}
            </p>
            <p className="mt-1 font-display text-4xl font-semibold tracking-tight">{up.length === 0 ? "Not reachable" : up.length === data.nodes.length ? "All answering" : `${up.length} of ${data.nodes.length} answering`}</p>
            {up[0] && (
              <p className="mt-2 text-sm text-mist">
                Latest block {up[0].block} · price per unit of work now {up[0].gasGwei?.toFixed(1)} (fees rise and fall with this)
              </p>
            )}
          </section>
          <Card title="Operators">
            <ul className="divide-y divide-border text-sm">
              {data.nodes.map((n) => (
                <li key={n.url} className="flex flex-wrap items-center gap-3 py-3">
                  <span className={`h-2.5 w-2.5 rounded-full ${n.ok ? "bg-sky" : "bg-alert"}`} aria-hidden />
                  <span className="min-w-0 flex-1 truncate font-mono">{new URL(n.url).host}</span>
                  <span className="text-haze">{n.ok ? `block ${n.block}, ${n.ageSec}s old, answered in ${n.ms} ms` : "no answer"}</span>
                </li>
              ))}
            </ul>
          </Card>
          <Card title="Your own node">
            <p className="text-sm text-mist">
              {data.ownNode
                ? "The app reads from your own node first (" + new URL(data.ownNode).host + ") and falls back to the public operators if it does not answer."
                : "Not set. If you run an Arc node or rent one from a provider, the owner adds its https address to the app's settings file as KIT_ARC_NODE, and the app reads from it first."}
            </p>
            <p className="mt-2 text-xs text-haze">
              Guide:{" "}
              <a className="text-sky underline" href="https://docs.arc.io" target="_blank" rel="noreferrer">
                docs.arc.io
              </a>
            </p>
          </Card>
          <Card title="Coming to Arc, not here yet">
            <p className="text-sm text-mist">Private transfers are not live on Arc. Nothing in this app pretends otherwise; amounts and references are kept in one place so they can be switched on when Arc ships them.</p>
          </Card>
          <p className="text-xs text-haze">
            Explorer:{" "}
            <a className="text-sky underline" href={data.explorer} target="_blank" rel="noreferrer">
              {data.explorer}
            </a>
          </p>
        </div>
      )}
    </Shell>
  );
}
