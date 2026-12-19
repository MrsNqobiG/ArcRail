/** SIMULATED rand rails: nothing leaves this process, no bank or card network is called. Implements FiatProvider. */
import { isBusinessDay, nextBusinessDay, sastDate } from "./calendar.ts";
import type { DepositResult, FiatCollection, FiatPayout, FiatProvider, FiatState } from "./provider.ts";

const norm = (r: string) => r.trim().toUpperCase().replace(/\s+/g, "");

export function createSimulator(opts: { id: () => string; state?: FiatState }): FiatProvider {
  const st: FiatState = {
    collections: (opts.state?.collections ?? []).map((c) => ({ ...c, amountCents: String(c.amountCents) })),
    payouts: (opts.state?.payouts ?? []).map((p) => ({ ...p, amountCents: String(p.amountCents) })),
  };
  return {
    name: "Rand simulator (SIMULATION: no real money moves)",
    simulated: true,
    collect({ method, amountCents, reference }, at) {
      if (amountCents <= 0n) throw new Error("The amount must be more than R0.00");
      if (!norm(reference)) throw new Error("A payment reference is required");
      const instant = method !== "bank_transfer";
      const c: FiatCollection = {
        id: opts.id(), method, amountCents: amountCents.toString(), reference: norm(reference),
        status: instant ? "paid" : "pending", createdAt: at.toISOString(), simulated: true,
        ...(instant ? { paidAt: at.toISOString() } : {}),
      };
      st.collections.push(c);
      return c;
    },
    deposit({ reference, amountCents }, at): DepositResult {
      const ref = norm(reference);
      const open = st.collections.filter((c) => c.method === "bank_transfer" && c.status === "pending" && c.reference === ref);
      if (!open.length) return { matched: null, reason: `No open bank transfer has the reference ${ref || "(blank)"}.` };
      const hit = open.find((c) => BigInt(c.amountCents) === amountCents);
      if (!hit) return { matched: null, reason: `The reference ${ref} is open for a different amount; check it before matching by hand.` };
      hit.status = "paid";
      hit.paidAt = at.toISOString();
      return { matched: hit };
    },
    schedulePayout({ amountCents, accountName, reference, valueDate }, at) {
      if (amountCents <= 0n) throw new Error("The payout must be more than R0.00");
      if (valueDate !== undefined && !isBusinessDay(valueDate)) throw new Error(`${valueDate} is not a business day`);
      const p: FiatPayout = {
        id: opts.id(), amountCents: amountCents.toString(), accountName, reference, status: "scheduled",
        createdAt: at.toISOString(), valueDate: valueDate ?? nextBusinessDay(sastDate(at)), simulated: true,
      };
      st.payouts.push(p);
      return p;
    },
    releaseDue(now) {
      const today = sastDate(now);
      const due = st.payouts.filter((p) => p.status === "scheduled" && p.valueDate <= today);
      for (const p of due) { p.status = "paid"; p.paidAt = now.toISOString(); }
      return due;
    },
    state: () => st,
  };
}
