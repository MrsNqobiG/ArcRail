/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * Compiles contracts/ArcRail.sol and writes src/contracts/built.json (ABI + bytecode per contract).
 * Run by hand after changing the Solidity:  node scripts/compile-contracts.cjs
 * The app reads built.json; it never compiles at run time.
 */
const fs = require("fs");
const path = require("path");
const solc = require("solc");

const source = fs.readFileSync(path.join(__dirname, "..", "contracts", "ArcRail.sol"), "utf8");
const input = {
  language: "Solidity",
  sources: { "ArcRail.sol": { content: source } },
  settings: { optimizer: { enabled: true, runs: 200 }, evmVersion: "paris", outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } } },
};
const out = JSON.parse(solc.compile(JSON.stringify(input)));
const errors = (out.errors || []).filter((e) => e.severity === "error");
for (const e of out.errors || []) console.log(e.severity + ": " + e.formattedMessage);
if (errors.length) process.exit(1);
const built = { compiler: solc.version(), evmVersion: "paris", contracts: {} };
for (const [name, c] of Object.entries(out.contracts["ArcRail.sol"])) {
  if (name === "IUSDC") continue;
  built.contracts[name] = { abi: c.abi, bytecode: "0x" + c.evm.bytecode.object };
}
fs.mkdirSync(path.join(__dirname, "..", "src", "contracts"), { recursive: true });
fs.writeFileSync(path.join(__dirname, "..", "src", "contracts", "built.json"), JSON.stringify(built, null, 1) + "\n");
console.log("built: " + Object.keys(built.contracts).join(", ") + " with solc " + built.compiler);
