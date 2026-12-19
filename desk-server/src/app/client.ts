/** Browser side of the merchant app: calls to /api/poc and the shared books context. */
import { createContext, useContext } from "react";
import type { Books } from "@/lib/poc/books";

export async function api<T = unknown>(type: string, body: Record<string, unknown> = {}): Promise<T> {
  const r = await fetch("/api/poc/action", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type, ...body }) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error ?? "Something went wrong");
  return j as T;
}
export async function get<T = unknown>(path: string): Promise<T> {
  const r = await fetch(`/api/poc/${path}`);
  const j = await r.json();
  if (!r.ok) throw new Error(j.error ?? "Something went wrong");
  return j as T;
}

export interface BooksState { books: Books | null; reload: () => Promise<void>; /** Dismiss the error and reload. */ retry: () => Promise<void>; error: string | null; busy: string | null; run: (label: string, fn: () => Promise<unknown>) => Promise<unknown>; toast: string | null }
export const BooksCtx = createContext<BooksState>({ books: null, reload: async () => {}, retry: async () => {}, error: null, busy: null, run: async () => {}, toast: null });
export const useBooks = () => useContext(BooksCtx);

/** Ask before an action that cannot be undone (ConfirmProvider shows the dialog). Resolves true only on the confirm button. */
export type Ask = (question: string, confirmLabel: string) => Promise<boolean>;
export const ConfirmCtx = createContext<Ask>(async () => false);
export const useConfirm = () => useContext(ConfirmCtx);
