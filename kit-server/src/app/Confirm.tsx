import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ConfirmCtx, type Ask } from "./client";

/**
 * A plain confirm step before an action that cannot be undone. A native modal <dialog>: focus moves into it (Cancel
 * first), Tab stays inside, Esc cancels, and screen readers announce it as an alert dialog with its question.
 */

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState<{ question: string; label: string } | null>(null);
  const resolver = useRef<((ok: boolean) => void) | null>(null);
  const ref = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const ask = useCallback<Ask>((question, label) => new Promise<boolean>((resolve) => { resolver.current = resolve; setOpen({ question, label }); }), []);
  const close = (ok: boolean) => { resolver.current?.(ok); resolver.current = null; ref.current?.close(); setOpen(null); };
  useEffect(() => {
    if (open && ref.current && !ref.current.open) { ref.current.showModal(); cancelRef.current?.focus(); }
  }, [open]);
  return (
    <ConfirmCtx.Provider value={ask}>
      {children}
      <dialog ref={ref} role="alertdialog" aria-modal="true" aria-labelledby="confirm-title" aria-describedby="confirm-question"
        onCancel={(e) => { e.preventDefault(); close(false); }}
        className="m-auto w-[min(28rem,calc(100vw-2rem))] rounded-lg border border-slate-200 p-5 text-slate-800 shadow-xl backdrop:bg-slate-900/40">
        {open && <>
          <h2 id="confirm-title" className="text-base font-semibold">Please confirm</h2>
          <p id="confirm-question" className="mt-2 text-sm text-slate-600">{open.question}</p>
          <div className="mt-5 flex justify-end gap-2">
            <button ref={cancelRef} type="button" onClick={() => close(false)} className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50">Cancel</button>
            <button type="button" onClick={() => close(true)} className="rounded-md bg-sky-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-sky-700">{open.label}</button>
          </div>
        </>}
      </dialog>
    </ConfirmCtx.Provider>
  );
}
