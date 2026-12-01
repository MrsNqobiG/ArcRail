/** Your own ready-made contracts, shown on the "More on Arc" screen. */
import { useState, type FormEvent } from "react";
import { call, useLoad, useMoneyAction } from "../call.ts";
import { shortAddress, showUsdc } from "../core/format.ts";
import type { MoneyAction } from "../core/state.ts";
import { Button, Card, Field, Notice, Select, Steps } from "../ui.tsx";

type Kind = "Escrow" | "SplitPayout" | "Subscription" | "YesNoMarket";
interface Row {
  kind: Kind;
  name: string;
  address: string;
  steps: { step: string; label: string }[];
  facts: Record<string, string> | null;
}
interface View {
  address: string | null;
  second: string | null;
  spare: string | null;
  now: number;
  templates: { kind: Kind; name: string }[];
  contracts: Row[];
}
type Result = { ok: true; action: MoneyAction } | { ok: false; message: string };

/** USDC's own 6-decimal units as the app's 18-decimal text, so showUsdc can print it. */
const units = (u: string | undefined) => showUsdc((BigInt(u ?? "0") * 10n ** 12n).toString());
const when = (seconds: string | undefined) => new Date(Number(seconds ?? "0") * 1000).toLocaleString();
const ABOUT: Record<Kind, string> = {
  Escrow: "Holds a buyer's money for one order. You release it to the seller when you are happy; after the deadline you can take it back.",
  SplitPayout: "Shares whatever is sent to it between fixed people in fixed shares.",
  Subscription: "Lets you collect a fixed amount from one subscriber once per period, for as long as they allow it.",
  YesNoMarket: "A yes/no question people put USDC on. When it closes you say the answer and the winners share the pot.",
};

function facts(r: Row, now: number): string[] {
  const f = r.facts;
  if (!f) return ["Could not be read from Arc just now."];
  if (r.kind === "Escrow") return ["Holding " + units(f.heldUnits) + " USDC for seller " + shortAddress(f.seller ?? ""), "You can take it back after " + when(f.deadline)];
  if (r.kind === "SplitPayout") return ["Holding " + units(f.heldUnits) + " USDC", "Shared between " + (f.people ?? "").split(",").map((p) => shortAddress(p.split(":")[0] ?? "") + " (" + p.split(":")[1] + ")").join(", ")];
  if (r.kind === "Subscription")
    return [
      units(f.amountUnits) + " USDC every " + Math.round(Number(f.period) / 60) + " min from " + shortAddress(f.subscriber ?? ""),
      f.cancelled === "true" ? "Cancelled" : "The subscriber allows " + units(f.allowedUnits) + " USDC more. Next payment due " + (Number(f.nextDue) <= now ? "now" : when(f.nextDue)),
    ];
  return [
    f.question ?? "",
    "On yes: " + units(f.yesUnits) + " USDC. On no: " + units(f.noUnits) + " USDC.",
    f.resolved === "true" ? "Answer: " + (f.outcome === "true" ? "yes" : "no") + ". You can collect " + units(f.owedUnits) + " USDC." : Number(f.closesAt) > now ? "Open until " + when(f.closesAt) : "Closed. Waiting for your answer.",
  ];
}

export function Contracts() {
  const { data, error, reload } = useLoad<View>("contractsView", {}, 20000);
  const [kind, setKind] = useState<Kind>("Escrow");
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
      else setProblem(r.action.status === "failed" ? "It did not go through. " + (r.action.reason ?? "") : "We are not sure this went through. Check before trying again. " + (r.action.reason ?? ""));
    } catch (e) {
      setProblem(e instanceof Error ? e.message : "Something went wrong.");
    } finally {
      reload();
    }
  }
  function make(e: FormEvent) {
    e.preventDefault();
    const other = f.other || data?.second || "";
    const others = f.others || [data?.second, data?.spare].filter(Boolean).map((a) => a + ":50").join(",");
    void act("contractMake", { kind, other, others, days: f.days || "7", minutes: f.minutes || (kind === "Subscription" ? "43200" : "60"), amount: f.amount ?? "", question: f.question ?? "" }, "Your contract is on Arc.");
  }

  if (error) return <Notice tone="bad">{error}</Notice>;
  if (!data) return null;
  return (
    <Card title="Your own contracts">
      <p className="mb-3 text-sm text-mist">Ready-made contracts you can put on Arc. Each one costs only the network fee to make, and can never be changed afterwards. They are simple and have not been independently checked, so they are for the test network only.</p>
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
      <form onSubmit={make} className="space-y-4">
        <Select id="template" label="Which contract" value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
          {data.templates.map((t) => (
            <option key={t.kind} value={t.kind}>
              {t.name}
            </option>
          ))}
        </Select>
        <p className="text-sm text-mist">{ABOUT[kind]}</p>
        {(kind === "Escrow" || kind === "Subscription") && <Field id="other" label={kind === "Escrow" ? "Seller's wallet" : "Subscriber's wallet"} placeholder={data.second ?? "0x…"} hint="Left empty, the app's second wallet is used, so you can try it." value={f.other ?? ""} onChange={set("other")} autoComplete="off" spellCheck={false} />}
        {kind === "Escrow" && <Field id="days" label="Days until you can take the money back" inputMode="numeric" placeholder="7" value={f.days ?? ""} onChange={set("days")} />}
        {kind === "SplitPayout" && <Field id="others" label="Who shares it, as wallet:share, separated by commas" placeholder="0x…:60, 0x…:40" hint="Left empty, the app's two spare wallets share it half and half." value={f.others ?? ""} onChange={set("others")} autoComplete="off" spellCheck={false} />}
        {kind === "Subscription" && <Field id="amount" label="Amount each period, in USDC (up to 1)" inputMode="decimal" placeholder="0.01" value={f.amount ?? ""} onChange={set("amount")} required />}
        {(kind === "Subscription" || kind === "YesNoMarket") && <Field id="minutes" label={kind === "Subscription" ? "Minutes between payments" : "Minutes it stays open"} inputMode="numeric" placeholder={kind === "Subscription" ? "43200 (30 days)" : "60"} value={f.minutes ?? ""} onChange={set("minutes")} />}
        {kind === "YesNoMarket" && <Field id="question" label="The yes/no question" placeholder="Will we launch by Friday?" value={f.question ?? ""} onChange={set("question")} required />}
        <Button type="submit" disabled={busy}>
          Put it on Arc
        </Button>
      </form>

      {data.contracts.length > 0 && (
        <ul className="mt-5 divide-y divide-border border-t border-border">
          {data.contracts.map((r) => (
            <li key={r.address} className="py-4 text-sm">
              <p className="font-semibold">
                {r.name} <span className="font-mono font-normal text-haze">{shortAddress(r.address)}</span>
              </p>
              {facts(r, data.now).map((line) => (
                <p key={line} className="mt-1 text-mist">
                  {line}
                </p>
              ))}
              {(r.kind === "Escrow" || r.kind === "SplitPayout") && <p className="mt-1 text-xs text-haze">To put money in, use Pay out and send to {r.address}</p>}
              {r.kind === "Subscription" && <p className="mt-1 text-xs text-haze">In this test build the app's second wallet is the subscriber, so "allows the payments" is done from it.</p>}
              <div className="mt-3 flex flex-wrap items-end gap-3">
                {r.steps.some((s) => s.step === "allow" || s.step === "bet") && (
                  <div className="w-32">
                    <Field id={"amt-" + r.address} label="USDC" inputMode="decimal" placeholder="0.02" value={f["amt-" + r.address] ?? ""} onChange={set("amt-" + r.address)} />
                  </div>
                )}
                {r.steps.flatMap((s) =>
                  s.step === "bet" || s.step === "resolve"
                    ? [true, false].map((yes) => (
                        <Button key={s.step + yes} quiet disabled={busy} onClick={() => act("contractStep", { address: r.address, step: s.step, yes, amount: s.step === "bet" ? (f["amt-" + r.address] ?? "") : "" }, "Done.")}>
                          {s.step === "bet" ? "Put it on " + (yes ? "yes" : "no") : "Answer: " + (yes ? "yes" : "no")}
                        </Button>
                      ))
                    : [
                        <Button key={s.step} quiet disabled={busy} onClick={() => act("contractStep", { address: r.address, step: s.step, amount: s.step === "allow" ? (f["amt-" + r.address] ?? "") : "" }, "Done.")}>
                          {s.label}
                        </Button>,
                      ],
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
