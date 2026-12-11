import { LEGAL_STATUS, TESTNET_NOTICE, feeDisclosure } from "@/lib/poc/compliance/disclosures";

/** The plain testnet / "not legal tender" notice with links to the privacy notice and draft terms. */
export function TestnetNotice({ compact = false }: { compact?: boolean }) {
  return (
    <p role="note" className={`rounded-md border border-amber-200 bg-amber-50 text-amber-900 ${compact ? "px-2 py-1 text-[11px]" : "px-3 py-2 text-xs"}`}>
      {TESTNET_NOTICE}{!compact && <> {LEGAL_STATUS}</>}{" "}
      <a href="/legal/privacy" className="underline">Privacy</a> · <a href="/legal/terms" className="underline">Terms (draft)</a>
    </p>
  );
}

/** Who pays the fee, shown before payment. */
export const FeeNotice = ({ feeBp }: { feeBp: number }) => <p className="text-xs text-slate-600"><b>Fees:</b> {feeDisclosure(feeBp)}</p>;
