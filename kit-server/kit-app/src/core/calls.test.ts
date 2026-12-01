import assert from "node:assert/strict";
import test from "node:test";
import { decodeFunctionData, encodeFunctionData, erc20Abi } from "viem";
import { USDC_ERC20 } from "../shared/desk.ts";
import { BATCH_ABI, BATCH_CONTRACT, batchCall } from "./batch.ts";
import {
  AGENT_IDENTITY,
  AGENT_JOBS,
  allowedCall,
  approveBudgetCall,
  budgetUnits,
  completeJobCall,
  createJobCall,
  fundJobCall,
  IDENTITY_ABI,
  JOBS_ABI,
  nextJobStep,
  registerAgentCall,
  setBudgetCall,
  submitJobCall,
} from "./calls.ts";

const A = "0x2222222222222222222222222222222222222222";
const B = "0x3333333333333333333333333333333333333333";
const ONE = 10n ** 18n;
const usdc = USDC_ERC20 as `0x${string}`;

test("every call the app builds is one it may sign, and the ones that move money out are marked", () => {
  const built = [
    [batchCall([{ to: A, wei: ONE / 10n }, { to: B, wei: ONE / 10n }]), "batch", true],
    [registerAgentCall({ name: "Shop helper", description: "Chases unpaid invoices" }), "register", false],
    [createJobCall({ provider: A, evaluator: B, expiredAt: 1_900_000_000n, description: "Chase three unpaid invoices" }), "createJob", false],
    [setBudgetCall(7n, ONE / 20n), "setBudget", false],
    [approveBudgetCall(ONE / 20n), "approve", false],
    [fundJobCall(7n), "fund", true],
    [submitJobCall(7n, "all three chased"), "submit", false],
    [completeJobCall(7n), "complete", false],
  ] as const;
  for (const [call, kind, money] of built) assert.deepEqual(allowedCall(call), { kind, money }, kind);
});

test("anything else is refused: other contracts, other functions, a transfer, a wide approval, a hooked job, a batch that is not plain USDC transfers", () => {
  const transfer = encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [A, 5n] });
  const refused = [
    { to: A as `0x${string}`, data: transfer },
    { to: usdc, data: transfer },
    { to: usdc, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [A, 5n] }) },
    { to: usdc, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [AGENT_JOBS, 2_000_000n] }) },
    { to: usdc, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [AGENT_JOBS, 0n] }) },
    { to: AGENT_JOBS, data: encodeFunctionData({ abi: JOBS_ABI, functionName: "createJob", args: [A, B, 1n, "x", A] }) },
    { to: AGENT_JOBS, data: encodeFunctionData({ abi: JOBS_ABI, functionName: "setBudget", args: [1n, 2_000_000n, "0x"] }) },
    { to: AGENT_JOBS, data: transfer },
    { to: AGENT_IDENTITY, data: transfer },
    { to: AGENT_IDENTITY, data: "0x" as const },
    { to: BATCH_CONTRACT, data: encodeFunctionData({ abi: BATCH_ABI, functionName: "aggregate3", args: [[{ target: A, allowFailure: false, callData: transfer }, { target: usdc, allowFailure: false, callData: transfer }]] }) },
    { to: BATCH_CONTRACT, data: encodeFunctionData({ abi: BATCH_ABI, functionName: "aggregate3", args: [[{ target: usdc, allowFailure: true, callData: transfer }, { target: usdc, allowFailure: false, callData: transfer }]] }) },
    { to: BATCH_CONTRACT, data: encodeFunctionData({ abi: BATCH_ABI, functionName: "aggregate3", args: [[{ target: usdc, allowFailure: false, callData: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [A, 5n] }) }, { target: usdc, allowFailure: false, callData: transfer }]] }) },
  ];
  for (const [i, call] of refused.entries()) assert.equal(allowedCall(call), null, "case " + i);
});

test("a job's budget is in USDC's own units, at most 1 USDC, and the approval is for exactly the budget", () => {
  assert.equal(budgetUnits(ONE / 20n), 50_000n);
  assert.equal(budgetUnits(ONE), 1_000_000n);
  assert.throws(() => budgetUnits(ONE + 10n ** 12n), /at most 1 USDC/);
  assert.throws(() => budgetUnits(0n), /valid/);
  assert.throws(() => budgetUnits(5n), /valid/);
  const d = decodeFunctionData({ abi: erc20Abi, data: approveBudgetCall(ONE / 20n).data });
  assert.deepEqual(d.args, [AGENT_JOBS, 50_000n]);
});

test("a job is created with no hook, and what is made public about an agent is only its name and description", () => {
  const job = decodeFunctionData({ abi: JOBS_ABI, data: createJobCall({ provider: A, evaluator: B, expiredAt: 99n, description: "  Chase invoices\n now " }).data });
  assert.deepEqual(job.args, [A, B, 99n, "Chase invoices  now", "0x0000000000000000000000000000000000000000"]);
  assert.throws(() => createJobCall({ provider: "0x12", evaluator: B, expiredAt: 1n, description: "abc" }), /address/);
  assert.throws(() => createJobCall({ provider: A, evaluator: B, expiredAt: 1n, description: " " }), /what the job is/);
  const reg = decodeFunctionData({ abi: IDENTITY_ABI, data: registerAgentCall({ name: "Shop helper", description: "Chases unpaid invoices" }).data });
  const uri = String(reg.args![0]);
  assert.ok(uri.startsWith("data:application/json;base64,"));
  const json = JSON.parse(Buffer.from(uri.split(",")[1]!, "base64").toString("utf8"));
  assert.deepEqual(Object.keys(json).sort(), ["agent_type", "capabilities", "description", "name", "version"]);
  assert.equal(json.name, "Shop helper");
});

test("a job moves one step at a time: price, lock the pay, hand in, accept", () => {
  assert.equal(nextJobStep({ status: "open", budgetUnits: 0n }), "budget");
  assert.equal(nextJobStep({ status: "open", budgetUnits: 50_000n }), "fund");
  assert.equal(nextJobStep({ status: "funded", budgetUnits: 50_000n }), "submit");
  assert.equal(nextJobStep({ status: "submitted", budgetUnits: 50_000n }), "complete");
  for (const status of ["completed", "rejected", "expired"] as const) assert.equal(nextJobStep({ status, budgetUnits: 50_000n }), null);
});
