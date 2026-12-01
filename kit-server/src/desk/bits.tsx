import { useEffect, useRef, useState } from "react";
import { Check, Copy as CopyIcon } from "lucide-react";

/** Copy to the clipboard and say so in place. No toast layer. */
export function Copy({ value, label }: { value: string; label: string }) {
  const [done, setDone] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  return (
    <button
      type="button"
      aria-label={done ? `${label} copied` : `Copy ${label.toLowerCase()}`}
      className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-mist transition-colors hover:bg-twilight hover:text-ink"
      onClick={() => {
        void navigator.clipboard?.writeText(value).then(() => {
          setDone(true);
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(() => setDone(false), 1400);
        });
      }}
    >
      {done ? (
        <Check className="h-4 w-4 text-ember" aria-hidden="true" />
      ) : (
        <CopyIcon className="h-4 w-4" aria-hidden="true" />
      )}
    </button>
  );
}
