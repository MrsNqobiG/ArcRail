/** One small money action: fill it in, see the check, confirm, see the result. Shared by the More and Borrow screens. */
import { useState, type FormEvent, type ReactNode } from "react";
import { call, useMoneyAction } from "./call.ts";
import { feeRows, KIND, showUsdc } from "./core/format.ts";
import type { MoneyAction } from "./core/state.ts";
import { Button, Card, Notice, Pill, Rows, SecondLook, Steps } from "./ui.tsx";

type Fee = { label: string; token: string; amount: string | null };
export type Checked = { ok: true; id: string; band?: string; healthFactor?: number | null; ltv?: number | null; liquidationPrice?: string | null; wei?: string; amount?: string; fees?: Fee[]; estimatedOut?: string; minOut?: string; status?: string; screen?: { decision: string; reasons: string[] }; rewards?: { token: string; amount: string }[] } | { ok: false; message: string };
type Result = { ok: true; action: MoneyAction } | { ok: false; message: string };


/** One small action: fill it in, see the check, confirm, see the result. */
export function Mini(p: {
  title: string;
  note: string;
  warn?: string;
  children: ReactNode;
  body: Record<string, unknown>;
  check: string;
  confirm: string;
  checkLabel: string;
  confirmLabel: string;
  rows?: (c: Extract<Checked, { ok: true }>) => (readonly [string, ReactNode])[];
  onDone: () => void;
}) {
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [checked, setChecked] = useState<Extract<Checked, { ok: true }> | null>(null);
  const [done, setDone] = useState<MoneyAction | null>(null);
  const [looked, setLooked] = useState(false);
  const { steps, busy, run } = useMoneyAction<Result>();

  async function check(e: FormEvent) {
    e.preventDefault();
    setChecking(true);
    setError(null);
    setDone(null);
    setChecked(null);
    setLooked(false);
    try {
      const c = await call<Checked>(p.check, p.body);
      if (c.ok) setChecked(c);
      else setError(c.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setChecking(false);
    }
  }
  async function confirm() {
    if (!checked) return;
    setError(null);
    try {
      const r = await run(p.confirm, { ...p.body, id: checked.id, reviewed: looked });
      if (r.ok) {
        setDone(r.action);
        setChecked(null);
        p.onDone();
      } else setError(r.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    }
  }
  return (
    <Card title={p.title}>
      <p className="mb-4 text-sm text-mist">{p.note}</p>
      <form onSubmit={check} className="space-y-4">
        {p.children}
        <Button type="submit" quiet disabled={checking || busy}>
          {checking ? "Checking…" : p.checkLabel}
        </Button>
      </form>
      {error && (
        <div className="mt-4">
          <Notice tone="bad">{error}</Notice>
        </div>
      )}
      {checked && (
        <div className="mt-5 space-y-4 border-t border-border pt-5">
          <Rows rows={[...(p.rows ? p.rows(checked) : []), ...(checked.wei ? ([["Amount", `${showUsdc(checked.wei)} USDC`]] as const) : []), ...feeRows(checked.fees ?? [])]} />
          <SecondLook screen={checked.screen} ticked={looked} onTick={setLooked} />
          {p.warn && <Notice tone="warn">{p.warn}</Notice>}
          {busy && <Steps steps={steps} />}
          <Button onClick={confirm} disabled={busy || (checked.screen?.decision === "review" && !looked)}>
            {busy ? "Working…" : p.confirmLabel}
          </Button>
        </div>
      )}
      {done && (
        <div className="mt-5 space-y-3 border-t border-border pt-5">
          <div className="flex items-center gap-3">
            <Pill status={done.status} />
            <span>{KIND[done.kind] ?? "Swap"}</span>
          </div>
          <Steps steps={steps} />
          {done.status === "failed" && <Notice tone="bad">Not done: {done.reason}</Notice>}
          {done.status === "checking" && <Notice tone="warn">{done.reason}</Notice>}
          {done.explorerUrl && (
            <a href={done.explorerUrl} target="_blank" rel="noreferrer">
              <Button quiet>See the proof</Button>
            </a>
          )}
        </div>
      )}
    </Card>
  );
}

