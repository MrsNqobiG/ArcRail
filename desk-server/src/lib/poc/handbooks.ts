/**
 * Hand-checked books shared by the insights, tracking, budget, cash flow and actions tests.
 * Every figure the tests expect is worked out by hand in the comment on `handBooks`.
 */
import {
  approvePurchase, approveSales, createIntent, createPurchase, createSales, emptyBooks, enableSettlement, manualJournal, observe, post,
  reconcile, recordBillPayment, recordSettlement, type Books,
} from "./books.ts";
import { usdc, w } from "./money.ts";

export const WALLET = "0x00000000000000000000000000000000000c0111";
const MERCHANT = "0x00000000000000000000000000000000000d0222";
const PAYER = "0x1111111111111111111111111111111111111111";
const RECEIPT = "0x" + "ab".repeat(32);
export const line = (unit: string, account: string, vatBp = 1500, qty = 1) => ({ description: account, qty, unit: usdc(unit).toString(), vatBp, account });

/**
 * Hand-checked books, Jan to Mar 2026 (asOf 2026-03-31):
 * INV-0001 Thabo 10 + 15% = 11.50, paid in Feb by a tagged receipt of 11.500007 (fee 1.5% = 0.1725, paid out 11.327507).
 * INV-0002 Lerato 6 + 15% = 6.90, due 7 Mar, unpaid (overdue). INV-0003 Thabo 4 at 0%, less CN-0001 1: owes 3, due in April.
 * BILL-0001 Cloud 2 + 15% = 2.30 on 6200, paid 20 Feb from 1010. BILL-0002 Print 1.50 + 15% = 1.725 on 6000, due 20 Mar (overdue).
 * BILL-0003 Cloud 3 at 0% on 5000, due in April. A journal of 0.50 to 6000 on 25 Mar. A draft invoice that counts nowhere.
 */
export function handBooks(): Books {
  const b = emptyBooks(WALLET);
  enableSettlement(b, MERCHANT);
  b.risk.reviewAbove = b.risk.blockAbove = usdc("1000").toString();
  b.contacts.push({ id: "c1", name: "Thabo", kind: "customer" }, { id: "c2", name: "Lerato", kind: "customer" }, { id: "s1", name: "Cloud", kind: "supplier" }, { id: "s2", name: "Print", kind: "supplier" });
  post(b, "Opening balance", [{ account: "1010", amount: usdc("100") }, { account: "3000", amount: -usdc("100") }], undefined, "2025-12-01");
  const inv1 = createSales(b, { kind: "invoice", contactId: "c1", issueDate: "2026-01-10", dueDate: "2026-02-10", lines: [line("10", "4000")] });
  approveSales(b, inv1.id);
  const i = createIntent(b, usdc("11.50"), inv1.number, inv1.id, 10 * 365 * 86400, new Date("2026-02-01T00:00:00Z"), 7);
  observe(b, { txHash: RECEIPT, block: 1, from: PAYER, to: WALLET, amount: w(i.amount).toString(), at: "2026-02-12T09:00:00.000Z", direction: "in" });
  reconcile(b, new Date("2026-02-12T09:00:00Z"));
  recordSettlement(b, b.settlements![0]!.id, "0x" + "cd".repeat(32), new Date("2026-02-12T09:01:00Z"));
  const inv2 = createSales(b, { kind: "invoice", contactId: "c2", issueDate: "2026-02-05", dueDate: "2026-03-07", lines: [line("3", "4000", 1500, 2)] });
  approveSales(b, inv2.id);
  const inv3 = createSales(b, { kind: "invoice", contactId: "c1", issueDate: "2026-03-05", dueDate: "2026-04-05", lines: [line("4", "4000", 0)] });
  approveSales(b, inv3.id);
  const cn = createSales(b, { kind: "credit_note", contactId: "c1", issueDate: "2026-03-10", dueDate: "2026-03-10", appliesTo: inv3.id, lines: [line("1", "4000", 0)] });
  approveSales(b, cn.id);
  createSales(b, { kind: "invoice", contactId: "c2", issueDate: "2026-03-20", dueDate: "2026-04-20", lines: [line("5", "4000")] });
  const bill1 = createPurchase(b, { kind: "bill", contactId: "s1", issueDate: "2026-01-15", dueDate: "2026-02-15", lines: [line("2", "6200")] });
  approvePurchase(b, bill1.id);
  recordBillPayment(b, bill1.id, usdc("2.3"), "1010", undefined, "2026-02-20");
  const bill2 = createPurchase(b, { kind: "bill", contactId: "s2", issueDate: "2026-03-01", dueDate: "2026-03-20", lines: [line("1.5", "6000")] });
  approvePurchase(b, bill2.id);
  const bill3 = createPurchase(b, { kind: "bill", contactId: "s1", issueDate: "2026-03-15", dueDate: "2026-04-15", lines: [line("3", "5000", 0)] });
  approvePurchase(b, bill3.id);
  manualJournal(b, "Owner paid stationery", [{ account: "6000", amount: usdc("0.5") }, { account: "3000", amount: -usdc("0.5") }], "2026-03-25");
  return b;
}
