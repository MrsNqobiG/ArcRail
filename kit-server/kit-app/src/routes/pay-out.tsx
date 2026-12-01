import { createFileRoute, Link } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { showUsdc } from "../core/format.ts";
import type { Payout } from "../core/state.ts";
import { call } from "../call.ts";
import { Button, Card, Field, Notice, Pill, SecondLook, Shell } from "../ui.tsx";

export const Route = createFileRoute("/pay-out")({ component: PayOut });

type Quote =
  | { ok: true; id: string; to: string; amount: string; wei: string; feeWei: string | null; screen?: { decision: string; reasons: string[] } }
  | { ok: false; message: string };
type Result = { ok: true; payout: Payout } | { ok: false; message: string };

function PayOut() {
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [quote, setQuote] = useState<Extract<Quote, { ok: true }> | null>(null);
  const [done, setDone] = useState<Payout | null>(null);
  const [looked, setLooked] = useState(false);

  async function run<T extends { ok: boolean; message?: string }>(
    action: string,
    body: Record<string, unknown>,
  ): Promise<T | null> {
    setBusy(true);
    setError(null);
    try {
      const r = await call<T>(action, body);
      if (!r.ok) setError(r.message ?? "Refused.");
      return r.ok ? r : null;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong.");
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function check(e: FormEvent) {
    e.preventDefault();
    const q = await run<Quote>("quotePayout", { to, amount });
    setLooked(false);
    if (q?.ok) setQuote(q);
  }

  async function send() {
    if (!quote) return;
    const r = await run<Result>("confirmPayout", { id: quote.id, to: quote.to, amount: quote.amount, reviewed: looked });
    if (r?.ok) setDone(r.payout);
    setQuote(null);
  }

  return (
    <Shell>
      <h1 className="mb-5 font-display text-3xl font-semibold">Pay out</h1>
      {done ? (
        <Card>
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <Pill status={done.status} />
              <span className="text-lg">{showUsdc(done.wei)} USDC</span>
            </div>
            {done.status === "sent" && <Notice tone="good">Sent. It is final on Arc.</Notice>}
            {done.status === "failed" && <Notice tone="bad">Not sent: {done.reason}</Notice>}
            {done.status === "checking" && (
              <Notice tone="warn">
                We are not sure this went out. Check the wallet on Arc before trying again. {done.reason}
              </Notice>
            )}
            <div className="flex flex-wrap gap-3">
              {done.explorerUrl && (
                <a href={done.explorerUrl} target="_blank" rel="noreferrer">
                  <Button quiet>See it on Arc</Button>
                </a>
              )}
              <Button
                onClick={() => {
                  setDone(null);
                  setTo("");
                  setAmount("");
                }}
              >
                New pay-out
              </Button>
              <Link to="/">
                <Button quiet>Home</Button>
              </Link>
            </div>
          </div>
        </Card>
      ) : quote ? (
        <Card title="Check before you send">
          <dl className="space-y-3 text-sm">
            <div className="flex justify-between gap-4">
              <dt className="text-haze">Amount</dt>
              <dd className="text-lg">{showUsdc(quote.wei)} USDC</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-haze">To</dt>
              <dd className="break-all text-right font-mono">{quote.to}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-haze">Network fee (estimate)</dt>
              <dd>{quote.feeWei ? `${showUsdc(quote.feeWei)} USDC` : "unknown"}</dd>
            </div>
          </dl>
          <SecondLook screen={quote.screen} ticked={looked} onTick={setLooked} />
          {error && (
            <div className="mt-4">
              <Notice tone="bad">{error}</Notice>
            </div>
          )}
          <div className="mt-5 flex flex-wrap gap-3">
            <Button onClick={send} disabled={busy || (quote.screen?.decision === "review" && !looked)}>
              {busy ? "Sending…" : "Send now"}
            </Button>
            <Button quiet onClick={() => setQuote(null)} disabled={busy}>
              Back
            </Button>
          </div>
          <p className="mt-3 text-xs text-haze">A payment on Arc cannot be undone.</p>
        </Card>
      ) : (
        <Card>
          <form onSubmit={check} className="space-y-4">
            <Field
              id="to"
              label="Send to (wallet address)"
              placeholder="0x…"
              value={to}
              onChange={(e) => setTo(e.target.value)}
              autoComplete="off"
              spellCheck={false}
              required
            />
            <Field
              id="amount"
              label="Amount in USDC"
              inputMode="decimal"
              placeholder="0.50"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              hint="Limits: 1 USDC each, 5 USDC per hour."
              required
            />
            {error && <Notice tone="bad">{error}</Notice>}
            <Button type="submit" disabled={busy}>
              {busy ? "Checking…" : "Check and continue"}
            </Button>
          </form>
        </Card>
      )}
    </Shell>
  );
}
