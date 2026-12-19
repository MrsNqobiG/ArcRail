/**
 * Plain disclosures for the pay page, the online invoice and the app, the fee shown before payment, and the draft
 * terms for counsel. Pure text, so tests can check the wording. Controls in place; legal review required.
 */

export const TESTNET_NOTICE = "Testnet demonstration. Payments here use Arc testnet USDC, which has no value: it is not money, not legal tender, and cannot be redeemed for rand. No real money moves.";
export const LEGAL_STATUS = "ArcRail is not a bank, not a licensed financial services or crypto-asset service provider, and not registered as a payment service provider. Controls in place; legal review required.";

/** Who pays the fee and how much, shown before the payer sends anything. The fee comes out of the merchant's payout; nothing is added for the payer. */
export function feeDisclosure(feeBp: number | null | undefined): string {
  if (!feeBp) return "You pay exactly the amount shown. No fee is added for you, and ArcRail charges the merchant no processing fee on this payment.";
  const pct = (feeBp / 100).toFixed(2);
  return `You pay exactly the amount shown. No fee is added for you. The merchant pays ArcRail a ${pct}% processing fee (a testnet demo rate, not a price), taken from the merchant's payout. Network gas for the payout is ArcRail's cost.`;
}

/** Draft terms of service, shown at /legal/terms. [Brackets] are for counsel to fill or decide; ArcRail does not invent them. */
export const TERMS = {
  status: "DRAFT FOR COUNSEL: not in force and not legal advice. Controls in place; legal review required. Nothing here is a statement of compliance, licensing or approval.",
  sections: [
    { title: "1. What ArcRail is today", body: "A testnet demonstration of invoicing, payment collection, merchant settlement and bookkeeping on Arc testnet (chain 5042002). Testnet USDC has no value, is not money and is not legal tender. Rand payments are simulated. No real money is accepted, held or paid out." },
    { title: "2. Who the parties are", body: "[ArcRail legal entity, registration number and address.] The merchant is the business that issues the invoice. The payer is the merchant's customer. ArcRail acts for the merchant; it is not the seller of the goods or services." },
    { title: "3. Fees", body: "The processing fee is shown on the payment page before payment and is deducted from the merchant's payout; nothing is added to what the payer pays. The current rate is a testnet demo rate, not a price. [Live pricing, VAT treatment and fee changes to be set.]" },
    { title: "4. Payments, settlement and refunds", body: "A payment is matched to its invoice by its reference digits and settled to the merchant net of the fee. Duplicate payouts are refunded to the collection wallet. Refunds to payers are made by the merchant. [Settlement times, chargebacks/disputes and refund rules for real money to be set.]" },
    { title: "5. Screening and holds", body: "ArcRail may hold, review or refuse a payment or payout that its screening flags, including addresses on a sanctions list. A person decides held items and records why. [Grounds, notice to the payer and timelines to be set by counsel.]" },
    { title: "6. Records and privacy", body: "Transaction records are kept for at least five years. Personal information is handled as the privacy notice at /legal/privacy describes." },
    { title: "7. Not offered", body: "ArcRail gives no financial advice, does not exchange rand for crypto assets or crypto assets for rand, and does not move value across a border in this demonstration. Doing any of these for clients needs licences and registrations ArcRail does not hold today." },
    { title: "8. Liability, governing law, complaints", body: "[Limitation of liability, governing law (South Africa), complaints process and ombud details to be drafted by counsel.]" },
  ],
} as const;
