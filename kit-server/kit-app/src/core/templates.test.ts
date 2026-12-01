import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { encodeFunctionData, erc20Abi } from "viem";
import { USDC_ERC20 } from "../shared/desk.ts";
import { allowedOwnCall, OWN_ABI, ownCall, STEPS, templateArgs, TEMPLATES, type Owned } from "./templates.ts";

const ME = "0x1111111111111111111111111111111111111111";
const A = "0x2222222222222222222222222222222222222222";
const B = "0x3333333333333333333333333333333333333333";
const C1 = "0x4444444444444444444444444444444444444444";
const C2 = "0x5555555555555555555555555555555555555555";
const ONE = 10n ** 18n;
const NOW = 1_800_000_000n;
const owned: Owned[] = [
  { kind: "Escrow", address: C1 },
  { kind: "YesNoMarket", address: C2 },
];

test("the compiled contracts match the templates, and every step the app may take exists in the compiled contract", () => {
  const built = JSON.parse(readFileSync(join(import.meta.dirname, "..", "contracts", "built.json"), "utf8")) as { contracts: Record<string, { abi: { type: string; name?: string }[]; bytecode: string }> };
  assert.deepEqual(Object.keys(built.contracts).sort(), [...TEMPLATES].sort());
  for (const kind of TEMPLATES) {
    const names = built.contracts[kind]!.abi.filter((x) => x.type === "function").map((x) => x.name);
    for (const step of Object.keys(STEPS[kind])) if (step !== "allow") assert.ok(names.includes(step), kind + "." + step);
    assert.match(built.contracts[kind]!.bytecode, /^0x[0-9a-f]{200,}$/);
  }
});

test("each contract is made only with sound values", () => {
  assert.deepEqual(templateArgs("Escrow", { me: ME, other: A, now: NOW, days: 7 }), [USDC_ERC20, ME, A, (NOW + 7n * 86_400n).toString()]);
  assert.throws(() => templateArgs("Escrow", { me: ME, other: ME, now: NOW, days: 7 }), /someone else/);
  assert.throws(() => templateArgs("Escrow", { me: ME, other: A, now: NOW, days: 0 }), /1 and 90 days/);
  assert.throws(() => templateArgs("Escrow", { me: ME, other: "0x12", now: NOW, days: 7 }), /not a wallet address/);
  assert.deepEqual(templateArgs("SplitPayout", { me: ME, other: "", now: NOW, others: [{ to: A, share: 60 }, { to: B, share: 40 }] }), [USDC_ERC20, [A, B], ["60", "40"]]);
  assert.throws(() => templateArgs("SplitPayout", { me: ME, other: "", now: NOW, others: [{ to: A, share: 1 }] }), /between 2 and 10/);
  assert.throws(() => templateArgs("SplitPayout", { me: ME, other: "", now: NOW, others: [{ to: A, share: 1 }, { to: A, share: 1 }] }), /twice/);
  assert.throws(() => templateArgs("SplitPayout", { me: ME, other: "", now: NOW, others: [{ to: A, share: 0 }, { to: B, share: 1 }] }), /whole number/);
  assert.deepEqual(templateArgs("Subscription", { me: ME, other: A, now: NOW, amountWei: ONE / 100n, minutes: 5 }), [USDC_ERC20, ME, A, "10000", "300"]);
  assert.throws(() => templateArgs("Subscription", { me: ME, other: A, now: NOW, amountWei: 2n * ONE, minutes: 5 }), /most is 1 USDC/);
  assert.throws(() => templateArgs("Subscription", { me: ME, other: A, now: NOW, amountWei: ONE / 100n, minutes: 0 }), /period/);
  assert.deepEqual(templateArgs("YesNoMarket", { me: ME, other: "", now: NOW, minutes: 3, question: " Will we launch by Friday? " }), [USDC_ERC20, ME, (NOW + 180n).toString(), "Will we launch by Friday?"]);
  assert.throws(() => templateArgs("YesNoMarket", { me: ME, other: "", now: NOW, minutes: 3, question: "?" }), /question/);
  assert.throws(() => templateArgs("YesNoMarket", { me: ME, other: "", now: NOW, minutes: 1, question: "Will it rain?" }), /between 2 minutes/);
});

test("the app may take only the named steps, only on contracts it made, and only a stake moves money out", () => {
  const escrow = owned[0]!;
  const market = owned[1]!;
  assert.deepEqual(allowedOwnCall(ownCall(escrow, "release"), owned), { kind: "release", money: false });
  assert.deepEqual(allowedOwnCall(ownCall(escrow, "refund"), owned), { kind: "refund", money: false });
  assert.deepEqual(allowedOwnCall(ownCall(market, "allow", { wei: ONE / 50n }), owned), { kind: "allow", money: false });
  assert.deepEqual(allowedOwnCall(ownCall(market, "bet", { wei: ONE / 50n, yes: true }), owned), { kind: "bet", money: true });
  assert.deepEqual(allowedOwnCall(ownCall(market, "resolve", { yes: false }), owned), { kind: "resolve", money: false });
  assert.deepEqual(allowedOwnCall(ownCall(market, "claim"), owned), { kind: "claim", money: false });
  assert.throws(() => ownCall(escrow, "bet", { wei: ONE, yes: true }), /cannot do|not something/);
  assert.throws(() => ownCall(market, "bet", { wei: 2n * ONE, yes: true }), /most is 1 USDC/);
});

test("everything else on an own contract is refused", () => {
  const market = owned[1]!;
  const refused = [
    ownCall({ kind: "Escrow", address: A }, "release"),
    { to: C1 as `0x${string}`, data: encodeFunctionData({ abi: OWN_ABI, functionName: "bet", args: [true, 5n] }) },
    { to: C1 as `0x${string}`, data: encodeFunctionData({ abi: OWN_ABI, functionName: "distribute" }) },
    { to: C2 as `0x${string}`, data: encodeFunctionData({ abi: OWN_ABI, functionName: "bet", args: [true, 2_000_000n] }) },
    { to: C2 as `0x${string}`, data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [A, 5n] }) },
    { to: USDC_ERC20 as `0x${string}`, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [A, 5n] }) },
    { to: USDC_ERC20 as `0x${string}`, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [C1, 5n] }) },
    { to: USDC_ERC20 as `0x${string}`, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [C2, 2_000_000n] }) },
    { to: USDC_ERC20 as `0x${string}`, data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [C2, 5n] }) },
  ];
  for (const [i, call] of refused.entries()) assert.equal(allowedOwnCall(call, owned), null, "case " + i);
  assert.equal(allowedOwnCall(ownCall(market, "claim"), []), null, "a contract the app did not make is never called");
});
