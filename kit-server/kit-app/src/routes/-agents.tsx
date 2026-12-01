/** Your AI agent and its jobs, shown on the "More on Arc" screen. */
import { useState, type FormEvent } from "react";
import { call, useLoad, useMoneyAction } from "../call.ts";
import { shortAddress, showUsdc } from "../core/format.ts";
import type { MoneyAction } from "../core/state.ts";
import { Button, Card, Field, Notice, Pill, Steps } from "../ui.tsx";

interface Job {
  jobId: string;
  known: boolean;
  description?: string;
  budgetWei?: string;
  status?: string;
  next?: "budget" | "fund" | "submit" | "complete" | null;
  agent?: string;
}
interface View {
  address: string | null;
  walletProblem: string | null;
  agentWallet: string | null;
  agentId: string | null;
  jobs: Job[];
}
type Result = { ok: true; action: MoneyAction } | { ok: false; message: string };

const STATUS: Record<string, string> = { open: "Waiting", funded: "Pay locked", submitted: "Work handed in", completed: "Accepted and paid", rejected: "Rejected", expired: "Expired" };
const TONE: Record<string, string> = { open: "open", funded: "running", submitted: "checking", completed: "paid", rejected: "failed", expired: "failed" };
const NEXT: Record<string, { who: string; label: string }> = {
  budget: { who: "The agent names its price", label: "Set the price" },
  fund: { who: "You lock the pay", label: "Lock the pay" },
  submit: { who: "The agent hands in its work", label: "Hand in the work" },
  complete: { who: "You accept the work, and the agent is paid", label: "Accept and pay" },
};

export function Agents() {
  const { data, error, reload } = useLoad<View>("agentsView", {}, 20000);
  const [f, setF] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const { steps, busy, run } = useMoneyAction<Result>();
  const set = (k: string) => (e: { target: { value: string } }) => setF((v) => ({ ...v, [k]: e.target.value }));

  async function act(action: string, body: Record<string, unknown>, said: string) {
    setProblem(null);
    setNote(null);
    try {
      const { id } = await call<{ id: string }>("newActionId");
      const r = await run(action, { ...body, id });
      if (!r.ok) setProblem(r.message);
      else if (r.action.status === "done") setNote(said);
      else setProblem(r.action.status === "failed" ? "It did not go through: " + (r.action.reason ?? "refused.") : "We are not sure this went through. Check before trying again. " + (r.action.reason ?? ""));
    } catch (e) {
      setProblem(e instanceof Error ? e.message : "Something went wrong.");
    } finally {
      reload();
    }
  }
  const submit = (action: string, body: () => Record<string, unknown>, said: string) => (e: FormEvent) => {
    e.preventDefault();
    void act(action, body(), said);
  };

  if (error) return <Notice tone="bad">{error}</Notice>;
  if (!data) return null;
  return (
    <>
      <Card title="Your AI agent">
        {data.agentId ? (
          <p className="text-sm">
            Registered on Arc as agent number <span className="font-semibold">{data.agentId}</span>, owned by your wallet {shortAddress(data.address ?? "")}.
          </p>
        ) : (
          <form onSubmit={submit("agentRegister", () => ({ name: f.name ?? "", description: f.about ?? "" }), "Your agent is registered on Arc.")} className="space-y-4">
            <p className="text-sm text-mist">Give your business an agent identity on Arc. Its name and description are public. This costs only the network fee.</p>
            <Field id="agent-name" label="Agent name" value={f.name ?? ""} onChange={set("name")} required />
            <Field id="agent-about" label="What it does" value={f.about ?? ""} onChange={set("about")} />
            <Button type="submit" disabled={busy}>
              Register the agent
            </Button>
          </form>
        )}
      </Card>

      <Card title="Jobs for an agent">
        <p className="mb-3 text-sm text-mist">
          Give an agent a job. Its pay (up to 1 USDC) is locked on Arc and released only when you accept the work. In this test build the app's second wallet
          {data.agentWallet ? " (" + shortAddress(data.agentWallet) + ")" : ""} plays the agent, so you can see every step.
        </p>
        {problem && (
          <div className="mb-3">
            <Notice tone="bad">{problem}</Notice>
          </div>
        )}
        {note && (
          <div className="mb-3">
            <Notice tone="good">{note}</Notice>
          </div>
        )}
        {busy && (
          <div className="mb-3">
            <Steps steps={steps} />
          </div>
        )}
        <form onSubmit={submit("jobCreate", () => ({ description: f.job ?? "" }), "Job created. The agent names its price next.")} className="flex flex-wrap items-end gap-3">
          <div className="min-w-40 flex-1">
            <Field id="job" label="What is the job?" placeholder="Chase three unpaid invoices" value={f.job ?? ""} onChange={set("job")} required />
          </div>
          <Button type="submit" quiet disabled={busy || !data.agentWallet}>
            Create the job
          </Button>
        </form>
        {data.jobs.length > 0 && (
          <ul className="mt-4 divide-y divide-border">
            {data.jobs.map((j) => (
              <li key={j.jobId} className="py-3 text-sm">
                {!j.known ? (
                  <p className="text-haze">Job {j.jobId} could not be read from Arc just now.</p>
                ) : (
                  <>
                    <div className="flex flex-wrap items-center gap-3">
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{j.description}</span>
                        <span className="text-xs text-haze">Job {j.jobId}</span>
                      </span>
                      <span className="tabular-nums">{j.budgetWei === "0" ? "no price yet" : showUsdc(j.budgetWei ?? "0") + " USDC"}</span>
                      <Pill status={TONE[j.status ?? "open"] ?? "open"} label={STATUS[j.status ?? "open"] ?? j.status} />
                    </div>
                    {j.next && (
                      <form
                        className="mt-3 flex flex-wrap items-end gap-3"
                        onSubmit={submit("jobStep", () => ({ jobId: j.jobId, step: j.next, amount: f["price-" + j.jobId] ?? "", note: f["note-" + j.jobId] ?? "" }), "Done. " + (j.next === "complete" ? "The agent has been paid." : "The job moved on a step."))}
                      >
                        <span className="w-full text-xs text-haze">Next: {NEXT[j.next]!.who}.</span>
                        {j.next === "budget" && (
                          <div className="min-w-32 flex-1">
                            <Field id={"price-" + j.jobId} label="Price in USDC (up to 1)" inputMode="decimal" placeholder="0.05" value={f["price-" + j.jobId] ?? ""} onChange={set("price-" + j.jobId)} required />
                          </div>
                        )}
                        {j.next === "submit" && (
                          <div className="min-w-32 flex-1">
                            <Field id={"note-" + j.jobId} label="What was done" value={f["note-" + j.jobId] ?? ""} onChange={set("note-" + j.jobId)} />
                          </div>
                        )}
                        <Button type="submit" quiet={j.next !== "fund" && j.next !== "complete"} disabled={busy}>
                          {NEXT[j.next]!.label}
                        </Button>
                      </form>
                    )}
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}
