import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { call, useLoad } from "../call.ts";
import { chainName, KIND, shortAddress, showUsdc } from "../core/format.ts";
import { Mini } from "../mini.tsx";
import type { MoneyAction } from "../core/state.ts";
import { Button, Card, Field, Notice, Pill, Select, Shell } from "../ui.tsx";

export const Route = createFileRoute("/more")({ component: More });

interface View {
  address: string | null;
  walletProblem: string | null;
  otherChains: string[] | null;
  vaults: { address: string; name: string }[] | null;
  sharedWei: string | null;
  swapFeeOn: boolean;
  actions: MoneyAction[];
  resumable: { id: string; kind: string; wei: string }[];
}
function More() {
  const { data, error, reload } = useLoad<View>("moreView", {}, 30000);
  const [chain, setChain] = useState("");
  const [vault, setVault] = useState("");
  const [f, setF] = useState<Record<string, string>>({});
  const [resuming, setResuming] = useState<string | null>(null);
  const [resumeNote, setResumeNote] = useState<string | null>(null);
  async function resume(id: string, kind: string) {
    setResuming(id);
    setResumeNote(null);
    try {
      const r = await call<{ ok: boolean; message?: string; action?: MoneyAction }>(kind === "fx-trade" ? "fxFinish" : "loanResume", { id });
      setResumeNote(r.ok ? (r.action?.status === "done" ? "Finished." : (r.action?.reason ?? "Still not clear. Check your wallet.")) : (r.message ?? "Could not be picked up."));
    } catch (e) {
      setResumeNote(e instanceof Error ? e.message : "Something went wrong.");
    } finally {
      setResuming(null);
      reload();
    }
  }
  const set = (k: string) => (e: { target: { value: string } }) => setF((v) => ({ ...v, [k]: e.target.value }));
  const from = chain || data?.otherChains?.[0] || "";
  const into = vault || data?.vaults?.[0]?.address || "";

  const chainPicker = (
    <Select id="chain" label="From which chain" value={from} onChange={(e) => setChain(e.target.value)}>
      {(data?.otherChains ?? []).map((c) => (
        <option key={c} value={c}>
          {chainName(c)}
        </option>
      ))}
    </Select>
  );
  const vaultPicker = (
    <Select id="vault" label="Vault" value={into} onChange={(e) => setVault(e.target.value)}>
      {(data?.vaults ?? []).map((v) => (
        <option key={v.address} value={v.address}>
          {v.name}
        </option>
      ))}
    </Select>
  );
  const amount = (k: string, label = "Amount in USDC") => <Field id={k} label={label} inputMode="decimal" placeholder="0.10" value={f[k] ?? ""} onChange={set(k)} required />;
  const address = (k: string, label: string) => <Field id={k} label={label} placeholder="0x…" value={f[k] ?? ""} onChange={set(k)} autoComplete="off" spellCheck={false} required />;

  return (
    <Shell>
      <h1 className="mb-2 font-display text-3xl font-semibold">More</h1>
      <p className="mb-5 text-sm text-mist">Less common money actions. Each one shows a check before anything is sent, and the same limits apply: 1 USDC each, 5 USDC per hour.</p>
      {error && <Notice tone="bad">{error}</Notice>}
      {!data && !error && <p className="text-mist">Loading…</p>}
      {data && (
        <div className="space-y-5">
          {data.walletProblem && <Notice tone="warn">{data.walletProblem}</Notice>}
          {data.otherChains === null && <Notice tone="warn">The chains your wallet is switched on for could not be read just now.</Notice>}

          <Mini
            title="Sell cirBTC for USDC"
            note="Turns test Bitcoin back into USDC. What it is worth counts against your limits."
            body={{ amount: f.sell ?? "" }}
            check="sellQuote"
            confirm="sellConfirm"
            checkLabel="See the price"
            confirmLabel="Sell now"
            rows={(c) => [["You sell", `${c.amount} cirBTC`], ["You get about", `${c.estimatedOut} USDC`], ["At the least", `${c.minOut} USDC`]]}
            onDone={reload}
          >
            {amount("sell", "Amount in cirBTC (up to 8 decimals)")}
          </Mini>

          <Mini
            title="Fill the shared balance from another chain"
            note="Moves USDC your wallet holds on another chain into the shared balance, the fast way."
            body={{ chain: from, amount: f.depFrom ?? "" }}
            check="depositFromQuote"
            confirm="depositFromConfirm"
            checkLabel="Check and continue"
            confirmLabel="Move it now"
            rows={() => [["From", chainName(from)]]}
            onDone={reload}
          >
            {chainPicker}
            {amount("depFrom")}
          </Mini>

          <Mini
            title="Put money in a vault from another chain"
            note="Sends USDC from another chain straight into an Arc vault. It takes a few minutes and shows as on its way."
            body={{ chain: from, vault: into, amount: f.earnFrom ?? "" }}
            check="newActionId"
            confirm="earnFromConfirm"
            checkLabel="Continue"
            confirmLabel="Send it now"
            rows={() => [["From", chainName(from)], ["Amount", `${f.earnFrom ?? ""} USDC`], ["Circle's fee for the fast route", "at most a tenth of the amount"]]}
            onDone={reload}
          >
            {chainPicker}
            {vaultPicker}
            {amount("earnFrom")}
          </Mini>

          <Mini
            title="Put money in someone else's shared balance"
            note="A pay-out that lands in another person's shared balance instead of their wallet."
            body={{ to: f.forTo ?? "", amount: f.forAmt ?? "" }}
            check="depositForQuote"
            confirm="depositForConfirm"
            checkLabel="Check and continue"
            confirmLabel="Send it now"
            rows={() => [["To", <span className="font-mono">{shortAddress(f.forTo ?? "")}</span>]]}
            warn="This cannot be undone."
            onDone={reload}
          >
            {address("forTo", "Their wallet address")}
            {amount("forAmt")}
          </Mini>

          <Mini
            title="Collect vault rewards"
            note="Some vaults pay extra rewards on top of the yearly rate."
            body={{ vault: into }}
            check="rewardsView"
            confirm="rewardsClaim"
            checkLabel="See what is waiting"
            confirmLabel="Collect now"
            rows={(c) => (c.rewards?.length ? c.rewards.map((r) => [r.token, r.amount] as const) : [["Waiting", "Nothing yet"]])}
            onDone={reload}
          >
            {vaultPicker}
          </Mini>

          <Mini
            title="Let another address spend your shared balance"
            note="A delegate can pay from your shared balance. Turn it off again here."
            body={{ address: f.delegate ?? "", allow: (f.delegateMode ?? "on") === "on" }}
            check="delegateCheck"
            confirm="delegateSet"
            checkLabel="Check this address"
            confirmLabel={(f.delegateMode ?? "on") === "on" ? "Allow this address" : "Stop this address"}
            rows={(c) => [["Now", c.status === "ready" ? "Allowed" : c.status === "pending" ? "Being set up" : "Not allowed"]]}
            warn="A delegate spends without this app's limits: the 1 and 5 USDC caps do not apply to them. Only allow an address you control."
            onDone={reload}
          >
            {address("delegate", "The other address")}
            <Select id="delegateMode" label="What to do" value={f.delegateMode ?? "on"} onChange={set("delegateMode")}>
              <option value="on">Allow it to spend</option>
              <option value="off">Stop it spending</option>
            </Select>
          </Mini>

          <Mini
            title="Recovery withdrawal: start"
            note={`For emergencies only, when paying from the shared balance does not work. You hold ${showUsdc(data.sharedWei)} USDC there.`}
            body={{ amount: f.recover ?? "" }}
            check="newActionId"
            confirm="recoveryBegin"
            checkLabel="Continue"
            confirmLabel="Start the 7-day wait"
            rows={() => [["Amount", `${f.recover ?? ""} USDC`], ["Comes back to", "Your Arc wallet"]]}
            warn="The money can only be collected 7 days after you start. Starting again restarts the 7 days. In normal use, pay from the shared balance instead."
            onDone={reload}
          >
            {amount("recover")}
          </Mini>

          <Mini
            title="Recovery withdrawal: collect"
            note="Collects a recovery withdrawal once its 7 days are up. Before then Circle refuses it."
            body={{}}
            check="newActionId"
            confirm="recoveryCollect"
            checkLabel="Continue"
            confirmLabel="Collect now"
            onDone={reload}
          >
            <span />
          </Mini>

          <Card title="ArcRail fee on swaps">
            <p className="text-sm text-mist">
              {data.swapFeeOn
                ? "Switched on: a small share of each swap goes to the fee address in the app's settings."
                : "Switched off. To switch it on, the owner adds a fee wallet address and a rate to the app's settings file."}
            </p>
          </Card>

          {resumeNote && <Notice tone="warn">{resumeNote}</Notice>}
          {data.resumable.length > 0 && (
            <Card title="Stopped part-way">
              <p className="mb-3 text-sm text-mist">These stopped before they finished. Each can be picked up once, from where it stopped. Nothing is sent twice.</p>
              <ul className="divide-y divide-border">
                {data.resumable.map((a) => (
                  <li key={a.id} className="flex items-center gap-3 py-3 text-sm">
                    <span className="flex-1">{KIND[a.kind] ?? a.kind}</span>
                    <span className="tabular-nums">{showUsdc(a.wei)}</span>
                    <Button quiet disabled={resuming !== null} onClick={() => resume(a.id, a.kind)}>
                      {resuming === a.id ? "Picking up…" : "Pick up"}
                    </Button>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          {data.actions.length > 0 && (
            <Card title="Recent">
              <ul className="divide-y divide-border">
                {data.actions.map((a) => (
                  <li key={a.id} className="flex items-center gap-3 py-3 text-sm">
                    <span className="flex-1">
                      {KIND[a.kind] ?? a.kind}
                      {"liveStatus" in a && <span className="block text-xs text-haze">Circle now says: {String((a as { liveStatus?: string | null }).liveStatus ?? "unknown")}</span>}
                    </span>
                    {a.wei !== "0" && <span className="tabular-nums">{showUsdc(a.wei)}</span>}
                    {a.explorerUrl ? (
                      <a href={a.explorerUrl} target="_blank" rel="noreferrer">
                        <Pill status={a.status} />
                      </a>
                    ) : (
                      <Pill status={a.status} />
                    )}
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      )}
    </Shell>
  );
}
