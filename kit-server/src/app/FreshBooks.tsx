/** Start fresh books on the current (Circle) wallets; the current books are archived, never deleted. */
import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { Btn, Card, Field } from "./ui";
import { api, useBooks } from "./client";
import { short } from "./format";

const PHRASE = "start fresh";

export function FreshBooks() {
  const { books, run } = useBooks();
  const [receiver, setReceiver] = useState<string | null>(null);
  const [desk, setDesk] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const [result, setResult] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/status")
      .then((r) => r.json())
      .then((j: { receiver?: { address?: string }; desk?: { address?: string } }) => {
        setReceiver(j.receiver?.address ?? null);
        setDesk(j.desk?.address ?? null);
      })
      .catch(() => setReceiver(null));
  }, []);

  if (!books) return null;
  const current = books.org.collectionWallet;
  const already = !!receiver && current.toLowerCase() === receiver.toLowerCase();
  if (already && !result) return null; // nothing to do: the books are already on the current wallets

  const inFlight =
    (books.settlements ?? []).some((s) => s.status === "sending") ||
    (books.refunds ?? []).some((r) => r.status === "sending") ||
    (books.transfers ?? []).some((t) => t.status === "sending");
  const why = !receiver ? "Reading the desk's current wallets…" : inFlight ? "A payout, refund or transfer is in flight. Wait for it to finish." : null;

  const start = async () => {
    const r = (await run("Start fresh books", () => api("books.freshStart", { confirm: PHRASE }))) as
      | { archived?: string; stamp?: string; error?: string }
      | undefined;
    if (r) setResult(`Done. The old books are archived${r.stamp ? ` (${r.stamp})` : ""} and still readable under Archived books.`);
    setTyped("");
  };

  return (
    <Card title="Start fresh books on the Circle wallets">
      <p className="mb-3 text-sm text-slate-600">
        The desk now signs with Circle wallets, but these books still point at the old collection wallet{" "}
        <span className="font-mono">{short(current)}</span>. Starting fresh:
      </p>
      <ul className="mb-3 list-disc space-y-1 pl-5 text-sm text-slate-600">
        <li>copies the current books and the engine's record into an archive (nothing is moved or deleted)</li>
        <li>
          starts new demo books with customer payments to <span className="font-mono">{receiver ? short(receiver) : "…"}</span>
          {desk && <> and payouts to <span className="font-mono">{short(desk)}</span></>}
        </li>
        <li>keeps the old books readable under <Link to="/app/archive" className="text-sky-700 underline">Archived books</Link></li>
      </ul>
      {result ? (
        <p className="text-sm text-emerald-800" role="status">{result}</p>
      ) : (
        <div className="flex flex-wrap items-end gap-3">
          <Field label={`Type "${PHRASE}" to confirm`}>
            <input
              className="w-48 rounded border border-slate-300 px-2 py-1.5 text-sm"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              autoComplete="off"
            />
          </Field>
          <Btn kind="danger" disabled={!!why || typed.trim().toLowerCase() !== PHRASE} onClick={() => void start()}>
            Start fresh books
          </Btn>
          {why && <span className="text-xs text-amber-800">{why}</span>}
        </div>
      )}
    </Card>
  );
}
