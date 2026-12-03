import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { call } from "../call.ts";
import { Button, Card, Field, Notice, Shell } from "../ui.tsx";

export const Route = createFileRoute("/get-paid")({ component: GetPaid });

function GetPaid() {
  const navigate = useNavigate();
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { id, secret } = await call<{ id: string; secret: string }>("createRequest", { amount, note });
      await navigate({ to: "/pay/$id", params: { id }, search: { s: secret } });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
      setBusy(false);
    }
  }

  return (
    <Shell>
      <h1 className="mb-5 font-display text-3xl font-semibold">Get paid</h1>
      <Card>
        <form onSubmit={submit} className="space-y-4">
          <Field
            id="amount"
            label="Amount in USDC"
            inputMode="decimal"
            placeholder="0.50"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            hint="Up to 1 USDC on testnet."
            required
          />
          <Field
            id="note"
            label="What is it for? (optional)"
            placeholder="Invoice 12"
            maxLength={120}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          {error && <Notice tone="bad">{error}</Notice>}
          <Button type="submit" disabled={busy}>
            {busy ? "Creating…" : "Create payment request"}
          </Button>
        </form>
      </Card>
      <p className="mt-4 text-sm text-haze">
        You get a pay page with the amount, your wallet and a reference. It turns to Paid when the money
        lands. For now the page opens on this computer only.
      </p>
    </Shell>
  );
}
