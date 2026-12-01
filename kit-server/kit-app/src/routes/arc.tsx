import { createFileRoute } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { call, useLoad } from "../call.ts";
import { shortAddress } from "../core/format.ts";
import { Button, Card, Field, Notice, Rows, Shell } from "../ui.tsx";
import { Agents } from "./-agents.tsx";
import { Contracts } from "./-contracts.tsx";

export const Route = createFileRoute("/arc")({ component: Arc });

interface View {
  explorer: string;
  contracts: { name: string; address: string; use: string; how: "pays" | "reads" | "shown"; live: boolean | null }[];
  waiting: { title: string; what: string; needs: string }[];
}
type Agent = { ok: true; agent: string; owner: string; about: string; yours: boolean } | { ok: false; message: string };

const HOW: Record<string, string> = { pays: "The app pays through this", reads: "The app reads this", shown: "For reference" };

function Arc() {
  const { data, error } = useLoad<View>("arcView", {}, 600000);
  const [agent, setAgent] = useState("");
  const [found, setFound] = useState<Extract<Agent, { ok: true }> | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function look(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setProblem(null);
    setFound(null);
    try {
      const r = await call<Agent>("agentLookup", { agent });
      if (r.ok) setFound(r);
      else setProblem(r.message);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Shell>
      <h1 className="mb-2 font-display text-3xl font-semibold">More on Arc</h1>
      <p className="mb-5 text-sm text-mist">What Arc offers beyond paying and getting paid: ready-made contracts, AI agents, and what is still to come.</p>
      {error && <Notice tone="bad">{error}</Notice>}
      {!data && !error && <p className="text-mist">Reading from Arc…</p>}
      {data && (
        <div className="space-y-5">
          <Card title="Ready-made on Arc">
            <ul className="divide-y divide-border">
              {data.contracts.map((c) => (
                <li key={c.address} className="py-3 text-sm">
                  <div className="flex flex-wrap items-center gap-3">
                    <span className={`h-2.5 w-2.5 rounded-full ${c.live ? "bg-sky" : c.live === null ? "bg-ember" : "bg-alert"}`} aria-hidden />
                    <span className="flex-1 font-semibold">{c.name}</span>
                    <span className="rounded-full bg-dusk px-2.5 py-1 text-xs text-mist">{HOW[c.how]}</span>
                  </div>
                  <p className="mt-1 text-mist">{c.use}</p>
                  <p className="mt-1 text-xs text-haze">
                    {c.live ? "Found on Arc" : c.live === null ? "Could not be checked just now" : "Not found on Arc"} ·{" "}
                    <a className="text-sky underline" href={data.explorer.replace(/\/$/, "") + "/address/" + c.address} target="_blank" rel="noreferrer">
                      {shortAddress(c.address)}
                    </a>
                  </p>
                </li>
              ))}
            </ul>
          </Card>

          <Card title="Look up an AI agent">
            <p className="mb-3 text-sm text-mist">Before you deal with an AI agent, check that it is registered on Arc and who owns it. This only reads; nothing is sent.</p>
            <form onSubmit={look} className="flex flex-wrap items-end gap-3">
              <div className="min-w-40 flex-1">
                <Field id="agent" label="Agent number" inputMode="numeric" placeholder="12" value={agent} onChange={(e) => setAgent(e.target.value)} required />
              </div>
              <Button type="submit" disabled={busy}>
                {busy ? "Looking…" : "Look up"}
              </Button>
            </form>
            {problem && (
              <div className="mt-4">
                <Notice tone="warn">{problem}</Notice>
              </div>
            )}
            {found && (
              <div className="mt-4">
                <Rows
                  rows={[
                    ["Agent", "Number " + found.agent],
                    [
                      "Owned by",
                      <span className="font-mono">
                        {shortAddress(found.owner)}
                        {found.yours ? " (your wallet)" : ""}
                      </span>,
                    ],
                    ["Its description lives at", <span className="break-all">{found.about || "none given"}</span>],
                  ]}
                />
                <p className="mt-3 text-xs text-haze">Being registered shows who owns the agent. It does not show the agent is honest or good at its job.</p>
              </div>
            )}
          </Card>

          <Agents />

          <Contracts />

          <Card title="Not possible yet">
            <ul className="divide-y divide-border">
              {data.waiting.map((w) => (
                <li key={w.title} className="py-3 text-sm">
                  <p className="font-semibold">{w.title}</p>
                  <p className="mt-1 text-mist">{w.what}</p>
                  <p className="mt-1 text-xs text-haze">Waits for: {w.needs}</p>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      )}
    </Shell>
  );
}
