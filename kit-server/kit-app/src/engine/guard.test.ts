/** The engine rule, enforced: only kit.server.ts may touch the kit, a key or a wallet client. */
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import test from "node:test";

const SRC = join(import.meta.dirname, "..");
const ENGINE = "engine/kit.server.ts";
const SEAM = "shared/desk.ts";
/** Browser-only: shows Circle's card top-up widget. It holds no key and cannot move the wallet's money. */
const WIDGET = "engine/onramp.widget.ts";
/** Engine functions that send money out. Each must be reserved against the hour limit by its caller. */
const CAPPED = ["sendPayout", "swapTokens", "depositShared", "spendShared", "bridgeIn", "earnDeposit", "repayLoan", "closeLoan", "bridgeOut", "depositFromChain", "depositForAccount", "earnDepositFrom", "takeCollateral", "batchSend", "jobFund", "ownStake"];
/** Engine functions that bring money back to the wallet. These, and only these, are not counted against the limit. */
const NO_CAP = ["earnWithdraw", "openLoan", "borrowMore", "claimVaultRewards", "recoveryStart", "recoveryFinish"];
/** Engine functions that sign but move no money. */
const NO_MONEY = ["setDelegate", "addCollateral", "resumeHeld", "agentSign", "ownSign", "deployTemplate"];
const SHARED_CALLS = ["addDelegate", "deposit", "depositFor", "estimateDeposit", "estimateSpend", "getBalances", "getDelegateStatus", "initiateRemoveFund", "removeDelegate", "removeFund", "spend"];
const MONEY = new RegExp([...CAPPED, ...NO_CAP, ...NO_MONEY].join("|"));
const EARN_CALLS = ["claimRewards", "deposit", "exploreVaults", "getClaimRewardsQuote", "getCrossChainDepositStatus", "getDepositQuote", "getPosition", "getWithdrawalQuote", "retry", "withdraw"];
const BORROW_CALLS = ["addCollateral", "borrow", "closeLoan", "exploreMarkets", "getAddCollateralQuote", "getBorrowQuote", "getCloseLoanQuote", "getLoans", "getRepayQuote", "getWithdrawCollateralRepayIfNeededQuote", "repay", "retry", "withdrawCollateralRepayIfNeeded"];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return files(p);
    return /\.(ts|tsx)$/.test(name) && !name.endsWith(".test.ts") && name !== "routeTree.gen.ts"
      ? [p]
      : [];
  });
}
const rel = (p: string) => relative(SRC, p).replaceAll("\\", "/");
const all = files(SRC).map((p) => ({ path: rel(p), text: readFileSync(p, "utf8") }));

const SIGNING = [
  /@circle-fin\//,
  /viem\/accounts/,
  /createWalletClient/,
  /privateKeyToAccount/,
  /ARC_KIT_KEY/,
  /loadEnvFile/,
];

test("only the engine file imports the kit, a key helper or a wallet client", () => {
  assert.ok(all.some((f) => f.path === ENGINE), "engine file exists");
  for (const f of all.filter((f) => f.path !== ENGINE && f.path !== WIDGET)) {
    for (const bad of SIGNING) assert.ok(!bad.test(f.text), `${f.path} must not use ${bad}`);
  }
});

test("the card top-up widget is the one browser file that may load the kit, and it can only show the widget", () => {
  const widget = all.find((f) => f.path === WIDGET);
  assert.ok(widget, "widget file exists");
  const imports = [...widget.text.matchAll(/(?:from|import\()\s*"(@circle-fin\/[^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(imports)], ["@circle-fin/app-kit"]);
  for (const bad of [...SIGNING.slice(1), /adapter/i, /apiKey/, /entitySecret/, /\.(send|swap|bridge|spend|deposit)\(/, /unifiedBalance/, /process\.env/]) {
    assert.ok(!bad.test(widget.text), `${WIDGET} must not use ${bad}`);
  }
  for (const f of all.filter((f) => f.path !== WIDGET && !f.path.startsWith("routes/"))) {
    assert.ok(!/onramp\.widget/.test(f.text), `${f.path} must not load the widget file`);
  }
});

test("desk code is reached only through the seam, and the seam lists pure modules only", () => {
  for (const f of all.filter((f) => f.path !== SEAM)) {
    assert.ok(!/["'](\.\.\/)+src\//.test(f.text), `${f.path} must import desk code via shared/desk.ts`);
  }
  const seam = all.find((f) => f.path === SEAM)!.text;
  const from = [...seam.matchAll(/from "([^"]+)"/g)].map((m) => m[1]!);
  assert.ok(from.length > 0);
  for (const p of from) {
    assert.ok(!/\.server\.ts$/.test(p), `${p}: no server modules in the seam`);
    assert.ok(!/treasury|keystore|circle|journal|resume|sendlock/.test(p), `${p}: desk engine code is not reused`);
  }
});

test("the chain reader cannot sign and does not reach the engine", () => {
  const chain = all.find((f) => f.path === "chain/read.server.ts");
  assert.ok(chain, "chain reader exists");
  assert.ok(!/engine\//.test(chain.text));
  assert.ok(/createPublicClient/.test(chain.text));
});

test("only the server actions module calls the engine's money functions", () => {
  for (const f of all.filter((f) => f.path !== ENGINE && f.path !== "server/actions.ts")) {
    assert.ok(!MONEY.test(f.text), `${f.path} must not call the engine's money functions`);
  }
});

test("every engine money function is reserved against the hour limit by its caller", () => {
  const actions = all.find((f) => f.path === "server/actions.ts")!.text;
  for (const fn of CAPPED) {
    const calls = [...actions.matchAll(new RegExp(`await ${fn}\\(`, "g"))];
    assert.ok(calls.length > 0, `${fn} is used`);
    for (const c of calls) {
      const before = actions.slice(Math.max(0, c.index - 400), c.index);
      // takeCapNow (server/actions.ts) reads the chain, then calls takeCap: the same reservation.
      assert.ok(/takeCap(Now)?\(/.test(before), `${fn} must come right after takeCap`);
    }
  }
});

test("every bridge has Arc at one end and this wallet's own address at the other; no recipient can be passed in", () => {
  const engine = all.find((f) => f.path === ENGINE)!.text;
  const calls = [...engine.matchAll(/\.bridge\(/g)].map((c) => engine.slice(c.index, c.index + 300));
  assert.equal(calls.length, 2, "exactly two bridge calls: in and out");
  assert.equal(calls.filter((c) => /to: \{ chain: CHAIN, /.test(c)).length, 1, "one bridges into Arc");
  assert.equal(calls.filter((c) => /from: await source\(CHAIN\), /.test(c)).length, 1, "one bridges out of Arc");
  for (const c of calls) assert.match(c, /recipientAddress: me\.address, /, "the recipient is always this wallet");
  assert.equal([...engine.matchAll(/\.spend\(/g)].length, 1, "exactly one shared-balance payment call");
});

test("the engine uses only the named shared-balance calls", () => {
  const engine = all.find((f) => f.path === ENGINE)!.text;
  const used = [...new Set([...engine.matchAll(/\.unifiedBalance\.(\w+)/g)].map((m) => m[1]!))].sort();
  assert.deepEqual(used, SHARED_CALLS);
});

test("only the one resume function may ask the kit to pick an action up again, and fee settings at Circle are never changed", () => {
  const engine = all.find((f) => f.path === ENGINE)!.text;
  const start = engine.indexOf("export async function resumeHeld(");
  assert.ok(start > 0, "resumeHeld exists");
  const end = engine.indexOf("\n}\n", start);
  const outside = engine.slice(0, start) + engine.slice(end);
  for (const bad of [/retryBridge\(/, /\.retry\(/, /IntegratorConfig/, /setCustomFeePolicy/]) {
    assert.ok(!bad.test(outside), "outside resumeHeld the engine must not use " + bad);
  }
});

test("the app signs a contract call directly in exactly one place, and only calls that core/calls.ts recognises", () => {
  const engine = all.find((f) => f.path === ENGINE)!.text;
  const start = engine.indexOf("async function circleCall(");
  assert.ok(start > 0, "circleCall exists");
  const body = engine.slice(start, engine.indexOf("\n}\n", start));
  assert.equal([...engine.matchAll(/createContractExecutionTransaction\(/g)].length, 1, "exactly one direct contract call in the engine");
  assert.match(body, /createContractExecutionTransaction\(/, "and it is inside circleCall");
  assert.ok(body.indexOf("if (!allowedCall(call) && !allowedOwnCall(call, owned)) throw") > 0 && body.indexOf("if (!allowedCall(call) && !allowedOwnCall(call, owned)) throw") < body.indexOf("createContractExecutionTransaction("), "every call is checked before it is signed");
  assert.match(body, /contractAddress: call\.to, callData: call\.data, /, "what is signed is exactly what was checked");
  assert.ok(!/abiFunctionSignature|createTransaction\(|signTransaction|signMessage/.test(engine), "no other way to sign or call through Circle directly");
  assert.ok(!/signTypedData/.test(engine.replace("async function sfxSign(", "").replace(/client\.signTypedData\(\{ walletAddress: s\.address, blockchain: "ARC-TESTNET", data: JSON\.stringify\(td\)/, "")), "typed data is signed only in sfxSign, StableFX's checked signer");
  assert.equal([...engine.matchAll(/circleCall\(/g)].length, 8, "circleCall is used only by batchSend, jobFund (twice), agentSign, ownSign, ownStake and the StableFX Permit2 approval");
  assert.equal([...engine.matchAll(/\.deployContract\(/g)].length, 1, "exactly one place puts a contract on Arc");
  assert.match(engine, /const code = built\.contracts\[kind\];/, "and its code comes from the compiled templates by name");
  assert.match(engine, /abiJson: JSON\.stringify\(code\.abi\), bytecode: code\.bytecode, /, "never from the caller");
  assert.match(engine, /export async function ownSign\([^)]*\)[^{]*\{\n {2}if \(allowedOwnCall\(call, owned\)\?\.money !== false\) return/, "the no-money door for own contracts refuses steps that move money");
  assert.match(engine, /export async function agentSign\([^)]*\)[^{]*\{\n {2}if \(allowedCall\(call\)\?\.money !== false\) return/, "the no-money door refuses calls that move money");
  const batch = all.find((f) => f.path === "core/batch.ts")!.text;
  assert.equal([...batch.matchAll(/functionName: "(\w+)"/g)].map((m) => m[1]).join(","), "transfer,aggregate3", "the batch can only transfer");
  assert.match(batch, /target: USDC_ERC20, allowFailure: false/, "only USDC, and all or nothing");
});

test("only the engine reads the StableFX key, it only ever talks to Circle's sandbox, and it signs only checked messages", () => {
  for (const f of all.filter((f) => f.path !== ENGINE)) assert.ok(!/CIRCLE_STABLEFX_API_KEY|env\.stablefx|api-sandbox\.circle\.com/.test(f.text), f.path + " must not touch the StableFX key or API");
  const engine = all.find((f) => f.path === ENGINE)!.text;
  assert.match(engine, /const STABLEFX_API = "https:\/\/api-sandbox\.circle\.com\/v1\/exchange\/stablefx";/, "sandbox only");
  assert.ok(!/api\.circle\.com\/v1\/exchange/.test(engine.replace("api-sandbox.circle.com", "")), "never the live StableFX API");
  const paths = [...engine.matchAll(/sfx\("(POST|GET)", "([^"]+)"/g)].map((m) => m[1] + " " + m[2]);
  assert.deepEqual([...new Set(paths)].sort(), ["GET /trades", "GET /trades/", "POST /fund", "POST /quotes", "POST /signatures/funding/presign", "POST /trades"], "quotes, trades, funding, trade status and the read-only trade list only");
  assert.equal([...engine.matchAll(/STABLEFX_API \+/g)].length, 1, "every StableFX call goes through sfx()");
  assert.match(engine, /type: "reference"/, "the price-only quote commits nothing");
  // Typed data is signed in one place, and each signature is preceded by its check in core/stablefx.ts.
  assert.equal([...engine.matchAll(/\.signTypedData\(/g)].length, 1, "one place signs typed data");
  const run = engine.slice(engine.indexOf("export async function stableFxTrade("));
  assert.ok(run.length > 0 && run.indexOf("checkTradeSign(") < run.indexOf("sfxSign(") && run.indexOf("checkFundingSign(") < run.lastIndexOf("sfxSign("), "each message is checked before it is signed");
});

test("the engine uses only the named earn and borrow calls", () => {
  const engine = all.find((f) => f.path === ENGINE)!.text;
  const used = (ns: string) => [...new Set([...engine.matchAll(new RegExp(`\\.${ns}\\.(\\w+)`, "g"))].map((m) => m[1]!))].sort();
  assert.deepEqual(used("earn"), EARN_CALLS, "earn calls");
  assert.deepEqual(used("borrow"), BORROW_CALLS, "borrow calls");
});

test("money coming back to the wallet is the only kind that skips the hour limit, and each case is named", () => {
  const actions = all.find((f) => f.path === "server/actions.ts")!.text;
  for (const fn of [...NO_CAP, ...NO_MONEY]) assert.ok(new RegExp(`await ${fn}\\(`).test(actions), `${fn} is used`);
});
