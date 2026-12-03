/**
 * The books: invoices, bills, receipts and the app's own money moves, on the desk's tested ledger (reused through
 * shared/desk.ts, not rewritten). Pure. Every function here changes the Books object it is given, so callers work on
 * a fresh copy read inside the lock and save only when the function returns.
 *
 * Three gaps the desk had are closed here, each with a test: a pay link is refused for an invoice that is void or
 * paid; a bill cannot be paid before it is approved; and a payment for a void invoice is never booked as a sale.
 */
import { isAddress } from "viem";
import {
  assess,
  approvePurchase,
  approveSales,
  balance,
  billNotPayable,
  createPurchase,
  createSales,
  emptyBooks,
  MAX_TRANSFER_WEI,
  nextId,
  outstanding,
  post,
  recordBillPayment,
  refreshStatus,
  usdc,
  voidSales,
  type DeskBooks,
  type DeskContact,
  type DeskPurchase,
  type DeskSales,
} from "../shared/desk.ts";

export type Books = DeskBooks;

/** Accounts this app adds to the desk's chart: the other places its own money sits, and pay-outs with no bill yet. */
const EXTRA = [
  { code: "1050", name: "Shared balance (other chains)", type: "asset" as const },
  { code: "1070", name: "Vaults", type: "asset" as const },
  { code: "1080", name: "Euros and test Bitcoin, at cost", type: "asset" as const },
  { code: "1090", name: "Loan wallet", type: "asset" as const },
  { code: "1095", name: "On its way to or from other chains", type: "asset" as const },
  { code: "1097", name: "Locked for agent jobs", type: "asset" as const },
  { code: "6900", name: "Pay-outs to be explained", type: "expense" as const },
];
const WALLET = "1000";

const booked = (b: Books, ref: string) => b.entries.some((e) => e.ref === ref);
const amountOf = (raw: string): bigint => {
  let wei: bigint;
  try {
    wei = usdc(raw);
  } catch {
    throw new Error("Enter an amount with at most 6 decimals.");
  }
  if (wei <= 0n || wei > 1_000_000n * 10n ** 18n) throw new Error("Enter an amount above zero.");
  return wei;
};

/** New books for a wallet. What it holds today goes in as the owner's money, so the ledger ties from the first day. */
export function openBooks(wallet: string, walletWei: bigint, date: string): Books {
  const b = emptyBooks(wallet);
  b.org.name = "My business";
  b.accounts.find((a) => a.code === WALLET)!.name = "Arc wallet";
  for (const a of EXTRA) if (!b.accounts.some((x) => x.code === a.code)) b.accounts.push({ ...a });
  if (walletWei > 0n) post(b, "Opening balance: what the wallet held when the books started", [{ account: WALLET, amount: walletWei }, { account: "3000", amount: -walletWei }], "opening", date);
  return b;
}

export function addContact(b: Books, p: { name: string; kind: "customer" | "supplier"; wallet?: string }): DeskContact {
  const name = p.name.trim().slice(0, 80);
  if (!name) throw new Error("Enter a name.");
  const wallet = p.wallet?.trim();
  if (wallet && (!isAddress(wallet, { strict: false }) || /^0x0{40}$/.test(wallet))) throw new Error("That is not a wallet address.");
  const c: DeskContact = { id: nextId(b, "con"), name, kind: p.kind, ...(wallet ? { wallet: wallet.toLowerCase() } : {}) };
  b.contacts.push(c);
  return c;
}

/** Creates an invoice and issues it: the customer now owes it. */
export function newInvoice(b: Books, p: { contactId: string; description: string; amount: string; dueDate: string; date?: string }): DeskSales {
  const line = { description: p.description.trim().slice(0, 120) || "Sale", qty4: "10000", unit: amountOf(p.amount).toString(), vatBp: 0, account: "4000" };
  const doc = createSales(b, { kind: "invoice", contactId: p.contactId, lines: [line], dueDate: p.dueDate, issueDate: p.date });
  return approveSales(b, doc.id, p.date);
}

export function voidInvoice(b: Books, id: string): DeskSales {
  return voidSales(b, id);
}

/** null when a pay link may be made for this invoice; otherwise why not. A void or paid invoice never gets one. */
export function invoicePayable(b: Books, id: string): string | null {
  const d = b.sales.find((s) => s.id === id && s.kind === "invoice");
  if (!d) return "No such invoice.";
  if (d.status === "void") return `${d.number} is void. It cannot be paid.`;
  if (d.status === "paid" || outstanding(d) <= 0n) return `${d.number} is already paid.`;
  if (d.status === "draft" || d.status === "awaiting_approval") return `${d.number} has not been issued yet.`;
  return null;
}

/**
 * Books money that arrived in the wallet, once per transaction. For an invoice that can still be paid it settles what
 * is owed; anything beyond that is a customer credit. Money with no invoice, or for a void or paid invoice, waits in
 * suspense: it is never counted as a sale.
 */
export function bookReceipt(b: Books, p: { txHash: string; valueWei: bigint; invoiceId: string | null; date: string }): boolean {
  const ref = "rcpt:" + p.txHash;
  if (booked(b, ref) || p.valueWei <= 0n) return false;
  const inv = p.invoiceId && invoicePayable(b, p.invoiceId) === null ? b.sales.find((s) => s.id === p.invoiceId)! : null;
  if (!inv) {
    post(b, "Money in, not matched to an invoice", [{ account: WALLET, amount: p.valueWei }, { account: "2150", amount: -p.valueWei }], ref, p.date);
    return true;
  }
  const due = outstanding(inv);
  const toInvoice = p.valueWei <= due ? p.valueWei : due;
  const extra = p.valueWei - toInvoice;
  post(b, `Payment for ${inv.number}`, [{ account: WALLET, amount: p.valueWei }, { account: "1100", amount: -toInvoice }, ...(extra > 0n ? [{ account: "2200", amount: -extra }] : [])], ref, p.date);
  inv.paid = (BigInt(inv.paid) + toInvoice).toString();
  refreshStatus(b, inv, p.date);
  return true;
}

/** Creates a bill. Approved straight away unless `approve` is false, in which case it stays a draft and cannot be paid. */
export function newBill(b: Books, p: { contactId: string; description: string; amount: string; dueDate: string; date?: string; approve?: boolean }): DeskPurchase {
  const line = { description: p.description.trim().slice(0, 120) || "Purchase", qty4: "10000", unit: amountOf(p.amount).toString(), vatBp: 0, account: "6000" };
  const doc = createPurchase(b, { kind: "bill", contactId: p.contactId, lines: [line], dueDate: p.dueDate, issueDate: p.date });
  return p.approve === false ? doc : approvePurchase(b, doc.id, p.date);
}

export function approveBill(b: Books, id: string): DeskPurchase {
  return approvePurchase(b, id);
}

export type BillCheck = { ok: true; id: string; number: string; to: `0x${string}`; wei: bigint; kit: string; message?: undefined } | { ok: false; message: string };

/** Whether a bill can be paid now: approved, still owing, at most 1 USDC, and the supplier has a wallet address. */
export function billPayable(b: Books, id: string): BillCheck {
  const d = b.purchases.find((x) => x.id === id);
  if (!d) return { ok: false, message: "No such bill." };
  const why = billNotPayable(d);
  if (why) return { ok: false, message: why };
  const wei = outstanding(d);
  if (wei <= 0n) return { ok: false, message: `${d.number} is already paid. Nothing was sent.` };
  if (wei > MAX_TRANSFER_WEI) return { ok: false, message: `${d.number} is more than 1 USDC, the limit for one action. Nothing was sent.` };
  const to = b.contacts.find((c) => c.id === d.contactId)?.wallet;
  if (!to || !isAddress(to, { strict: false })) return { ok: false, message: "This supplier has no wallet address yet. Add one first. Nothing was sent." };
  const micro = wei / 10n ** 12n;
  return { ok: true, id: d.id, number: d.number, to: to as `0x${string}`, wei, kit: `${micro / 1_000_000n}.${(micro % 1_000_000n).toString().padStart(6, "0")}` };
}

/** Records that an approved bill was paid in full from the wallet. Throws for a bill that is not payable. */
export function payBill(b: Books, id: string, txHash: string, date: string): void {
  const d = b.purchases.find((x) => x.id === id);
  if (!d) throw new Error("No such bill.");
  const why = billNotPayable(d);
  if (why) throw new Error(why);
  recordBillPayment(b, id, outstanding(d), WALLET, txHash, date);
}

/** The transaction behind each paid bill. A batch is several transactions, and each one paid its own network fee. */
export const billHashes = (b: Books): string[] => b.purchases.flatMap((d) => (d.status === "paid" && d.txHash ? [d.txHash] : []));

/** Several bills paid as one action: at most 1 USDC in all, every bill payable, none listed twice. */
export function reviewBatch(b: Books, ids: readonly string[]): { ok: true; totalWei: bigint; payments: Extract<BillCheck, { ok: true }>[]; message?: undefined } | { ok: false; message: string } {
  if (ids.length === 0) return { ok: false, message: "Pick at least one bill." };
  if (new Set(ids).size !== ids.length) return { ok: false, message: "A bill is listed twice." };
  const payments: Extract<BillCheck, { ok: true }>[] = [];
  for (const id of ids) {
    const c = billPayable(b, id);
    if (!c.ok) return { ok: false, message: c.message };
    payments.push(c);
  }
  const totalWei = payments.reduce((t, p) => t + p.wei, 0n);
  if (totalWei > MAX_TRANSFER_WEI) return { ok: false, message: "Together these come to more than 1 USDC, the limit for one action. Pick fewer." };
  return { ok: true, totalWei, payments };
}

/** A pay-out that was not for a bill: booked once, to an account that asks to be explained. */
export function bookPayout(b: Books, p: { id: string; wei: bigint; txHash?: string; date: string }): boolean {
  const ref = "pay:" + p.id;
  if (booked(b, ref) || p.wei <= 0n) return false;
  post(b, "Pay-out with no bill" + (p.txHash ? " " + p.txHash.slice(0, 10) : ""), [{ account: "6900", amount: p.wei }, { account: WALLET, amount: -p.wei }], ref, p.date);
  return true;
}

/** Adds any account this app has gained since the books were opened. Safe to run every time. */
export function ensureAccounts(b: Books): void {
  for (const a of EXTRA) if (!b.accounts.some((x) => x.code === a.code)) b.accounts.push({ ...a });
}

/** Which two accounts a finished money move goes between: [money leaves, money arrives]. */
const MOVES: Record<string, readonly [string, string]> = {
  deposit: [WALLET, "1050"],
  "earn-in": [WALLET, "1070"],
  "earn-out": ["1070", WALLET],
  "loan-fund": [WALLET, "1090"],
  "loan-sweep": ["1090", WALLET],
  "bridge-out": [WALLET, "1095"],
  "bridge-in": ["1095", WALLET],
  "deposit-from": ["1095", "1050"],
  "earn-from": ["1095", "1070"],
  // Money put into someone else's shared balance has left the business; what it was for is explained later.
  "deposit-for": [WALLET, "6900"],
  // An agent job: the pay is locked when the job is funded and becomes a cost when the work is accepted.
  "job-fund": [WALLET, "1097"],
  "job-complete": ["1097", "6000"],
  // A stake in one of your own markets has left the wallet; winnings come back as money in, to be explained.
  "contract-bet": [WALLET, "6900"],
};

/**
 * Books one of the app's own finished money moves as a move between its own pockets, once. A swap that spends USDC
 * is booked at what was paid. Moves that carry no USDC, or are not finished, are not booked.
 */
export function bookAction(b: Books, a: { id: string; kind: string; wei: string; status: string; createdAt: number; tokenIn?: string; to?: string }): boolean {
  const ref = "act:" + a.id;
  const wei = BigInt(a.wei);
  if (a.status !== "done" || wei <= 0n || booked(b, ref)) return false;
  const date = new Date(a.createdAt).toISOString().slice(0, 10);
  let move = MOVES[a.kind];
  if (a.kind === "swap" && a.tokenIn === "USDC") move = [WALLET, "1080"];
  if (a.kind === "spend") move = ["1050", a.to?.toLowerCase() === b.org.collectionWallet ? WALLET : "6900"];
  if (!move) return false;
  const [from, to] = move;
  // A pocket filled before the books were opened holds less in the books than comes back out of it. That part was the
  // owner's money all along, so it is booked as such and the pocket never goes below nothing.
  const held = from === WALLET ? wei : balance(b, from) > 0n ? balance(b, from) : 0n;
  const short = held < wei ? wei - held : 0n;
  const lines = [{ account: to, amount: wei }, { account: from, amount: -(wei - short) }, { account: "3000", amount: -short }].filter((l) => l.amount !== 0n);
  post(b, "Own money moved: " + a.kind, lines, ref, date);
  return true;
}

/**
 * A pocket can never hold less than nothing. If one shows a minus, money came out of it that was put in before the
 * books were opened: that part is booked as the owner's money. Returns how many pockets were put right.
 */
export function settlePockets(b: Books, date: string): number {
  let fixed = 0;
  for (const account of ["1050", "1070", "1080", "1090", "1095", "1097"]) {
    const held = balance(b, account);
    if (held >= 0n) continue;
    const n = b.entries.filter((e) => e.ref?.startsWith("open:" + account)).length;
    post(b, "Held before the books were opened", [{ account, amount: -held }, { account: "3000", amount: held }], "open:" + account + ":" + n, date);
    fixed++;
  }
  return fixed;
}

/** A network fee, booked only from what the chain says the transaction paid. Once per transaction. */
export function bookFee(b: Books, txHash: string, feeWei: bigint, date: string): boolean {
  const ref = "fee:" + txHash;
  if (feeWei <= 0n || booked(b, ref)) return false;
  post(b, "Network fee " + txHash.slice(0, 10), [{ account: "6100", amount: feeWei }, { account: WALLET, amount: -feeWei }], ref, date);
  return true;
}

/** Compares the wallet on Arc with the books and records the result. A difference is shown, never plugged. */
export function closeBooks(b: Books, onChainWei: bigint, at: Date) {
  const ledger = balance(b, WALLET);
  const difference = onChainWei - ledger;
  const close = { id: nextId(b, "close"), at: at.toISOString(), onChain: onChainWei.toString(), ledger: ledger.toString(), difference: difference.toString(), ok: difference === 0n };
  b.closes.push(close);
  return close;
}

/**
 * The screening step before a pay-out, on the desk's own risk rules. A wallet saved on a supplier or customer, or one
 * paid before, is known. A new wallet, or more than 0.5 USDC, asks the person for a second look. A wallet on the
 * blocklist is refused. Every screening is kept on record in the books.
 */
export function screenPayout(b: Books, p: { to: string; wei: bigint; known: readonly string[] }): { decision: "allow" | "review" | "block"; reasons: string[] } {
  const known = [...b.contacts.flatMap((c) => (c.wallet ? [c.wallet] : [])), ...p.known, b.org.collectionWallet].map((x) => x.toLowerCase());
  b.risk.payoutAllowlist = known;
  const d = assess(b, { kind: "payout", counterparty: p.to, amount: p.wei, subject: p.to.toLowerCase() });
  const plain: Record<string, string> = {
    "Payee is not on the payout allowlist": "You have not paid this wallet before, and it is not saved on a supplier or customer.",
    "Amount is above the review threshold": "This is more than 0.5 USDC.",
    "Amount is above the block limit": "This is more than 1 USDC, the limit for one payment.",
    "Counterparty is on the blocklist": "This wallet is on the blocklist.",
  };
  return { decision: d.decision, reasons: d.decision === "allow" ? [] : d.reasons.map((r) => plain[r] ?? r) };
}

const refunded = (b: Books, invoiceId: string) =>
  b.entries.filter((e) => e.account === WALLET && e.ref?.startsWith("refund:" + invoiceId + ":")).reduce((t, e) => t - BigInt(e.amount), 0n);

/** How much of an invoice can still go back to the customer: what they paid, less what already went back. */
export function refundable(b: Books, invoiceId: string): { ok: true; number: string; maxWei: bigint } | { ok: false; message: string } {
  const inv = b.sales.find((s) => s.id === invoiceId && s.kind === "invoice");
  if (!inv) return { ok: false, message: "No such invoice." };
  const maxWei = BigInt(inv.paid) - refunded(b, invoiceId);
  if (maxWei <= 0n) return { ok: false, message: BigInt(inv.paid) > 0n ? inv.number + " has already been refunded in full." : inv.number + " has not been paid, so there is nothing to refund." };
  return { ok: true, number: inv.number, maxWei };
}

/** Books a refund that went out: sales go down and the wallet goes down. Once per transaction. */
export function bookRefund(b: Books, p: { invoiceId: string; wei: bigint; txHash: string; date: string }): boolean {
  const ref = "refund:" + p.invoiceId + ":" + p.txHash;
  if (booked(b, ref)) return false;
  const can = refundable(b, p.invoiceId);
  if (!can.ok) throw new Error(can.message);
  if (p.wei <= 0n || p.wei > can.maxWei) throw new Error("A refund cannot be more than the customer paid.");
  post(b, "Refund on " + can.number, [{ account: "4000", amount: p.wei }, { account: WALLET, amount: -p.wei }], ref, p.date);
  return true;
}

/** Why a screened payment may not go ahead, or null. A second look must be ticked by the person, never assumed. */
export function screenStop(screen: { decision: string; reasons: readonly string[] }, reviewed: unknown): string | null {
  if (screen.decision === "block") return "This payment is refused by screening. " + screen.reasons.join(" ");
  if (screen.decision === "review" && reviewed !== true) return "This payment needs a second look first. Tick the box to say you have checked it. " + screen.reasons.join(" ");
  return null;
}

/**
 * A bill is held from the moment its payment starts. It is freed when the payment clearly went out (the bill is then
 * paid) or clearly failed. While the payment is running or unclear the bill cannot be paid again, so an unclear
 * payment can never become two payments. Returns why it is held, or null.
 */
export function billHeld(holds: Readonly<Record<string, string>>, actions: readonly { id: string; status: string }[], billId: string): string | null {
  const actionId = holds[billId];
  if (!actionId) return null;
  const status = actions.find((a) => a.id === actionId)?.status;
  if (status === "failed" || status === "done") return null;
  if (status === "running") return "This bill is being paid right now.";
  return "We are not sure the last payment of this bill went out. Check the wallet on Arc first. If it did not go out, clear the hold on the bill and pay again.";
}

/**
 * Who owes whom, taken from the documents themselves: what each open invoice or approved bill still has outstanding,
 * added up per customer or supplier. Void, draft and fully paid documents are left out. Overdue means past its due date.
 */
export function whoOwes(b: Books, side: "customers" | "suppliers", asOf: string): { rows: { contact: string; wei: bigint; overdueWei: bigint }[]; totalWei: bigint } {
  const docs: readonly (DeskSales | DeskPurchase)[] = side === "customers" ? b.sales.filter((d) => d.kind === "invoice") : b.purchases.filter((d) => d.kind === "bill");
  const by = new Map<string, { wei: bigint; overdueWei: bigint }>();
  for (const d of docs) {
    if (d.status === "void" || d.status === "draft" || d.status === "paid" || d.status === "awaiting_approval") continue;
    const due = outstanding(d);
    if (due <= 0n) continue;
    const row = by.get(d.contactId) ?? { wei: 0n, overdueWei: 0n };
    row.wei += due;
    if (d.dueDate < asOf) row.overdueWei += due;
    by.set(d.contactId, row);
  }
  const rows = [...by].map(([contactId, r]) => ({ contact: b.contacts.find((c) => c.id === contactId)?.name ?? contactId, ...r }));
  return { rows, totalWei: rows.reduce((t, r) => t + r.wei, 0n) };
}

/**
 * The transactions behind the app's own finished money moves (the ones bookAction records). When such a move lands
 * in the wallet it also shows up as money received; it must not be booked a second time as a receipt.
 */
export function ownMoveHashes(actions: readonly { kind: string; wei: string; status: string; txHash?: string; tokenIn?: string }[]): string[] {
  return actions
    .filter((a) => a.status === "done" && a.txHash && BigInt(a.wei) > 0n && (MOVES[a.kind] !== undefined || a.kind === "spend" || (a.kind === "swap" && a.tokenIn === "USDC")))
    .map((a) => a.txHash!.toLowerCase());
}

/** Takes back receipts that were booked for the app's own moves (an older version did this). Once each. */
export function undoOwnReceipts(b: Books, hashes: readonly string[], date: string): number {
  let undone = 0;
  const own = new Set(hashes.map((h) => h.toLowerCase()));
  const refs = [...new Set(b.entries.map((e) => e.ref).filter((r): r is string => !!r && r.startsWith("rcpt:") && own.has(r.slice(5).split(":")[0]!.toLowerCase())))];
  for (const ref of refs) {
    if (booked(b, "undo:" + ref)) continue;
    const lines = b.entries.filter((e) => e.ref === ref).map((e) => ({ account: e.account, amount: -BigInt(e.amount) }));
    post(b, "Own money, not a receipt (corrected)", lines, "undo:" + ref, date);
    undone++;
  }
  return undone;
}

/**
 * Takes back network fees that were booked for transactions this wallet did not send (an older version read the
 * fees of steps the app's second wallet signed). Only when the full list of what the wallet sent is known, so a
 * partial answer can never remove a real fee. Once each.
 */
export function undoForeignFees(b: Books, sentByWallet: ReadonlySet<string>, complete: boolean, date: string): number {
  if (!complete) return 0;
  const sent = new Set([...sentByWallet].map((h) => h.toLowerCase()));
  let undone = 0;
  const refs = [...new Set(b.entries.map((e) => e.ref).filter((r): r is string => !!r && r.startsWith("fee:") && !sent.has(r.slice(4).toLowerCase())))];
  for (const ref of refs) {
    if (booked(b, "undo:" + ref)) continue;
    const lines = b.entries.filter((e) => e.ref === ref).map((e) => ({ account: e.account, amount: -BigInt(e.amount) }));
    post(b, "Fee paid by another wallet (corrected)", lines, "undo:" + ref, date);
    undone++;
  }
  return undone;
}
