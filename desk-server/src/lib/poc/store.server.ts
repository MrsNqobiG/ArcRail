/**
 * Persists the books as JSON beside the desk's journal (.data/poc-books.json). One writer at a time.
 * On a view-only copy (hosted demo, read-only disk) the books live in memory only and nothing is written.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DATA_DIR, VIEW_ONLY, addresses } from "../arcrail/keystore.server.ts";
import {
  approvePurchase, approveSales, createPurchase, createSales, emptyBooks, migrateBooks, outstanding, post, recordBillPayment, type Books,
} from "./books.ts";
import { usdc } from "./money.ts";
import { archiveData, freshStartBlocker, listArchives, readArchive } from "./archive.server.ts";

const FILE = join(DATA_DIR, "poc-books.json");
let cache: Books | null = null;
let chain: Promise<unknown> = Promise.resolve();

export function load(): Books {
  if (cache) return cache;
  if (!VIEW_ONLY && existsSync(FILE)) cache = migrateBooks(JSON.parse(readFileSync(FILE, "utf8")) as Books);
  else { cache = seed(emptyBooks(addresses().receiver)); save(cache); }
  return cache;
}
function save(b: Books) {
  if (VIEW_ONLY) return;
  mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(FILE + ".tmp", JSON.stringify(b, null, 1));
  renameSync(FILE + ".tmp", FILE);
}
/** Save now, inside a change: the write-ahead point before a payout is handed to the engine. */
export function persist(b: Books) { save(b); }
/** Run a change with exclusive access, then persist. */
export function mutate<T>(fn: (b: Books) => T | Promise<T>): Promise<T> {
  const run = chain.then(async () => { const b = load(); const out = await fn(b); save(b); return out; });
  chain = run.catch(() => undefined);
  return run;
}
/**
 * Fresh demo books on the current collection wallet (the Circle receiver), after copying the old books and the engine
 * journal into archive/<stamp>. Runs on the same single-writer chain as every change. The live journal stays in place.
 */
export function startFreshBooks(stamp: string): Promise<{ archived: { dir: string; files: string[] }; collectionWallet: string }> {
  const run = chain.then(() => {
    const b = load();
    const receiver = addresses().receiver;
    const why = freshStartBlocker(b, receiver);
    if (why) throw new Error(why);
    const archived = archiveData(DATA_DIR, stamp);
    cache = seed(emptyBooks(receiver));
    save(cache);
    return { archived, collectionWallet: cache.org.collectionWallet };
  });
  chain = run.catch(() => undefined);
  return run;
}
export const archives = () => listArchives(DATA_DIR);
export const archivedBooks = (stamp: string) => readArchive(DATA_DIR, stamp);

/** Reset on the same single-writer chain, so a change in flight cannot save old books over the new ones. */
export function resetBooks(): Promise<Books> {
  const run = chain.then(() => { cache = seed(emptyBooks(addresses().receiver)); save(cache); return cache; });
  chain = run.catch(() => undefined);
  return run;
}

const day = (offset: number) => new Date(Date.now() + offset * 864e5).toISOString().slice(0, 10);
const L = (description: string, qty: number, unit: string, account: string, vatBp = 1500) => ({ description, qty, unit: usdc(unit).toString(), vatBp, account });

/** Demo history in the operating wallet (1010). The collection wallet (1000) holds only live testnet money. */
function seed(b: Books): Books {
  b.contacts.push(
    { id: "c_karoo", name: "Karoo Coffee Roasters", kind: "customer", email: "accounts@karoo.coffee" },
    { id: "c_lumen", name: "Lumen Studio", kind: "customer", email: "pay@lumen.studio" },
    { id: "c_atlantic", name: "Atlantic Freight", kind: "customer", email: "ap@atlanticfreight.co.za" },
    { id: "c_thabo", name: "Thabo Traders", kind: "customer", email: "thabo@traders.co.za" },
    { id: "c_cafe", name: "Walk-in café customer", kind: "customer" },
    { id: "s_cloud", name: "Cloud Host Co", kind: "supplier", email: "billing@cloudhost.io" },
    { id: "s_office", name: "Cape Office Supplies", kind: "supplier", email: "orders@capeoffice.co.za" },
    { id: "s_legal", name: "Sizwe Legal Inc", kind: "supplier", email: "fees@sizwelegal.co.za" },
  );
  b.items = [
    { id: "item_cafe1", code: "FW", name: "Flat white", unit: usdc("0.12").toString(), vatBp: 1500, account: "4000", side: "sales" },
    { id: "item_cafe2", code: "CR", name: "Croissant", unit: usdc("0.08").toString(), vatBp: 1500, account: "4000", side: "sales" },
    { id: "item_brand", code: "BRAND", name: "Brand refresh", unit: usdc("6500").toString(), vatBp: 1500, account: "4000", side: "sales" },
    { id: "item_host", code: "HOST", name: "Hosting (monthly)", unit: usdc("640").toString(), vatBp: 1500, account: "6200", side: "purchases" },
  ];
  post(b, "Opening balance (demo history)", [{ account: "1010", amount: usdc("48000") }, { account: "3000", amount: -usdc("48000") }], undefined, day(-120));

  const paid = createSales(b, { kind: "invoice", contactId: "c_karoo", issueDate: day(-42), dueDate: day(-28), lines: [L("Brand refresh", 1, "6500", "4000"), L("Packaging artwork", 3, "850", "4000")] });
  approveSales(b, paid.id, day(-42));
  post(b, `${paid.number} paid`, [{ account: "1010", amount: BigInt(paid.total) }, { account: "1100", amount: -BigInt(paid.total) }], paid.id, day(-30));
  paid.paid = paid.total; paid.status = "paid";

  const mk = (contactId: string, issue: number, due: number, lines: ReturnType<typeof L>[], approve = true, repeating: "monthly" | null = null) => {
    const d = createSales(b, { kind: "invoice", contactId, issueDate: day(issue), dueDate: day(due), lines, repeating });
    if (approve) approveSales(b, d.id, day(issue));
    return d;
  };
  const lumen = mk("c_lumen", -5, 10, [L("Monthly retainer", 1, "4200", "4000")], true, "monthly");
  mk("c_karoo", -64, -50, [L("Coffee subscription (monthly)", 1, "380", "4000")], true, "monthly"); // two repeats are due: "Generate due" makes them
  mk("c_atlantic", -35, -20, [L("Route optimisation sprint", 1, "9800", "4000")]);
  mk("c_thabo", -80, -65, [L("POS integration", 1, "3100", "4000")]);
  mk("c_karoo", 0, 14, [L("Seasonal campaign", 1, "2750", "4000")], false);
  const cafe = mk("c_cafe", 0, 0, [L("Flat white", 1, "0.12", "4000"), L("Croissant", 1, "0.08", "4000")]);
  cafe.reference = "Live testnet demo: pay me by QR";

  const quote = createSales(b, { kind: "quote", contactId: "c_karoo", issueDate: day(-2), dueDate: day(28), lines: [L("Website rebuild", 1, "15000", "4000")] });
  quote.status = "awaiting_payment";
  const cn = createSales(b, { kind: "credit_note", contactId: "c_lumen", issueDate: day(-1), dueDate: day(-1), appliesTo: lumen.id, lines: [L("Goodwill credit", 1, "200", "4000")] });
  approveSales(b, cn.id, day(-1));

  const bill = (contactId: string, issue: number, due: number, lines: ReturnType<typeof L>[], pay = false, approve = true) => {
    const d = createPurchase(b, { kind: "bill", contactId, issueDate: day(issue), dueDate: day(due), lines });
    if (approve) approvePurchase(b, d.id, day(issue));
    if (pay) recordBillPayment(b, d.id, outstanding(d), "1010", undefined, day(due));
    return d;
  };
  bill("s_cloud", -33, -26, [L("Hosting (October)", 1, "640", "6200")], true);
  bill("s_office", -4, 5, [L("Printer toner", 4, "95", "6000"), L("Paper (boxes)", 6, "28", "6000")]);
  bill("s_legal", -18, -3, [L("Contract review", 1, "2400", "6000")]);
  bill("s_cloud", 0, 7, [L("Hosting (November)", 1, "640", "6200")], false, false);
  bill("s_cloud", 0, 3, [L("Testnet data feed (live demo bill)", 1, "0.04", "6200")]);
  const po = createPurchase(b, { kind: "purchase_order", contactId: "s_office", issueDate: day(-1), dueDate: day(10), lines: [L("Standing desks", 2, "540", "6000")] });
  void po;
  return b;
}
