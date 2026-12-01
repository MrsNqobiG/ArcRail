/**
 * ArcRail's own ready-made contracts (contracts/ArcRail.sol): what each needs to be made, which steps the app may
 * take on one it made, and which of those steps move money out of the wallet. Pure. The engine signs a step only
 * if `allowedOwnCall` recognises it AND the contract is one this app put on Arc itself.
 */
import { decodeFunctionData, encodeFunctionData, erc20Abi, isAddress, parseAbi } from "viem";
import { USDC_ERC20 } from "../shared/desk.ts";
import type { Call } from "./calls.ts";

export const TEMPLATES = ["Escrow", "SplitPayout", "Subscription", "YesNoMarket"] as const;
export type Template = (typeof TEMPLATES)[number];
export const TEMPLATE_NAME: Record<Template, string> = { Escrow: "Escrow for an order", SplitPayout: "Split pay-out", Subscription: "Subscription", YesNoMarket: "Yes/no market" };

export interface Owned {
  kind: Template;
  address: string;
}

const TO_UNITS = 10n ** 12n;
const MAX_UNITS = 1_000_000n;
const units = (wei: bigint): bigint => {
  if (wei <= 0n || wei % TO_UNITS !== 0n) throw new Error("That is not a valid USDC amount.");
  if (wei / TO_UNITS > MAX_UNITS) throw new Error("The most is 1 USDC.");
  return wei / TO_UNITS;
};
const addr = (a: string, what: string): `0x${string}` => {
  if (!isAddress(a, { strict: false }) || /^0x0{40}$/i.test(a)) throw new Error(what + " is not a wallet address.");
  return a as `0x${string}`;
};
const DAY = 86_400n;

export const OWN_ABI = parseAbi([
  "function release()",
  "function refund()",
  "function distribute()",
  "function collect()",
  "function cancel()",
  "function bet(bool yes, uint256 amount)",
  "function resolve(bool outcome_)",
  "function claim()",
  "function held() view returns (uint256)",
  "function buyer() view returns (address)",
  "function seller() view returns (address)",
  "function deadline() view returns (uint256)",
  "function count() view returns (uint256)",
  "function payees(uint256) view returns (address)",
  "function shares(uint256) view returns (uint256)",
  "function merchant() view returns (address)",
  "function subscriber() view returns (address)",
  "function amount() view returns (uint256)",
  "function period() view returns (uint256)",
  "function nextDue() view returns (uint256)",
  "function cancelled() view returns (bool)",
  "function question() view returns (string)",
  "function closesAt() view returns (uint256)",
  "function totalYes() view returns (uint256)",
  "function totalNo() view returns (uint256)",
  "function resolved() view returns (bool)",
  "function outcome() view returns (bool)",
  "function owed(address who) view returns (uint256)",
]);

/** The values a contract is made with, in the order its constructor takes them. Everything is checked here. */
export function templateArgs(kind: Template, p: { me: string; other: string; now: bigint; amountWei?: bigint; days?: number; minutes?: number; question?: string; others?: readonly { to: string; share: number }[] }): unknown[] {
  const me = addr(p.me, "Your wallet");
  if (kind === "Escrow") {
    const seller = addr(p.other, "The seller");
    if (seller.toLowerCase() === me.toLowerCase()) throw new Error("The seller must be someone else.");
    const days = BigInt(Math.floor(p.days ?? 0));
    if (days < 1n || days > 90n) throw new Error("Choose between 1 and 90 days.");
    return [USDC_ERC20, me, seller, (p.now + days * DAY).toString()];
  }
  if (kind === "SplitPayout") {
    const list = p.others ?? [];
    if (list.length < 2 || list.length > 10) throw new Error("A split needs between 2 and 10 people.");
    const seen = new Set<string>();
    for (const x of list) {
      const a = addr(x.to, "A person in the split").toLowerCase();
      if (seen.has(a)) throw new Error("Someone is in the split twice.");
      seen.add(a);
      if (!Number.isInteger(x.share) || x.share < 1 || x.share > 10_000) throw new Error("Each share must be a whole number from 1 to 10,000.");
    }
    return [USDC_ERC20, list.map((x) => x.to), list.map((x) => String(x.share))];
  }
  if (kind === "Subscription") {
    const subscriber = addr(p.other, "The subscriber");
    if (subscriber.toLowerCase() === me.toLowerCase()) throw new Error("The subscriber must be someone else.");
    const minutes = BigInt(Math.floor(p.minutes ?? 0));
    if (minutes < 1n || minutes > 525_600n) throw new Error("The period must be between 1 minute and 1 year.");
    return [USDC_ERC20, me, subscriber, units(p.amountWei ?? 0n).toString(), (minutes * 60n).toString()];
  }
  const question = (p.question ?? "").trim().slice(0, 140);
  if (question.length < 5) throw new Error("Write the question, for example: Will we launch by Friday?");
  const minutes = BigInt(Math.floor(p.minutes ?? 0));
  if (minutes < 2n || minutes > 43_200n) throw new Error("The market must stay open between 2 minutes and 30 days.");
  return [USDC_ERC20, me, (p.now + minutes * 60n).toString(), question];
}

/** The steps the app may take on a contract it made. "money": USDC leaves the wallet, so the hour limit applies. */
export const STEPS: Record<Template, Record<string, { label: string; money: boolean }>> = {
  Escrow: { release: { label: "Release to the seller", money: false }, refund: { label: "Send it back to the buyer", money: false } },
  SplitPayout: { distribute: { label: "Share out what it holds", money: false } },
  Subscription: { allow: { label: "Subscriber allows the payments", money: false }, collect: { label: "Collect this period's payment", money: false }, cancel: { label: "Cancel", money: false } },
  YesNoMarket: { allow: { label: "Allow the stake", money: false }, bet: { label: "Put money on it", money: true }, resolve: { label: "Say the answer", money: false }, claim: { label: "Collect winnings", money: false } },
};

/** Builds one step's call. Throws for a step the contract does not have. */
export function ownCall(own: Owned, step: string, p: { wei?: bigint; yes?: boolean } = {}): Call {
  if (!STEPS[own.kind][step]) throw new Error("That is not something this contract can do.");
  const to = addr(own.address, "The contract");
  const fn = (functionName: "release" | "refund" | "distribute" | "collect" | "cancel" | "claim"): Call => ({ to, data: encodeFunctionData({ abi: OWN_ABI, functionName }) });
  if (step === "allow") return { to: USDC_ERC20 as `0x${string}`, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [to, units(p.wei ?? 0n)] }) };
  if (step === "bet") return { to, data: encodeFunctionData({ abi: OWN_ABI, functionName: "bet", args: [p.yes === true, units(p.wei ?? 0n)] }) };
  if (step === "resolve") return { to, data: encodeFunctionData({ abi: OWN_ABI, functionName: "resolve", args: [p.yes === true] }) };
  return fn(step as "release");
}

/**
 * What a call on one of the app's own contracts is, or null when it is not allowed. An approval is allowed only
 * to one of these contracts and for at most 1 USDC.
 */
export function allowedOwnCall(call: Call, owned: readonly Owned[]): { kind: string; money: boolean } | null {
  const find = (a: string) => owned.find((o) => o.address.toLowerCase() === a.toLowerCase());
  try {
    if (call.to.toLowerCase() === USDC_ERC20.toLowerCase()) {
      const d = decodeFunctionData({ abi: erc20Abi, data: call.data });
      if (d.functionName !== "approve") return null;
      const own = find(d.args[0]);
      return own && STEPS[own.kind].allow && d.args[1] > 0n && d.args[1] <= MAX_UNITS ? { kind: "allow", money: false } : null;
    }
    const own = find(call.to);
    if (!own) return null;
    const d = decodeFunctionData({ abi: OWN_ABI, data: call.data });
    const step = STEPS[own.kind][d.functionName];
    if (!step) return null;
    if (d.functionName === "bet" && ((d.args as readonly [boolean, bigint])[1] <= 0n || (d.args as readonly [boolean, bigint])[1] > MAX_UNITS)) return null;
    return { kind: d.functionName, money: step.money };
  } catch {
    return null;
  }
}
