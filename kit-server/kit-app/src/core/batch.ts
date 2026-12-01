/**
 * Paying several people in ONE Arc transaction, through Arc's own batch contract (Multicall3From). Each payee gets a
 * plain USDC transfer from the wallet; if any one fails, none of them happen. Pure: this only builds the call.
 */
import { encodeFunctionData, erc20Abi, isAddress, parseAbi } from "viem";
import { USDC_ERC20 } from "../shared/desk.ts";

/** Arc's batch contract, the same address on testnet and mainnet (Arc docs, contract addresses). */
export const BATCH_CONTRACT = "0x522fAf9A91c41c443c66765030741e4AaCe147D0" as const;
export const BATCH_ABI = parseAbi([
  "struct Call3 { address target; bool allowFailure; bytes callData; }",
  "struct Result { bool success; bytes returnData; }",
  "function aggregate3(Call3[] calls) returns (Result[] returnData)",
]);
/** The wallet's 18-decimal amounts become USDC's 6-decimal units. */
const TO_UNITS = 10n ** 12n;

export function batchCall(payments: readonly { to: string; wei: bigint }[]): { to: typeof BATCH_CONTRACT; data: `0x${string}` } {
  if (payments.length < 2) throw new Error("A batch needs at least two payments.");
  if (payments.length > 20) throw new Error("A batch can hold at most 20 payments.");
  const calls = payments.map((p) => {
    if (!isAddress(p.to, { strict: false })) throw new Error("A payee in the batch is not a wallet address.");
    if (p.wei <= 0n || p.wei % TO_UNITS !== 0n) throw new Error("An amount in the batch is not a valid USDC amount.");
    return { target: USDC_ERC20, allowFailure: false, callData: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [p.to as `0x${string}`, p.wei / TO_UNITS] }) };
  });
  return { to: BATCH_CONTRACT, data: encodeFunctionData({ abi: BATCH_ABI, functionName: "aggregate3", args: [calls] }) };
}
