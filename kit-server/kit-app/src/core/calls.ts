/**
 * Every contract call the app may sign directly (outside the kit), built here and nowhere else. Pure.
 * The engine refuses any call that `allowedCall` does not recognise, so adding a new kind of call means adding it
 * here, with a test. Addresses are Arc's own ready-made contracts (Arc docs, contract addresses, testnet).
 */
import { decodeFunctionData, encodeFunctionData, erc20Abi, isAddress, keccak256, parseAbi, toHex } from "viem";
import { USDC_ERC20 } from "../shared/desk.ts";
import { BATCH_ABI, BATCH_CONTRACT } from "./batch.ts";
import { PERMIT2, PERMIT2_MAX_UNITS, STABLEFX_TOKENS } from "./stablefx.ts";

export const AGENT_IDENTITY = "0x8004A818BFB912233c491871b3d84c89A494BD9e" as const;
export const AGENT_JOBS = "0x0747EEf0706327138c69792bF28Cd525089e4583" as const;
const NO_HOOK = "0x0000000000000000000000000000000000000000" as const;
/** The wallet's 18-decimal amounts become USDC's 6-decimal units. */
const TO_UNITS = 10n ** 12n;
/** 1 USDC in 6-decimal units: the most any one job may hold, the same as the limit on one payment. */
const MAX_UNITS = 1_000_000n;

export const IDENTITY_ABI = parseAbi([
  "function register(string metadataURI)",
  "function ownerOf(uint256 tokenId) view returns (address)",
  "function tokenURI(uint256 tokenId) view returns (string)",
  "event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)",
]);
export const JOBS_ABI = parseAbi([
  "function createJob(address provider, address evaluator, uint256 expiredAt, string description, address hook) returns (uint256 jobId)",
  "function setBudget(uint256 jobId, uint256 amount, bytes optParams)",
  "function fund(uint256 jobId, bytes optParams)",
  "function submit(uint256 jobId, bytes32 deliverable, bytes optParams)",
  "function complete(uint256 jobId, bytes32 reason, bytes optParams)",
  "function getJob(uint256 jobId) view returns ((uint256 id, address client, address provider, address evaluator, string description, uint256 budget, uint256 expiredAt, uint8 status, address hook))",
  "event JobCreated(uint256 indexed jobId, address indexed client, address indexed provider, address evaluator, uint256 expiredAt, address hook)",
]);
export const JOB_STATUS = ["open", "funded", "submitted", "completed", "rejected", "expired"] as const;
export type JobStatus = (typeof JOB_STATUS)[number];

export interface Call {
  to: `0x${string}`;
  data: `0x${string}`;
}

/** A job's budget in USDC's 6-decimal units. At most 1 USDC, and no finer than USDC allows. */
export function budgetUnits(wei: bigint): bigint {
  if (wei <= 0n || wei % TO_UNITS !== 0n) throw new Error("That is not a valid USDC amount.");
  const units = wei / TO_UNITS;
  if (units > MAX_UNITS) throw new Error("A job can hold at most 1 USDC.");
  return units;
}

/** Line breaks and other control characters become spaces. */
const text = (s: string, max: number) =>
  [...s]
    .map((c) => (c < " " ? " " : c))
    .join("")
    .trim()
    .slice(0, max);
const address = (a: string): `0x${string}` => {
  if (!isAddress(a, { strict: false })) throw new Error("That is not a wallet address.");
  return a as `0x${string}`;
};

/** Registers an AI agent identity. The description is public, so it holds only what the caller passes in. */
export function registerAgentCall(about: { name: string; description: string }): Call {
  const json = JSON.stringify({ name: text(about.name, 60) || "Agent", description: text(about.description, 200), agent_type: "merchant-assistant", capabilities: ["chase_unpaid_invoices", "pay_approved_bills"], version: "1.0.0" });
  const uri = "data:application/json;base64," + Buffer.from(json, "utf8").toString("base64");
  return { to: AGENT_IDENTITY, data: encodeFunctionData({ abi: IDENTITY_ABI, functionName: "register", args: [uri] }) };
}

export function createJobCall(p: { provider: string; evaluator: string; expiredAt: bigint; description: string }): Call {
  const description = text(p.description, 160);
  if (description.length < 3) throw new Error("Say what the job is, in a few words.");
  return { to: AGENT_JOBS, data: encodeFunctionData({ abi: JOBS_ABI, functionName: "createJob", args: [address(p.provider), address(p.evaluator), p.expiredAt, description, NO_HOOK] }) };
}
export const setBudgetCall = (jobId: bigint, wei: bigint): Call => ({ to: AGENT_JOBS, data: encodeFunctionData({ abi: JOBS_ABI, functionName: "setBudget", args: [jobId, budgetUnits(wei), "0x"] }) });
/** Lets the jobs contract take exactly this job's budget from the wallet, and no more. */
export const approveBudgetCall = (wei: bigint): Call => ({ to: USDC_ERC20 as `0x${string}`, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [AGENT_JOBS, budgetUnits(wei)] }) });
export const fundJobCall = (jobId: bigint): Call => ({ to: AGENT_JOBS, data: encodeFunctionData({ abi: JOBS_ABI, functionName: "fund", args: [jobId, "0x"] }) });
export const submitJobCall = (jobId: bigint, note: string): Call => ({ to: AGENT_JOBS, data: encodeFunctionData({ abi: JOBS_ABI, functionName: "submit", args: [jobId, keccak256(toHex(text(note, 200) || "done")), "0x"] }) });
export const completeJobCall = (jobId: bigint): Call => ({ to: AGENT_JOBS, data: encodeFunctionData({ abi: JOBS_ABI, functionName: "complete", args: [jobId, keccak256(toHex("deliverable-approved")), "0x"] }) });

/**
 * What a call is, or null when it is not one the app may sign. "money" marks the calls that move USDC out of the
 * wallet: those must be reserved against the hour limit by their caller.
 */
export function allowedCall(call: Call): { kind: string; money: boolean } | null {
  const to = call.to.toLowerCase();
  try {
    if (to === BATCH_CONTRACT.toLowerCase()) {
      const d = decodeFunctionData({ abi: BATCH_ABI, data: call.data });
      const calls = d.args[0];
      if (calls.length < 2 || calls.length > 20) return null;
      for (const c of calls) {
        if (c.target.toLowerCase() !== USDC_ERC20.toLowerCase() || c.allowFailure) return null;
        if (decodeFunctionData({ abi: erc20Abi, data: c.callData }).functionName !== "transfer") return null;
      }
      return { kind: "batch", money: true };
    }
    if (to === AGENT_IDENTITY.toLowerCase()) {
      return decodeFunctionData({ abi: IDENTITY_ABI, data: call.data }).functionName === "register" ? { kind: "register", money: false } : null;
    }
    if (to === AGENT_JOBS.toLowerCase()) {
      const d = decodeFunctionData({ abi: JOBS_ABI, data: call.data });
      if (d.functionName === "createJob") return d.args[4].toLowerCase() === NO_HOOK ? { kind: "createJob", money: false } : null;
      if (d.functionName === "setBudget") return d.args[1] > 0n && d.args[1] <= MAX_UNITS ? { kind: "setBudget", money: false } : null;
      if (d.functionName === "fund") return { kind: "fund", money: true };
      if (d.functionName === "submit" || d.functionName === "complete") return { kind: d.functionName, money: false };
      return null;
    }
    if (to === USDC_ERC20.toLowerCase() || to === STABLEFX_TOKENS.EURC.toLowerCase()) {
      const d = decodeFunctionData({ abi: erc20Abi, data: call.data });
      if (d.functionName !== "approve" || d.args[1] <= 0n) return null;
      const spender = d.args[0].toLowerCase();
      // Agent jobs (USDC only, one job's pay) or Permit2 for one StableFX trade (core/stablefx.ts).
      if (to === USDC_ERC20.toLowerCase() && spender === AGENT_JOBS.toLowerCase()) return d.args[1] <= MAX_UNITS ? { kind: "approve", money: false } : null;
      if (spender === PERMIT2.toLowerCase()) return d.args[1] <= PERMIT2_MAX_UNITS ? { kind: "approve", money: false } : null;
      return null;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Which step a job is waiting for, from what the chain says. Steps cannot be skipped or run out of order:
 * budget (the agent names its price) -> fund (you lock the pay) -> submit (the agent hands in) -> complete (you accept and pay).
 */
export function nextJobStep(job: { status: JobStatus; budgetUnits: bigint }): "budget" | "fund" | "submit" | "complete" | null {
  if (job.status === "open") return job.budgetUnits === 0n ? "budget" : "fund";
  if (job.status === "funded") return "submit";
  if (job.status === "submitted") return "complete";
  return null;
}
