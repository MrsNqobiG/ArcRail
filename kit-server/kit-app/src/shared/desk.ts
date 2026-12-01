/**
 * The one seam to code reused from the desk. Only pure, engine-free modules may be listed here
 * (the guard test checks this): money, caps, the hour ledger, the Memo exception and chain constants.
 */
export { ONE, MICRO, usdc, fmt, fmtExact } from "../../../src/lib/poc/money.ts";
export {
  MAX_TRANSFER_WEI,
  HOUR_CAP_WEI,
  GAS_RESERVE_WEI,
  MIN_TRANSFER_WEI,
} from "../../../src/lib/arcrail/policy.ts";
export { kitAmount, fileLedger, HourWindow, kitSigner } from "../../../src/lib/poc/kits.ts";
export {
  MEMO_CONTRACT,
  USDC_ERC20,
  NATIVE_USDC_EMITTER,
  memoIdFrom,
  encodeMemoPayment,
} from "../../../src/lib/arcrail/memo.ts";
export {
  ARC_TESTNET_CHAIN_ID,
  ARC_EXPLORER,
  ARC_FAUCET,
  ARC_RPCS,
  arcTestnet,
} from "../../../src/lib/arcrail/arc-chain.ts";
export { sameOrigin } from "../../../src/lib/arcrail/origin.ts";
export {
  emptyBooks,
  assess,
  post,
  balance,
  nextId,
  outstanding,
  refreshStatus,
  createSales,
  approveSales,
  voidSales,
  createPurchase,
  approvePurchase,
  billNotPayable,
  recordBillPayment,
  type Books as DeskBooks,
  type Contact as DeskContact,
  type SalesDoc as DeskSales,
  type PurchaseDoc as DeskPurchase,
} from "../../../src/lib/poc/books.ts";
export { profitLoss, balanceSheet, trialBalance, aged } from "../../../src/lib/poc/reports.ts";
