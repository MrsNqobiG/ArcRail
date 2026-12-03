/**
 * The books on disk, and what the Books and Reports screens ask for. Nothing here signs or sends: paying a bill is
 * in actions.ts with the other money actions. The books are one JSON file behind a lock; every change reads a fresh
 * copy inside the lock and saves only when the change succeeded.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { balanceOf, latestBlock, txFee, walletFees } from "../chain/read.server.ts";
import type { Template } from "../core/templates.ts";
import {
  addContact,
  approveBill,
  bookAction,
  billHashes,
  billHeld,
  undoForeignFees,
  ownMoveHashes,
  undoOwnReceipts,
  ensureAccounts,
  whoOwes,
  refundable,
  settlePockets,
  bookFee,
  bookPayout,
  bookReceipt,
  closeBooks,
  invoicePayable,
  newBill,
  newInvoice,
  openBooks,
  voidInvoice,
  type Books,
} from "../core/books.ts";
import { fileStore, withLock } from "../core/store.ts";
import { DATA_DIR, kitWallet } from "../engine/kit.server.ts";
import { balance, balanceSheet, outstanding, profitLoss, trialBalance } from "../shared/desk.ts";

interface Saved {
  books: Books;
  /** Which payment request was made for which invoice. */
  links: Record<string, string>;
  /** The books only cover what happened after they were opened. */
  startedAt: number;
  startBlock: number;
  /** Bills with a payment started: bill id to the action paying it. See billHeld. */
  holds?: Record<string, string>;
  /** The agent this business registered on Arc, and the jobs it has created (their numbers on Arc). */
  agents?: { agentId?: string; jobs: string[] };
  /** ArcRail's own contracts that this app put on Arc. Only these can be acted on. */
  contracts?: { kind: Template; address: string; madeAt: number; tx?: string }[];
}

const FILE = join(DATA_DIR, "kit-app-books.json");
const LOCK = join(DATA_DIR, "kit-app-books.lock");
const main = fileStore(join(DATA_DIR, "kit-app.json"));
const today = () => new Date().toISOString().slice(0, 10);
const text = (v: unknown, max = 200) => (typeof v === "string" ? v.trim().slice(0, max) : "");

function read(): Saved | null {
  if (!existsSync(FILE)) return null;
  try {
    const v = JSON.parse(readFileSync(FILE, "utf8")) as Saved;
    if (!v?.books?.entries || !v.links) throw new Error("bad");
    return v;
  } catch {
    throw new Error("The saved books are unreadable. Nothing was changed.");
  }
}
function write(s: Saved) {
  mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(FILE + ".tmp", JSON.stringify(s, null, 1));
  renameSync(FILE + ".tmp", FILE);
}

/** Opens the books on first use, with what the wallet holds at that moment as the owner's money. */
async function ensure(): Promise<Saved> {
  const have = read();
  if (have) return have;
  const wallet = kitWallet();
  if (!wallet.ok) throw new Error(wallet.reason + " The books need a wallet.");
  const [held, block] = await Promise.all([balanceOf(wallet.address), latestBlock().catch(() => null)]);
  if (held === null || block === null) throw new Error("Arc testnet could not be read, so the books were not opened. Try again.");
  return withLock(LOCK, () => {
    const again = read();
    if (again) return again;
    const fresh: Saved = { books: openBooks(wallet.address, held, today()), links: {}, startedAt: Date.now(), startBlock: block };
    write(fresh);
    return fresh;
  });
}

/** Changes the books: a fresh copy inside the lock, saved only if `fn` returns. */
export async function booksChange<T>(fn: (b: Books, s: Saved) => T): Promise<T> {
  await ensure();
  return withLock(LOCK, () => {
    const s = read()!;
    const out = fn(s.books, s);
    write(s);
    return out;
  });
}
export async function booksRead(): Promise<Saved> {
  return ensure();
}

/** Holds bills for the action that is about to pay them, or frees them again. */
export const holdBills = (ids: readonly string[], actionId: string) => booksChange((_b, s) => void ids.forEach((id) => ((s.holds ??= {})[id] = actionId)));
export const freeBills = (ids: readonly string[]) => booksChange((_b, s) => void ids.forEach((id) => delete (s.holds ??= {})[id]));

/** A person says: I checked, that payment did not go out. Only then can an unclear bill be paid again. */
export async function billRelease(body: Record<string, unknown>) {
  const id = text(body.id, 40);
  const { holds } = await booksRead();
  const actionId = holds?.[id];
  if (!actionId) return { ok: false as const, message: "This bill is not on hold." };
  if (main.read().actions.find((a) => a.id === actionId)?.status === "running") return { ok: false as const, message: "This bill is being paid right now. Wait for it to finish." };
  await freeBills([id]);
  return { ok: true as const };
}

/** Links a payment request to the invoice it was made for. */
export const linkInvoice = (requestId: string, invoiceId: string) => booksChange((_b, s) => void (s.links[requestId] = invoiceId));

/**
 * Brings the books up to date with what the app has done and received since they were opened: money in (matched to
 * its invoice through the request it paid), pay-outs, the app's own moves, and network fees read from the chain.
 */
export async function syncBooks(): Promise<void> {
  const s0 = await ensure();
  const state = main.read();
  const hashes = [
    ...state.payouts.filter((p) => p.status === "sent" && p.txHash && p.createdAt >= s0.startedAt).map((p) => p.txHash!),
    ...state.actions.filter((a) => a.status === "done" && a.txHash && a.createdAt >= s0.startedAt && !a.kind.startsWith("loan-") && a.kind !== "deposit-from" && a.kind !== "earn-from").map((a) => a.txHash!),
    ...billHashes(s0.books),
  ].filter((h, i, all) => all.indexOf(h) === i && !s0.books.entries.some((e) => e.ref === "fee:" + h));
  // Fees come from the chain, never from a quote. One not readable now is simply tried again next time.
  // The explorer lists every transaction the wallet sent, including approval steps the kit does not report. If it
  // does not answer, the fees of the transactions the app knows about are read one by one instead.
  const listed = await walletFees(s0.books.org.collectionWallet, s0.startBlock);
  const fees: (readonly [string, bigint | null])[] = listed
    ? listed.fees.filter((f) => !s0.books.entries.some((e) => e.ref?.toLowerCase() === "fee:" + f.txHash.toLowerCase())).map((f) => [f.txHash, f.feeWei] as const)
    : await Promise.all(hashes.slice(0, 12).map(async (h) => [h, await txFee(h as `0x${string}`, s0.books.org.collectionWallet)] as const));
  await booksChange((b, s) => {
    ensureAccounts(b);
    if (listed) undoForeignFees(b, new Set(listed.fees.map((f) => f.txHash)), listed.complete, today());
    const own = ownMoveHashes(state.actions);
    undoOwnReceipts(b, own, today());
    for (const r of state.received) {
      if (r.block <= s.startBlock || own.includes(r.txHash.toLowerCase())) continue;
      const request = r.requestId ? state.requests.find((q) => q.id === r.requestId) : undefined;
      bookReceipt(b, { txHash: r.txHash + ":" + r.logIndex, valueWei: BigInt(r.valueWei), invoiceId: request ? (s.links[request.id] ?? null) : null, date: today() });
    }
    for (const p of state.payouts) {
      if (p.status !== "sent" || p.createdAt < s.startedAt || b.entries.some((e) => e.ref === p.txHash)) continue;
      bookPayout(b, { id: p.id, wei: BigInt(p.wei), txHash: p.txHash, date: new Date(p.createdAt).toISOString().slice(0, 10) });
    }
    for (const a of state.actions) if (a.createdAt >= s.startedAt) bookAction(b, a);
    for (const [h, fee] of fees) if (fee !== null) bookFee(b, h, fee, today());
    settlePockets(b, today());
  });
}

const str = (v: bigint) => v.toString();

export async function booksView() {
  await syncBooks();
  const { books: b, links, holds } = await booksRead();
  const actions = main.read().actions;
  const requestOf = Object.fromEntries(Object.entries(links).map(([request, invoice]) => [invoice, request]));
  return {
    contacts: b.contacts,
    invoices: b.sales
      .filter((d) => d.kind === "invoice")
      .map((d) => ({ id: d.id, number: d.number, contact: b.contacts.find((c) => c.id === d.contactId)?.name ?? "", description: d.lines[0]?.description ?? "", totalWei: d.total, owedWei: str(outstanding(d)), status: d.status, dueDate: d.dueDate, payable: invoicePayable(b, d.id) === null, requestId: requestOf[d.id] ?? null, refundableWei: str(((r) => (r.ok ? r.maxWei : 0n))(refundable(b, d.id))) }))
      .reverse(),
    bills: b.purchases
      .filter((d) => d.kind === "bill")
      .map((d) => ({ id: d.id, number: d.number, contact: b.contacts.find((c) => c.id === d.contactId)?.name ?? "", description: d.lines[0]?.description ?? "", totalWei: d.total, owedWei: str(outstanding(d)), status: d.status, dueDate: d.dueDate, txHash: d.txHash ?? null, held: billHeld(holds ?? {}, actions, d.id) }))
      .reverse(),
  };
}

export async function contactAdd(body: Record<string, unknown>) {
  const kind = text(body.kind, 10) === "supplier" ? ("supplier" as const) : ("customer" as const);
  const c = await booksChange((b) => addContact(b, { name: text(body.name, 80), kind, wallet: text(body.wallet, 60) || undefined }));
  return { ok: true as const, id: c.id };
}

export async function invoiceAdd(body: Record<string, unknown>) {
  const d = await booksChange((b) => newInvoice(b, { contactId: text(body.contactId, 40), description: text(body.description, 120), amount: text(body.amount, 30), dueDate: text(body.dueDate, 10) || today(), date: today() }));
  return { ok: true as const, id: d.id, number: d.number };
}

export async function invoiceVoid(body: Record<string, unknown>) {
  const d = await booksChange((b) => voidInvoice(b, text(body.id, 40)));
  return { ok: true as const, number: d.number };
}

export async function billAdd(body: Record<string, unknown>) {
  const d = await booksChange((b) => newBill(b, { contactId: text(body.contactId, 40), description: text(body.description, 120), amount: text(body.amount, 30), dueDate: text(body.dueDate, 10) || today(), date: today(), approve: body.approve !== false }));
  return { ok: true as const, id: d.id, number: d.number };
}

export async function billApprove(body: Record<string, unknown>) {
  const d = await booksChange((b) => approveBill(b, text(body.id, 40)));
  return { ok: true as const, number: d.number };
}

const rows = (list: readonly { code: string; name: string; amount: bigint }[]) => list.map((r) => ({ code: r.code, name: r.name, wei: str(r.amount) }));

/** Profit and loss, balance sheet, trial balance, who owes what, and how the wallet on Arc compares with the books. */
export async function reportsView() {
  await syncBooks();
  const { books: b, startedAt } = await booksRead();
  const wallet = kitWallet();
  const onChain = wallet.ok ? await balanceOf(wallet.address) : null;
  const pl = profitLoss(b);
  const bs = balanceSheet(b);
  const tb = trialBalance(b);
  const agedOf = (side: "customers" | "suppliers") => {
    const a = whoOwes(b, side, today());
    return { rows: a.rows.map((r) => ({ contact: r.contact, wei: str(r.wei), overdueWei: str(r.overdueWei) })), totalWei: str(a.totalWei) };
  };
  const ledger = balance(b, "1000");
  return {
    startedOn: new Date(startedAt).toISOString().slice(0, 10),
    profit: { income: rows(pl.income), expenses: rows(pl.expenses), incomeWei: str(pl.totalIncome), expensesWei: str(pl.totalExpenses), netWei: str(pl.netProfit) },
    sheet: { assets: rows(bs.assets), liabilities: rows(bs.liabilities), equity: rows(bs.equity), assetsWei: str(bs.totalAssets), liabilitiesWei: str(bs.totalLiabilities), equityWei: str(bs.totalEquity) },
    trial: { rows: tb.rows.map((r) => ({ code: r.code, name: r.name, debitWei: str(r.debit), creditWei: str(r.credit) })), debitWei: str(tb.debit), creditWei: str(tb.credit) },
    owedToYou: agedOf("customers"),
    youOwe: agedOf("suppliers"),
    /** The wallet on Arc against the books. A difference is shown as it is; nothing is adjusted to hide it. */
    reconcile: { onChainWei: onChain === null ? null : str(onChain), ledgerWei: str(ledger), differenceWei: onChain === null ? null : str(onChain - ledger), suspenseWei: str(-balance(b, "2150")), unexplainedPayoutsWei: str(balance(b, "6900")) },
    closes: b.closes.slice(-5).reverse(),
  };
}

/** Records a close: the wallet on Arc and the books at this moment, and whether they agree. */
export async function closeRun() {
  await syncBooks();
  const wallet = kitWallet();
  if (!wallet.ok) throw new Error(wallet.reason);
  const onChain = await balanceOf(wallet.address);
  if (onChain === null) throw new Error("The wallet on Arc could not be read, so no close was recorded. Try again.");
  return { ok: true as const, close: await booksChange((b) => closeBooks(b, onChain, new Date())) };
}

export const BOOK_ACTIONS = {
  billRelease, booksView, contactAdd, invoiceAdd, invoiceVoid, billAdd, billApprove, reportsView, closeRun } as const;
