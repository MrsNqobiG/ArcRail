/**
 * Sample data for the design preview, typed with the app's own shapes (the dashboard report, the live tracker's
 * rows, the pay page's view of a request, settlements), so phase 2 passes real data into the same screens.
 * Amounts sit under the desk's 1 USDC per-transfer cap, as real testnet payments do. Hashes are made up and are
 * never linked to the explorer.
 */
import type { Settlement } from "@/lib/poc/books";
import { usdc } from "@/lib/poc/money";
import type { PipelineRow } from "@/lib/poc/pipeline";
import type { IntentView } from "@/lib/poc/payview";
import type { dashboard } from "@/lib/poc/reports";

const u = (s: string) => usdc(s);
const ws = (s: string) => usdc(s).toString();

/** A fixed "now", so times in the preview read the same on every load and in every screenshot. */
export const NOW = Date.parse("2026-11-28T09:42:00+02:00");
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString();

export const ORG = {
  name: "Thandi's Kitchen",
  place: "Braamfontein, Johannesburg",
  rate: "18.42",
  collectionWallet: "0x7a3f0c4e9b2d41a8c6e05f3b9d27a11c8e4fc21e",
};

const hx = (seed: string) => `0x${seed.repeat(64).slice(0, 64)}`;

export const DASHBOARD: ReturnType<typeof dashboard> = {
  wallets: [
    { code: "1000", name: "Collection wallet (Arc testnet)", live: true, ledger: u("0.412870"), label: "Collection wallet: customers pay in here", toReconcile: 3 },
    { code: "1020", name: "Operating wallet", live: false, ledger: u("0.734512"), label: "Operating wallet: your payouts land here; bills are paid from it", toReconcile: 0 },
    { code: "1010", name: "Operating wallet (demo history)", live: false, ledger: u("12.500000"), label: "Operating wallet (demo history)", toReconcile: 0 },
  ],
  invoicesOwed: {
    draft: { count: 2, total: u("0.640000") },
    awaiting: { count: 3, total: u("0.912437") },
    overdue: { count: 1, total: u("0.185000") },
    ageing: [u("0.912437"), u("0.120000"), u("0.065000"), 0n, 0n],
  },
  billsToPay: {
    draft: { count: 1, total: u("0.090000") },
    awaiting: { count: 2, total: u("0.310000") },
    overdue: { count: 0, total: 0n },
  },
  cash: [
    { month: "2026-06", cashIn: u("1.84"), cashOut: u("0.92") },
    { month: "2026-07", cashIn: u("2.31"), cashOut: u("1.40") },
    { month: "2026-08", cashIn: u("1.97"), cashOut: u("1.12") },
    { month: "2026-09", cashIn: u("2.88"), cashOut: u("1.65") },
    { month: "2026-10", cashIn: u("3.42"), cashOut: u("1.73") },
    { month: "2026-11", cashIn: u("2.66"), cashOut: u("1.21") },
  ],
  watchlist: [
    { code: "4000", name: "Sales", month: u("2.418000"), ytd: u("21.734000") },
    { code: "6000", name: "Operating expenses", month: u("0.840000"), ytd: u("7.912000") },
    { code: "6100", name: "Network fees (gas)", month: u("0.004620"), ytd: u("0.041580") },
    { code: "6200", name: "Software and subscriptions", month: u("0.150000"), ytd: u("1.650000") },
  ],
  performance: { income: u("2.418000"), expenses: u("0.994620"), netProfit: u("1.423380"), debtorDays: 11 },
  vatDue: u("0.185730"),
  forecast: { incoming: u("1.097437"), outgoing: u("0.310000") },
  risk: { held: 1, blocked: 0 },
  exceptions: 2,
  lastClose: { id: "cl_0031", at: at(17 * 60), onChain: ws("0.412870"), ledger: ws("0.412870"), difference: "0", ok: true },
};

export const NETWORK = { block: "18,204,331", gasGwei: "20.0", rpc: "rpc.testnet.arc.network" };

/** The live tracker: one payout in flight, one part paid with a flag, one finished, one bill payment. */
export const PIPELINE: PipelineRow[] = [
  {
    id: "pi_00142",
    kind: "request",
    title: "INV-0042 · Lindiwe Mokoena, catering deposit",
    amount: ws("0.250437"),
    stages: [
      { key: "requested", label: "Requested", done: true, at: at(9) },
      { key: "paid", label: "Paid on chain", done: true, at: at(3), tx: hx("9c41e2") },
      { key: "matched", label: "Matched", done: true, at: at(3), tx: hx("9c41e2"), note: "by tag" },
      { key: "fee", label: "Fee taken", done: true, at: at(2), note: "0.003756 USDC" },
      { key: "payout", label: "Payout sent", done: false },
      { key: "settled", label: "Settled", done: false },
    ],
    current: "payout",
    status: "Paying out to the merchant",
    flags: [],
    since: new Date(NOW - 42_000).toISOString(),
    lastAt: at(2),
    inProgress: true,
    txs: [hx("9c41e2")],
  },
  {
    id: "pi_00141",
    kind: "request",
    title: "INV-0041 · Sipho Ndlovu, lunch order",
    amount: ws("0.180212"),
    stages: [
      { key: "requested", label: "Requested", done: true, at: at(48) },
      { key: "paid", label: "Paid on chain", done: true, at: at(31), tx: hx("3fa07b") },
      { key: "matched", label: "Matched", done: false },
      { key: "fee", label: "Fee taken", done: false },
      { key: "payout", label: "Payout sent", done: false },
      { key: "settled", label: "Settled", done: false },
    ],
    current: "matched",
    status: "Part paid: waiting for the rest",
    flags: [{ kind: "partly_paid", text: "0.090106 of 0.180212 USDC received. Matching waits for the rest." }],
    since: at(31),
    lastAt: at(31),
    inProgress: true,
    txs: [hx("3fa07b")],
  },
  {
    id: "pi_00140",
    kind: "request",
    title: "INV-0040 · Ayesha Patel, birthday cake",
    amount: ws("0.118949"),
    stages: [
      { key: "requested", label: "Requested", done: true, at: at(140) },
      { key: "paid", label: "Paid on chain", done: true, at: at(121), tx: hx("7c6a02") },
      { key: "matched", label: "Matched", done: true, at: at(121), tx: hx("7c6a02"), note: "by tag" },
      { key: "fee", label: "Fee taken", done: true, at: at(121), note: "0.001784 USDC" },
      { key: "payout", label: "Payout sent", done: true, at: at(120), tx: hx("8f1ae7") },
      { key: "settled", label: "Settled", done: true, at: at(120) },
    ],
    current: "done",
    status: "Settled",
    flags: [],
    since: at(120),
    lastAt: at(120),
    inProgress: false,
    txs: [hx("7c6a02"), hx("8f1ae7")],
  },
];

export const SETTLEMENTS: Settlement[] = [
  { id: "stl_0125", receiptTx: hx("9c41e2"), intentId: "pi_00142", gross: ws("0.250437"), fee: ws("0.003756"), net: ws("0.246681"), status: "sending", queuedAt: at(2), sendingAt: new Date(NOW - 42_000).toISOString() },
  { id: "stl_0124", receiptTx: hx("d4d22e"), intentId: "pi_00126", gross: ws("0.018756"), fee: ws("0.000281"), net: ws("0.018475"), status: "queued", reason: "Hourly cap reached: 5 of 5 USDC sent this hour. Frees at 10:00.", queuedAt: at(36) },
  { id: "stl_0123", receiptTx: hx("7c6a02"), intentId: "pi_00140", gross: ws("0.118949"), fee: ws("0.001784"), net: ws("0.117165"), status: "settled", txHash: hx("8f1ae7"), queuedAt: at(121), settledAt: at(120) },
];

/** Sale numbers for the settlements' "For" column. */
export const FOR: Record<string, string> = { pi_00142: "INV-0042", pi_00126: "Market stall", pi_00140: "INV-0040" };

/** The pay page, before and after: the same request read twice. */
export const INTENT_OPEN: IntentView = {
  id: "pi_00143",
  feeBp: 150,
  rand: null,
  merchant: ORG.name,
  label: "INV-0043",
  invoiceNumber: "INV-0043",
  invoiceStatus: "awaiting_payment",
  items: ["Flat white", "Chicken mayo toastie"],
  amount: ws("0.120437"),
  due: ws("0.120437"),
  paid: "0",
  tag: 437,
  wallet: ORG.collectionWallet,
  status: "open",
  expiresAt: new Date(NOW + 47 * 60_000).toISOString(),
  last: null,
  settlement: null,
};

export const INTENT_PAID: IntentView = {
  ...INTENT_OPEN,
  invoiceStatus: "paid",
  paid: ws("0.120437"),
  status: "paid",
  last: { txHash: hx("b81d55"), outcome: "matched", rule: "exact match", at: at(1) },
  settlement: { gross: ws("0.120437"), fee: ws("0.001806"), net: ws("0.118631"), feeBp: 150, status: "settled", txHash: hx("2e09f4"), reason: null },
};

/** The tracker's row for the paid request, as the pay page would show it. */
export const PAID_ROW: PipelineRow = {
  ...PIPELINE[2]!,
  id: "pi_00143",
  title: "INV-0043",
  amount: ws("0.120437"),
  stages: PIPELINE[2]!.stages.map((s) => ({ ...s, at: at(1), tx: s.tx ? (s.key === "payout" ? hx("2e09f4") : hx("b81d55")) : undefined, note: s.key === "fee" ? "0.001806 USDC" : s.note })),
};
