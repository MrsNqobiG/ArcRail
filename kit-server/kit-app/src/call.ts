/** How the screens talk to the server: one JSON door, same origin. */
import { useCallback, useEffect, useState } from "react";

export async function call<T>(action: string, body: Record<string, unknown> = {}): Promise<T> {
  const r = await fetch(`/api/${action}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok) throw new Error(data.error ?? "Something went wrong.");
  return data;
}

export interface LiveStep {
  key: string;
  label: string;
  state: string;
}

/** Runs a money action and, while it runs, polls its live steps under the id from the quote. */
export function useMoneyAction<T>() {
  const [steps, setSteps] = useState<LiveStep[]>([]);
  const [busy, setBusy] = useState(false);
  const run = useCallback(async (action: string, body: Record<string, unknown> & { id: string }): Promise<T> => {
    setBusy(true);
    setSteps([]);
    const poll = () => call<{ steps: LiveStep[] }>("progress", { id: body.id }).then((p) => setSteps(p.steps), () => {});
    const timer = setInterval(poll, 700);
    try {
      return await call<T>(action, body);
    } finally {
      clearInterval(timer);
      await poll();
      setBusy(false);
    }
  }, []);
  return { steps, busy, run };
}

/** Loads an action, and again every `everyMs` when given. */
export function useLoad<T>(action: string, body: Record<string, unknown> = {}, everyMs?: number) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const key = JSON.stringify(body);
  const reload = useCallback(() => {
    call<T>(action, JSON.parse(key) as Record<string, unknown>).then(
      (d) => {
        setData(d);
        setError(null);
      },
      (e: Error) => setError(e.message),
    );
  }, [action, key]);
  useEffect(() => {
    reload();
    if (!everyMs) return;
    const t = setInterval(reload, everyMs);
    return () => clearInterval(t);
  }, [reload, everyMs]);
  return { data, error, reload };
}
