/**
 * Counterparty screening with Circle Compliance Engine, falling back to the local blocklist.
 *
 * Circle's address screening accepts a fixed chain list (ETH, ETH-SEPOLIA, ARB, OP, ...) that does
 * not include Arc Testnet, and access is limited to eligible customers. On testnet, verdicts are
 * triggered by Circle's test-address suffixes rather than real screening. So screening is off unless
 * both CIRCLE_API_KEY and CIRCLE_COMPLIANCE_CHAIN (a chain on Circle's list, used to screen the same
 * EVM address) are set. Any failure falls back to the local blocklist, and the reason says so.
 * The verdict only ever tightens the local decision (see assess() in books.ts).
 * Docs: https://developers.circle.com/api-reference/wallets/compliance/screen-address
 */
import { randomUUID } from "node:crypto";
import type { Screening } from "./books.ts";

export const SCREEN_URL = "https://api.circle.com/v1/w3s/compliance/screening/addresses";
export const SCREEN_DOC = "https://developers.circle.com/api-reference/wallets/compliance/screen-address";
const CIRCLE = "Circle Compliance Engine";
const LOCAL = "local blocklist";
const TTL_MS = 10 * 60 * 1000;

interface Reply { result?: string; decision?: { ruleName?: string; actions?: string[]; reasons?: { riskCategories?: string[] }[] } }

export interface ScreenerOptions { apiKey?: string; chain?: string; fetch?: typeof fetch; timeoutMs?: number }

const NO_KEY = "Circle Compliance Engine not configured: CIRCLE_API_KEY not set";
const NO_CHAIN = `Circle Compliance Engine does not list Arc Testnet; set CIRCLE_COMPLIANCE_CHAIN to screen on a listed chain (${SCREEN_DOC})`;

/** Whether Circle screening is switched on, and why. Names the settings, never their values. */
export function screeningStatus(o: { apiKey?: string; chain?: string }) {
  const fallback = `When Circle is off or does not answer, the ${LOCAL} decides. A Circle verdict can only tighten it.`;
  if (!o.apiKey) return { on: false, why: NO_KEY, fallback };
  if (!o.chain) return { on: false, why: NO_CHAIN, fallback };
  const test = o.apiKey.startsWith("TEST_API_KEY") ? " With a testnet key, verdicts follow Circle's test-address suffixes, not real screening." : "";
  return { on: true, why: `${CIRCLE} screens each sender's address as a ${o.chain} address.${test}`, fallback };
}

export function createScreener(o: ScreenerOptions) {
  const doFetch = o.fetch ?? fetch;
  const cache = new Map<string, { at: number; s: Screening }>();
  const local = (detail: string): Screening => ({ source: LOCAL, verdict: "unavailable", detail });

  async function ask(address: string): Promise<Screening> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("timed out")), o.timeoutMs ?? 4000); });
    try {
      const r = await Promise.race([
        doFetch(SCREEN_URL, {
          method: "POST",
          headers: { authorization: `Bearer ${o.apiKey}`, "content-type": "application/json" },
          body: JSON.stringify({ idempotencyKey: randomUUID(), address, chain: o.chain }),
        }),
        timeout,
      ]);
      if (!r.ok) return local(`Circle unavailable: HTTP ${r.status}`);
      const d = ((await r.json()) as { data?: Reply }).data ?? {};
      const rule = d.decision?.ruleName || "";
      const cats = [...new Set((d.decision?.reasons ?? []).flatMap((x) => x.riskCategories ?? []))].join(", ");
      const test = o.apiKey?.startsWith("TEST_API_KEY") ? "testnet key: verdicts follow Circle's test-address suffixes" : "";
      const detail = [`screened as ${o.chain} address`, rule, cats, test].filter(Boolean).join("; ");
      const acts = d.decision?.actions ?? [];
      if (d.result === "DENIED" || acts.includes("DENY") || acts.includes("FREEZE_WALLET")) return { source: CIRCLE, verdict: "denied", detail };
      if (d.result === "APPROVED") return { source: CIRCLE, verdict: acts.includes("REVIEW") ? "review" : "approved", detail };
      return local(`Circle unavailable: unexpected result ${JSON.stringify(d.result ?? null)}`);
    } catch (e) {
      return local(`Circle unavailable: ${e instanceof Error ? e.message : "error"}`);
    } finally {
      clearTimeout(timer);
    }
  }

  async function screen(address: string): Promise<Screening> {
    if (!o.apiKey) return local(NO_KEY);
    if (!o.chain) return local(NO_CHAIN);
    if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return local("counterparty is not an on-chain address");
    const key = address.toLowerCase();
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < TTL_MS) return hit.s;
    const s = await ask(address);
    if (s.source === CIRCLE) cache.set(key, { at: Date.now(), s });
    return s;
  }

  async function screenMany(addresses: string[]): Promise<Record<string, Screening>> {
    const unique = [...new Set(addresses.map((a) => a.toLowerCase()))];
    const out = await Promise.all(unique.map(async (a) => [a, await screen(a)] as const));
    return Object.fromEntries(out);
  }

  return { screen, screenMany, status: () => screeningStatus(o) };
}

/** The app's screener: configuration from named environment variables only. */
export const screener = createScreener({
  apiKey: process.env.CIRCLE_API_KEY?.trim() || undefined,
  chain: process.env.CIRCLE_COMPLIANCE_CHAIN?.trim() || undefined,
});
