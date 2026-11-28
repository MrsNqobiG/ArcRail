# Benchmark: Yoco, Ozow and Xero (plus Stripe, Circle, Stitch and Peach)

What ArcRail can learn from the businesses it models itself on, and what to build next.

- **Researched:** 28 Nov 2026, from public pages only. No logins, nothing scraped behind a login, nothing bypassed, no code or brand copied.
- **ArcRail snapshot:** commit `1a114b7` on `claude/mvp-benchmark-6ae8ab`. Sibling sessions are building fiat simulation, compliance controls, Xero-grade insights and a UI redesign. Where one of them already covers a recommendation, the recommendation says so.
- **How to read the citations:** each fact links the page it came from. **Unverified** means no opened page confirmed it (search snippet only, or two official pages disagree). **Inferred** means it is my reading of a stated fact, not something the company says. All pages were accessed on 28 Nov 2026.
- **ArcRail references** point at files in this repo, as `file:line`.

## Contents

1. [At a glance](#1-at-a-glance)
2. [Business logic, area by area](#2-business-logic-area-by-area)
3. [Technology logic, area by area](#3-technology-logic-area-by-area)
4. [State machines and event models](#4-state-machines-and-event-models)
5. [UI and UX](#5-ui-and-ux)
6. [Functionality](#6-functionality)
7. [Infrastructure and architecture](#7-infrastructure-and-architecture)
8. [Tech stack](#8-tech-stack)
9. [Cybersecurity](#9-cybersecurity)
10. [System safety and operational processes](#10-system-safety-and-operational-processes)
11. [Ranked recommendations](#11-ranked-recommendations)
12. [Decisions for the user](#12-decisions-for-the-user)
13. [Sources](#13-sources)
14. [From their open-source code](#14-from-their-open-source-code)

---

## 1. At a glance

| | Yoco | Ozow | Xero | Stripe | Circle (Wallets) | **ArcRail today** |
|---|---|---|---|---|---|---|
| **What it is** | Card machines, POS, online payments and payouts for SA small merchants | Pay-by-bank (instant EFT), PayShap, cards and payouts in SA | Cloud accounting; payments via partners | Global payments API (reference) | Wallet and transfer API for USDC (the rail ArcRail runs on) | Pay-in in USDC on Arc testnet, instant net payout, built-in books |
| **Headline fee** | Online local card 2.95% + R2 (Core, ex VAT) | Pay by Bank 1.5%, min R1.00 | Subscription R485–R1,195 a month (ZA) | Stablecoin payments 1.5% (US) | No published prices; [Gas Station 5% of gas](https://developers.circle.com/wallets/gas-station) | 1.5% of gross, no minimum, no fixed part |
| **Settlement** | Daily; reaches the bank in 1–2 business days; Fast and Instant options | Once a day: 15:00 weekdays, 08:00 Saturday, none Sunday or holidays | Not a payments provider | T+2 (US) then a payout schedule; [Instant 1.5%](https://stripe.com/pricing) | `SENT` → `COMPLETE` on Arc, under a second | Instant per payment at or above 1 USDC net; smaller ones batched within 15 min |
| **Refunds** | From the Yoco balance; partial; 90-day limit | From a pre-funded float; partial; 14 days (up to 360); R3 real-time | Credit note, then pay it | Partial; fees not returned | n/a | **Only duplicate payouts.** No customer refunds |
| **Disputes** | Card chargebacks; 3 working days to respond | None on pay-by-bank (irrevocable) | n/a | `needs_response` … `won`/`lost`; $15 fee | n/a | None (push payment) |
| **API** | REST, `Idempotency-Key`, test and live keys | One API (OAuth, REST); legacy SHA512 hash API deprecated | REST, OAuth2 scopes, `Idempotency-Key` (6 min) | REST, `Idempotency-Key` (24 h), dated versions | REST, `idempotencyKey` UUID required | Internal same-origin action API; no API keys; engine request ids |
| **Webhooks** | Standard Webhooks (HMAC-SHA256), 8 retries over 5 days | Svix (HMAC-SHA256, 5-min window); legacy form post + SHA512 | `x-xero-signature` HMAC-SHA256; retries 24 h | `Stripe-Signature` t=/v1=; retries 3 days | ECDSA signature, `X-Circle-Signature` | **None.** The pay page and tracker poll |
| **Reconciliation** | Payout CSV + payout entries API; Xero bank rules (Pro plan) | Settlements + line items API, matched by `reference` | Bank feeds, suggested matches, OK button | Payout reconciliation report | n/a | Self-reconciling books: every receipt, fee and payout is ArcRail's own; live tracker; month close against the chain |
| **Merchant onboarding** | FICA: selfie liveness, ID, bank account; CIPC directors and 25% owners | CIPC number, ID, bank details, proof of residency | Sign up and trial | KYC per country | Entity secret registration | **None.** One hard-coded organisation, no login |

Stitch and Peach, for the SA comparison: Stitch prices Capitec Pay at 2% and payouts at R2 standard or R10 instant ([stitch.money/pricing](https://stitch.money/pricing)). Peach charges 1.50% + R1.50 for Pay by Bank and settles the next business day, but only after two weeks of trading on its Growth plan ([peachpayments.com/fees](https://www.peachpayments.com/fees)).

---

## 2. Business logic, area by area

Each area gives the benchmark, ArcRail today, the gap and a recommendation. Section 11 ranks the recommendations.

### 2.1 Who they serve and onboarding (KYC / FICA)

**Benchmark**
- **Yoco** serves SA individuals and SA-registered businesses only, for sales in SA in ZAR ([Main T&Cs July 2026, cl. 4.1–4.2](https://a.storyblok.com/f/111633/x/7bdec1626c/yoco-main-t-cs-july-2026-docx.pdf)). Every applicant does a live selfie check, shows an SA ID or passport (foreigners add a work permit) and links an SA bank account in the right name. Companies must be active on CIPC with the account opened under the registration number; one CIPC-listed director verifies, and every other director plus anyone owning 25% or more verifies by link ([verification requirements](https://support.yoco.help/en/articles/291759-verification-requirements-for-individuals-and-businesses)). Payouts do not start until verification is complete ([payouts guide](https://support.yoco.help/en/articles/109595-yoco-payouts-guidelines-schedule-reports)). The terms allow ongoing sanctions, PEP and adverse-media screening and a 5-year record retention (Main T&Cs cl. 4.5, 4.6).
- **Ozow** onboards formal businesses with a CIPC number, SA ID, mobile number, bank details, proof of residency and any licences. Informal merchants use Ozow.ME, capped at R10,000 a day and R30,000 a month ([become a merchant](https://ozow.com/become-a-merchant); [terms](https://ozow.com/terms-conditions)). Payouts need a separate approval, staging tests and Ozow sign-off ([send a payout](https://hub.ozow.com/integration-methods/apis/money-out/send-a-payout.md)). Production credentials come only from the Dashboard ([getting started](https://hub.ozow.com/getting-started.md)).
- **Pattern:** onboarding is staged. Merchants can explore and take test payments immediately, but live money and payouts unlock only after KYC, and payouts sometimes unlock later still.

**ArcRail today:** there is no merchant model. The books carry one organisation, "Novatechnology Co" (`src/lib/poc/books.ts:193`), and there is no login (README, "Same-origin only"; decision log, "Merchant login: none yet").

**Gap:** no merchant record, no KYC state, nothing that gates live money on verification.

**Recommendation (R3):** add a `Merchant` with a verification status (`unverified` → `pending` → `verified` / `rejected`) and gate payouts on `verified`, the way Yoco does. For the testnet MVP, verification can be a labelled simulation: the fields Yoco and Ozow ask for (legal name, CIPC number, director ID, bank account or USDC wallet), stored and shown, not checked. The compliance session (mvp-compliance) owns the FICA rules; this item is the data model and the gate.

### 2.2 Fee model

**Benchmark**
- **Yoco** (rates ex VAT; 15% VAT is added to the fee) ([plans and fees](https://support.yoco.help/en/articles/270145-all-about-yoco-plans-and-fees)):
  - Online local card: 2.95% + R2 on Core, 2.75% + R2 at R50k+ a month; Plus and Pro are 0.10–0.15 points cheaper and cost R249 or R499 a month.
  - In-person local debit: 2.30% on Core, 1.35% at R50k+.
  - Worked example on the same page: a R100 sale at 2.30% costs R2.65 with VAT, so R97.35 is paid out. Fees are netted per transaction.
- **Ozow:** 1.5% with a R1.00 minimum on every bank method (Pay by Bank, Capitec Pay, PayShap Request) and also on "Crypto Payments". Cards 2.85% local, 3.5% international. Payouts and real-time refunds R3.00 each. No setup or monthly fee ([pricing](https://ozow.com/pricing), checked by me on 28 Nov 2026).
- **Peach:** Pay by Bank 1.50% + R1.50 ([fees](https://www.peachpayments.com/fees)). **Stitch:** Capitec Pay 2% ([pricing](https://stitch.money/pricing)).
- **Stripe stablecoin payments:** 1.5%, including conversion, AML screening and gas sponsorship ([pricing](https://stripe.com/pricing)); US merchants only ([stablecoin payments](https://docs.stripe.com/payments/stablecoin-payments)).
- **Pattern:** every SA provider has either a minimum (Ozow R1.00) or a fixed part (Yoco R2 online, Peach R1.50). That is what stops small payments losing money.

**ArcRail today:** `feeBp = 150` (1.5%) of gross, floored to micro-USDC (`src/lib/poc/books.ts:760`, `:778`). No minimum, no fixed part. ArcRail pays payout gas (decision log, 27 Nov). Batching below 1 USDC was chosen because payout gas would otherwise exceed the fee on payments under about 0.63 USDC (decision log, 28 Nov).

**Gap:** 1.5% matches Ozow's headline exactly, which is a credible anchor for pay-by-bank-like USDC payments. But with no minimum, a 0.05 USDC payment earns 0.00075 USDC, far less than one payout's gas on testnet (about 0.0095 USDC at Circle's low fee, decision log 28 Nov); batching cuts the gas per payment but does not remove the loss. On mainnet the arithmetic differs: Arc targets about $0.001 per transfer ([Arc gas and fees](https://docs.arc.io/arc/references/gas-and-fees)), so a minimum there is about margin rather than gas.

**Recommendation (R8):** keep 1.5% and add a minimum fee per payment, as Ozow does. Set it in two scales: about R1 (0.055 USDC at the demo rate of 18.10) for mainnet, matching Ozow; and about 0.01 USDC on testnet, roughly one payout's gas, because every testnet payment is under the 1 USDC cap and 1.5% only passes R1 at about 3.7 USDC, so an R1 minimum would be the whole fee on every testnet payment. Show the fee and the net on the pay page and the invoice before payment, as Yoco's help centre does. See decision D1.

### 2.3 Settlement and payout timing

**Benchmark**
- **Yoco:** transactions are totalled at midnight. A Standard payout goes daily and reaches the bank in 1–2 business days; Sundays and public holidays are not business days ([payouts guide](https://support.yoco.help/en/articles/109595-yoco-payouts-guidelines-schedule-reports)). Weekly payouts arrive by 8am on your chosen day ([weekly payout](https://support.yoco.help/en/articles/415381-weekly-payout)). Fast payout arrives by 8am the next day, 7 days a week, for 0.75% on Core ([fast payout](https://support.yoco.help/en/articles/291925-fast-payout)). Instant payout is 365 days a year, min R50, max R10,000 once a day rising to R30,000 twice a day after 10 payouts in 90 days, and unavailable during verification or risk review ([instant payout](https://support.yoco.help/en/articles/109522-instant-payout), limits checked by me); fee 1.5% (min R15) on Core.
- **Ozow:** Pay by Bank settles once a day at 15:00 on weekdays and 08:00 on Saturdays, none on Sundays or holidays ([pay by bank](https://hub.ozow.com/payment-methods/money-in/pay-by-bank.md)). Ozow's own pages disagree on gross versus net: the settlements page says fees are billed separately, but settlement line items carry `fee` and `settlementAmount` ([settlements](https://hub.ozow.com/payment-methods/settlements-and-float/settlements.md); [reconcile settlements](https://hub.ozow.com/integration-methods/apis/payment-operations/reconcile-settlements.md)). **Unverified** which applies by default.
- **Stripe:** settlement timing (T+2 in the US) is separate from the payout schedule (daily, weekly, monthly or manual); the first payout takes 7–14 days ([payouts](https://docs.stripe.com/payouts)).
- **Pattern:** instant is a paid upgrade everywhere. Free settlement is daily and next business day. New merchants wait for their first payout.

**ArcRail today:** instant settlement per matched receipt, net of the fee, when the net is at or above `batchThreshold` (1 USDC); smaller payouts join a batch paid within `batchIntervalSec` (900 s) or sooner when the batch reaches the threshold (`src/lib/poc/books.ts:94-103`). Settlement states are `queued` → `sending` → `settled` (`books.ts:139`). Rand settlement at T+1 is decided but not built in this snapshot (decision log, 28 Nov).

**Gap:** ArcRail gives away, free, what Yoco charges 1.5% for (instant). That is the differentiator, and it is honest because the rail settles in under a second ([Arc EVM compatibility](https://docs.arc.io/arc/concepts/evm-compatibility)). What is missing is the schedule choice and the guard rails: no first-payout hold for new merchants, no hold during risk review beyond per-receipt holds, and no per-merchant setting.

**Recommendation (R7):** keep instant USDC as the default and say so on every surface. Add a per-merchant payout setting with three values, `instant` (default for USDC), `daily` (one batch a day, for rand T+1 and merchants who want one line a day in their bank) and `manual`. Pause payouts while a merchant is not verified (R3). This also gives the rand simulation its T+1 schedule for free.

### 2.4 Payout rules and minimums

**Benchmark:** Yoco pays out a balance of R10 or more and rolls smaller balances over ([payouts guide](https://support.yoco.help/en/articles/109595-yoco-payouts-guidelines-schedule-reports); the plans article says R50, a conflict, probably the Instant minimum). Yoco payout statuses are `sent`, `paid` (can revert for 5 business days), `unpaid` and `failed` ([payouts API](https://developer.yoco.com/api-reference/yoco-api/payouts/introduction.md)). Stripe payouts can show `paid` and later flip to `failed` ([payout object](https://docs.stripe.com/api/payouts/object)).

**ArcRail today:** the batch threshold is the minimum for an instant payout; below it, payouts wait at most 15 minutes. A USDC payout on Arc cannot bounce the way a bank payout can: it either lands in a block or it does not (`src/lib/poc/payouts.ts`, `engineOutcome`).

**Gap:** none material for USDC. For the rand simulation, the bank-style `paid` → `returned` path is missing.

**Recommendation:** when rand payouts are simulated, give them Yoco's four states (`sent`, `paid`, `returned`, `failed`) so the books can show a returned payout. Low priority (R20).

### 2.5 Refunds

**Benchmark**
- **Yoco:** refunds come from the Yoco balance; full, partial or item-level, from the app, POS or Checkout API; fail on sales older than 90 days. Help centre quote: "Debit card payments can only be refunded on the same day as the original payment." ([refunds](https://support.yoco.help/en/articles/109539-how-to-refund-a-payment)). Whether the fee is returned is not published.
- **Ozow:** refunds come from a pre-funded float, go back to the original method only, can be partial, have a 14-day default window (extendable to 360), and cost R3.00 real-time. The One API takes an `Idempotency-Key` on every refund ([refunds](https://hub.ozow.com/payment-methods/refunds.md); [refund API](https://hub.ozow.com/integration-methods/apis/payment-operations/refund-a-payment.md); [pricing](https://ozow.com/pricing)).
- **Stripe:** refunds draw on the available balance; processing fees are not returned; statuses `pending`, `requires_action`, `succeeded`, `failed`, `canceled` ([refunds](https://docs.stripe.com/refunds)). Stablecoin refunds go back as stablecoin to the original wallet ([stablecoin payments](https://docs.stripe.com/payments/stablecoin-payments)).
- **Xero:** a refund is a credit note, then a payment of that credit note (`ARCREDITPAYMENT`) ([credit notes](https://developer.xero.com/documentation/api/accounting/creditnotes); [types](https://developer.xero.com/documentation/api/accounting/types)).

**ArcRail today:** `Refund` exists only for a payout that went out twice (`due` → `sending` → `refunded`, `src/lib/poc/books.ts:125-131`). Overpayments are held as customer credit in 2200 (`books.ts:496`), but nothing sends them back. Credit notes exist in the books (`createSales` with `credit_note`), with no money attached.

**Gap:** this is the largest functional gap against every benchmark. A merchant cannot refund a customer.

**Recommendation (R2):** add customer refunds: a `CustomerRefund` (`requested` → `sending` → `refunded` / `failed`), full or partial up to the amount paid less earlier refunds, sent in USDC from the merchant's settled funds to the payer's address (the `from` of the receipt), with a credit note posted in the books (Xero pattern) and an idempotency key per refund (Ozow pattern). Refund the overpayment credit in 2200 through the same path. See decision D2 for who bears the fee.

### 2.6 Chargebacks and disputes

**Benchmark:** Ozow says of Pay by Bank: "Once a payment is confirmed, it can't be reversed by the customer, and there is no chargeback process" ([pay by bank](https://hub.ozow.com/payment-methods/money-in/pay-by-bank.md)); PayShap Request is likewise irrevocable ([PayShap Request](https://hub.ozow.com/payment-methods/money-in/payshap-request.md)). Stripe stablecoin payments have "Dispute support: No" ([stablecoin payments](https://docs.stripe.com/payments/stablecoin-payments)). Yoco card chargebacks give the merchant 3 working days to send evidence, take 30–90 days, and can be raised up to 18 months after the sale ([chargebacks FAQ](https://support.yoco.help/en/articles/109516-chargebacks-faqs); [Yoco balance](https://support.yoco.help/en/articles/109523-yoco-balance)).

**ArcRail today:** none, correctly for a push payment.

**Gap:** no customer-facing route to complain, which consumer-protection rules may require; Ozow's terms say such rules "may override the Merchant's own refund or dispute policies" ([terms](https://ozow.com/terms-conditions)).

**Recommendation (R15):** state the stance plainly in the payer terms ("USDC payments are final; ask the merchant for a refund") and add a simple "report a problem" record on the pay page that the merchant sees. When simulated card payments arrive, model chargebacks then. See decision D6.

### 2.7 Failed, abandoned and expired payments

**Benchmark:** Yoco checkouts expire between 30 minutes and 70 days after creation, set by the merchant (`expiresAt`); `checkout.expired` is an opt-in webhook ([create checkout](https://developer.yoco.com/api-reference/checkout-api/checkout/create-checkout.md); [listen for events](https://developer.yoco.com/guides/online-payments/webhooks/listen-for-events.md)). Ozow treats Cancelled, Abandoned and Error as final and starts a new transaction for a retry; Voided sends no notification ([statuses](https://hub.ozow.com/integration-methods/statuses.md)). Stripe returns a failed attempt to `requires_payment_method` rather than a terminal state ([PaymentIntent lifecycle](https://docs.stripe.com/payments/paymentintents/lifecycle)).

**ArcRail today:** an invoice pay link lives 24 hours (`sales.payLink`, `src/lib/poc/api.server.ts:238`) and a quick-sale request 1 hour (`intent.create`, `api.server.ts:240`); asking for the invoice's pay link again issues a fresh one for what is owed. A request is also expired when its invoice is voided (`books.ts:579`). A late payment still matches: if the memo or amount tag points at an expired request, `reconcile` reopens it and records "late payment: expired intent reopened" (`books.ts:703-708`). A payment to a voided invoice becomes an exception (`books.ts:696-702`).

**Gap:** two smaller problems than they first look. First, 24 hours is shorter than an invoice's payment terms; an invoice due in 14 days has a dead pay link on day 2 until someone asks for a new one. Second, the amount tag is released when a request closes (`freeTag` only reserves tags of open or part-paid requests, `books.ts:402`), so after expiry the same tag can be given to a new request, and a late payment by tag alone then matches the newest request with that tag (`pickIntent`, `books.ts:586-591`). Memo payments are not affected.

**Recommendation (R9):** make the expiry a per-link setting, defaulting to the invoice due date for invoice links and 24 hours for quick sales (Yoco allows 30 minutes to 70 days and defaults to 24 hours from Jan 2027). Keep an expired request's tag out of reuse for a grace period (for example 30 days), and make the memo payment the default reference for long-lived links so tags do not run out. See decision D7.

### 2.8 Limits, reserves and holds

**Benchmark:** Yoco may withhold settlement into a Reserve Account when verification is incomplete, fraud is suspected or disputes are pending, and may pause payouts up to 7 working days for a security review ([Payment T&Cs Sept 2026, cl. 10.9](https://a.storyblok.com/f/111633/x/523c4cd452/yoco-payment-services-t-cs-september-2026-docx.pdf); [payouts guide](https://support.yoco.help/en/articles/109595-yoco-payouts-guidelines-schedule-reports)). The Checkout API minimum is R2.00 ([testing](https://developer.yoco.com/docs/checkout-api/testing.md)). Ozow sets no limit of its own on Pay by Bank; the customer's bank limits apply ([pay by bank](https://hub.ozow.com/payment-methods/money-in/pay-by-bank.md)). Ozow's settlement line items include a `reserve` type ([reconcile settlements](https://hub.ozow.com/integration-methods/apis/payment-operations/reconcile-settlements.md)).

**ArcRail today:** stronger than the benchmarks on per-payment controls: a receipt above 0.5 USDC is held for review and above 1 USDC blocked, with velocity and blocklist rules and Circle address screening (`src/lib/poc/books.ts:182-189`, `:438`; `src/lib/poc/compliance.server.ts`). Engine caps are 1 USDC a transfer and 5 an hour, counted from the chain and failing closed (README).

**Gap:** no merchant-level hold (pause all payouts for one merchant) and no reserve concept. Both matter once there is more than one merchant.

**Recommendation (R16):** add a merchant-level payout pause with a reason, shown on the merchant's dashboard, before adding reserves. Reserves can wait until card payments exist.

### 2.9 How they make money

- **Yoco:** transaction fees, the R2 online fixed fee, Plus and Pro subscriptions, Fast and Instant payout fees, hardware, Yoco Capital cash advances (flat fee repaid from daily sales), BNPL ([plans and fees](https://support.yoco.help/en/articles/270145-all-about-yoco-plans-and-fees); [capital](https://www.yoco.com/za/capital); [fees](https://www.yoco.com/za/fees)).
- **Ozow:** percentage and per-item fees paid by the merchant; the payer pays Ozow nothing ([pricing](https://ozow.com/pricing)). Ozow's Xero page states a 0.15% platform fee for its Xero integration ([Ozow and Xero](https://ozow.com/integrations/xero)); older search snippets give other figures, so treat the rate as unverified.
- **Xero:** subscriptions (FY26 operating revenue NZ$2,753.1m, up 31%; ARPC NZ$55.44) plus payments revenue share; partners sign a "standard revenue share agreement" ([FY26 results](https://announcements.asx.com.au/asxpdf/20260514/pdf/06zkqzlkq0xnph.pdf); [payment services guide](https://developer.xero.com/documentation/guides/how-to-guides/payment-services-integration-with-xero)).
- **ArcRail today:** one 1.5% fee on gross. **Inferred opportunity:** ArcRail bundles the accounting that Yoco sells as a Pro-plan Xero integration (R499 a month, [Yoco on Xero](https://apps.xero.com/za/app/yoco)) and that Ozow charges a platform fee for. That bundle, not a cheaper rate, is the pitch.

---

## 3. Technology logic, area by area

### 3.1 API shape

**Benchmark**
- **Yoco** has two APIs ([accepting a payment](https://developer.yoco.com/guides/online-payments/accepting-a-payment.md); [REST API](https://developer.yoco.com/docs/api/using-the-rest-api.md)):
  - **Checkout API** at `https://payments.yoco.com/api`, `Authorization: Bearer sk_test_…|sk_live_…`, camelCase, integer cents. `POST /checkouts` returns a hosted `redirectUrl`; `POST /checkouts/{id}/refund` with an optional `amount`; statuses `created`, `started`, `processing`, `completed`, `expired` ([create checkout](https://developer.yoco.com/api-reference/checkout-api/checkout/create-checkout.md)).
  - **Yoco API** at `https://api.yoco.com/v1` (sandbox `api.yocosandbox.com`), OAuth 2 or API key with scopes, snake_case: payment links, orders, payments, payouts and payout entries.
- **Ozow One API** at `https://one.ozow.com/v1`: OAuth client credentials with scopes (payments, payouts, refunds, settlements, subscriptions, webhooks); `POST /v1/payments` with `amount{currency, value}`, `merchantReference`, `expireAt`, `returnUrl`; returns `redirectUrl` and HATEOAS `links` ([One API](https://hub.ozow.com/api-reference/one-api.md); [hosted checkout](https://hub.ozow.com/integration-methods/apis/money-in/hosted-checkout.md)). The classic SHA512 `HashCheck` API is deprecated ([deprecated hosted checkout](https://hub.ozow.com/integration-methods/apis/deprecated-integrations/hosted-checkout.md)); it returns HTTP 200 even for a rejected request, a design to avoid.
- **Xero:** REST at `api.xro/2.0`, OAuth2 with granular scopes, thin payloads, `If-Modified-Since`, paging ([invoices](https://developer.xero.com/documentation/api/accounting/invoices); [scopes](https://developer.xero.com/documentation/guides/oauth2/scopes)).
- **Stripe:** one object per concern (PaymentIntent, Checkout Session, Invoice, Refund, Payout), `livemode` on every object, dated API versions ([versioning](https://docs.stripe.com/api/versioning)).

**ArcRail today:** one internal endpoint. `POST /api/poc` dispatches on `body.type` (`sales.create`, `pay.simulate`, `settle.queued`, …) (`src/lib/poc/api.server.ts:214`); GETs return the whole books, one payment request, the tracker rows or a report (`api.server.ts:364-400`). Every POST must be same-origin (`api.server.ts:402`). No API keys, no versioning, no merchant scoping.

**Gap:** no external API at all, so no plugin, no POS and no merchant system can create a payment request. Every benchmark leads with this.

**Recommendation (R5):** add a small, versioned, key-authenticated public API for the MVP's core: `POST /v1/payment_requests` (amount, currency `ZAR` or `USDC`, reference, expiry, return URL) returning a hosted pay URL; `GET /v1/payment_requests/{id}`; `POST /v1/payment_requests/{id}/refunds`; `GET /v1/payouts` and `GET /v1/payouts/{id}/entries`. Use test and live key prefixes (`ar_test_`, `ar_live_`) even while only testnet exists, so test mode is explicit from day one (Yoco and Stripe pattern), and put `mode` on every object. Return proper 4xx codes, never a 200 with an error inside (Ozow's legacy mistake). See decision D4.

### 3.2 Idempotency

**Benchmark:** Yoco: `Idempotency-Key` on POST, kept 24 hours; a replay returns the original response with `Idempotent-Replayed: true`; 409 while in flight; 422 or 400 on a different body ([Checkout idempotency](https://developer.yoco.com/docs/checkout-api/idempotency.md); [Yoco API idempotency](https://developer.yoco.com/docs/api/idempotency.md)). Stripe: up to 255 characters, kept at least 24 hours, first response replayed including 500s ([idempotent requests](https://docs.stripe.com/api/idempotent_requests)). Xero keeps keys only 6 minutes ([idempotency](https://developer.xero.com/documentation/guides/idempotent-requests/idempotency)). Circle requires a UUID `idempotencyKey` on every transfer; 201 means new, 200 means an existing transfer was returned ([create transfer](https://developers.circle.com/api-reference/wallets/developer-controlled-wallets/create-developer-transaction-transfer)).

**ArcRail today:** strong on the money-moving side and absent at the edge. Every engine send carries a request id derived from the subject and amount already paid, so a retry replays rather than re-signs (`src/lib/poc/apiguard.ts:12`); signed bytes or the full Circle request are sealed in a hash-chained journal before broadcast (README, "Write-ahead journal", "Sealed journal"); records are saved as `sending` before the engine is called. But the HTTP API has no `Idempotency-Key`: a double-clicked "Create invoice" makes two invoices.

**Recommendation (R6):** accept `Idempotency-Key` on every public POST, keep keys 24 hours, replay the stored response with `Idempotent-Replayed: true`, return 409 while in flight and 422 for the same key with a different body (Yoco's exact rules). Use the same key as the engine request id where a POST moves money.

### 3.3 Webhooks: events, signatures and retries

**Benchmark**

| | Yoco | Ozow One API | Xero | Stripe | Circle |
|---|---|---|---|---|---|
| Signing | Standard Webhooks: HMAC-SHA256 over `id.timestamp.body`, base64, `whsec_` secret ([verifying](https://developer.yoco.com/guides/online-payments/webhooks/verifying-the-events)) | Svix: same construction, 300 s window ([verify a webhook](https://hub.ozow.com/integration-methods/apis/money-in/verify-a-webhook.md)) | HMAC-SHA256 of the body, base64, `x-xero-signature` ([webhooks](https://developer.xero.com/documentation/guides/webhooks/overview)) | `t=…,v1=…` HMAC-SHA256 over `t.body`, 5-min tolerance ([webhooks](https://docs.stripe.com/webhooks)) | ECDSA over the body, key fetched by `X-Circle-Key-Id`; no timestamp ([verify signatures](https://developers.circle.com/api-reference/verify-webhook-signatures)) |
| Events | `payment.succeeded`, `refund.succeeded`, `refund.failed`, `checkout.expired` | `transaction.complete`, `refund.complete`, `subscription.*` | `INVOICE`, `PAYMENT`, `CONTACT`, `CREDIT NOTE` × `CREATE`/`UPDATE` | `payment_intent.succeeded`, `checkout.session.completed`, `charge.refunded`, `payout.paid`, … ([event types](https://docs.stripe.com/api/events/types)) | `transactions.inbound` (outbound wording unverified) |
| Retries | Immediately, 5 s, 5 m, 30 m, 2 h, 5 h, 10 h, 10 h; disabled after 5 days failing ([listen for events](https://developer.yoco.com/guides/online-payments/webhooks/listen-for-events.md)) | Not documented | Every 15 min for 24 h; events kept 31 days and replayed in order | Up to 3 days, exponential | At least once; schedule not published |
| Payload | Snapshot | Thin or full | Thin (fetch the resource) | Snapshot (thin events newer) | Snapshot |
| Ordering | Not stated | Not stated | Sequenced (`firstEventSequence`) | Not guaranteed | Not guaranteed |

Common rules in all of them: verify the raw body in constant time, dedupe on the event id, respond 2xx fast and work asynchronously, never treat the browser redirect as proof of payment (Yoco and Ozow both say this explicitly).

**ArcRail today:** no outbound webhooks. The pay page and the live tracker poll `GET /api/poc/intent/{id}` and `/pipeline`, each of which triggers a throttled chain sync (`api.server.ts:372-381`). Inbound, ArcRail polls the chain rather than subscribing to Circle notifications.

**Recommendation (R4):** send merchant webhooks using **Standard Webhooks** (the scheme Yoco and Ozow-via-Svix both use, so SA developers already have the code): headers `webhook-id`, `webhook-timestamp`, `webhook-signature: v1,<base64>`; HMAC-SHA256 over `id.timestamp.body`; `whsec_` secret shown once; reject timestamps over 5 minutes old; Yoco's retry ladder; a delivery log the merchant can see and replay. Events, named `resource.event` like Stripe and Yoco, are in section 4.4. Store every event in the books first, so a webhook is a notification of a ledger fact, never the source of one.

### 3.4 Test and live modes

**Benchmark:** Yoco's key prefix decides the mode, test transactions stay out of Sales History, and live keys unlock only after a domain is verified ([authentication](https://developer.yoco.com/docs/checkout-api/authentication.md)). Ozow's `IsTest=true` skips the bank step but, on Ozow's own warning, testing in production can settle real money ([test cases](https://hub.ozow.com/integration-methods/apis/deprecated-integrations/payin-test-cases-payments-api.md)). Stripe separates every object by `livemode` and offers test clocks ([keys](https://docs.stripe.com/keys); [test clocks](https://docs.stripe.com/billing/testing/test-clocks)).

**ArcRail today:** testnet only by construction; chain 5042 (mainnet) is refused before any key is used (README). A view-only copy refuses every POST (`src/lib/poc/guard.ts`, `pocGate`).

**Recommendation:** fold into R5: `mode: "test"` on every object now, so mainnet later is a new mode, not a migration.

### 3.5 Reconciliation and reporting

**Benchmark**
- **Yoco:** payout CSV per payout (amount, sales, fees, itemised transactions); `GET /v1/payouts/{id}` with `gross_amount`, `fee_amount`, `net_amount`; payout entries typed `payment`, `refund`, `fee`, `dispute`, `adjustment`, `capital`, … ([fetch payout](https://developer.yoco.com/api-reference/yoco-api/payouts/fetch-payout-v-1-payouts-payout-id-get.md); [payout entries](https://developer.yoco.com/api-reference/yoco-api/payouts/list-payout-entries-v-1-payouts-payout-id-payout-entries-get.md)). Yoco sends no notification per payout ([payouts guide](https://support.yoco.help/en/articles/109595-yoco-payouts-guidelines-schedule-reports)).
- **Ozow:** settlements with a `reference` that appears on the bank statement, and line items typed `transaction`, `refund`, `payout`, `adjustment`, `chargeback`, `reserve`; match on `reference`, not amount and date ([reconcile settlements](https://hub.ozow.com/integration-methods/apis/payment-operations/reconcile-settlements.md)).
- **Stripe:** an append-only ledger of balance transactions, each pointing at its source, moving `pending` → `available`; the payout reconciliation report maps each bank deposit to the transactions it settled, except instant payouts, which Stripe cannot attribute ([balance transaction types](https://docs.stripe.com/reports/balance-transaction-types); [payout reconciliation](https://docs.stripe.com/reports/payout-reconciliation)).
- **Xero:** gateway receipts go to a clearing account with payments enabled; fees go to an expense account; when the net payout arrives, the clearing account empties and Xero suggests the match, so "the user just needs to click OK" ([processor receipts](https://developer.xero.com/documentation/guides/how-to-guides/handling-payment-processor-receipts-in-xero)).

**ArcRail today:** this is where ArcRail is ahead. Every receipt, fee and payout is ArcRail's own transaction, so the books post them as they happen; the live tracker shows each payment's stage (`requested` → `paid` → `matched` → `fee` → `payout` → `settled`) with flags (`src/lib/poc/pipeline.ts:8-12`); month close compares the chain balance with the ledger (`runClose`, `api.server.ts:327`); reports cover P&L, balance sheet, trial balance, aged receivables and payables, VAT201, cash summary and general ledger (`src/lib/poc/reports.ts`). A batch payout carries several settlements, so ArcRail already attributes every payout, including instant ones, to its receipts, which Stripe cannot do for instant payouts.

**Gap:** the view is per payment; there is no per-payout statement (one payout, its entries, gross, fee, net) and no export a merchant can hand an accountant or import into Xero.

**Recommendation (R10):** add a payout statement screen and CSV per payout and per period, with Yoco's columns (gross, fee, net, entries by type) and Ozow's rule (a `reference` on each payout that also appears in the on-chain memo or the bank line). Add a Xero-compatible export (bank statement CSV in Xero's import format) for merchants who keep Xero.

### 3.6 Integrations

**Benchmark:** Yoco has WooCommerce, Shopify and Wix plugins and a Xero integration that needs the Pro plan; both public reviews of the Xero listing are 1-star, citing reconciliation and sync problems ([plugins](https://developer.yoco.com/plugins/woocommerce.md); [Yoco on Xero](https://apps.xero.com/za/app/yoco)). Ozow lists ten e-commerce plugins and a Dashboard-connected Xero integration ([plugins](https://hub.ozow.com/integration-methods/plugins-and-platforms.md); [Xero](https://hub.ozow.com/integration-methods/plugins-and-platforms/xero.md)). Peach adds a Pay now button to Xero invoices and marks them paid ([Peach and Xero](https://developer.peachpayments.com/docs/dashboard-xero)). Xero's Payment Services API is how a gateway puts a Pay now button on invoices and posts payments back (`PUT /PaymentServices`, branding themes, `PUT /Payments`, fees as a SPEND bank transaction) ([payment services](https://developer.xero.com/documentation/api/accounting/paymentservices)).

**ArcRail today:** none. ArcRail is its own accounting system.

**Inferred lesson:** the 1-star Yoco–Xero reviews show the pain ArcRail's built-in books remove. Merchants who already run Xero will still want a bridge.

**Recommendation (R18):** after the public API, build the Xero bridge as a Payment Service (Pay now on Xero invoices, payments posted back, fees to an expense account, clearing-account pattern). Plugins (WooCommerce first, as Yoco and Ozow both lead with it) come after the API exists.

---

## 4. State machines and event models

Benchmarks first, then ArcRail as it is, then the proposed ArcRail model.

### 4.1 Benchmark state machines

**Stripe PaymentIntent** ([lifecycle](https://docs.stripe.com/payments/paymentintents/lifecycle)). A failed attempt returns to `requires_payment_method`; there is no terminal failed state.

```mermaid
stateDiagram-v2
    [*] --> requires_payment_method
    requires_payment_method --> requires_confirmation
    requires_confirmation --> requires_action
    requires_confirmation --> processing
    requires_action --> processing
    requires_action --> requires_payment_method: declined
    processing --> succeeded
    processing --> requires_payment_method: failed
    processing --> requires_capture
    requires_capture --> succeeded
    requires_payment_method --> canceled
    requires_capture --> canceled
    succeeded --> [*]
    canceled --> [*]
```

**Yoco checkout** ([create checkout](https://developer.yoco.com/api-reference/checkout-api/checkout/create-checkout.md)). Yoco does not define the transitions; the arrows are inferred from the status names and the `checkout.expired` event, which Yoco says can, rarely, precede a late success.

```mermaid
stateDiagram-v2
    [*] --> created
    created --> started: customer opens page
    started --> processing
    processing --> completed: payment.succeeded
    created --> expired: checkout.expired
    started --> expired
    completed --> [*]
    expired --> [*]
```

**Ozow payment (classic statuses)** ([statuses](https://hub.ozow.com/integration-methods/statuses.md)). Cancelled, Abandoned and Error are final; a retry is a new transaction. Voided sends no notification.

```mermaid
stateDiagram-v2
    [*] --> Created
    Created --> Pending: FNB only
    Created --> Complete
    Created --> Cancelled
    Created --> Abandoned
    Created --> Error
    Created --> Voided: bank switched
    Pending --> Complete
    Pending --> PendingInvestigation
    PendingInvestigation --> Complete: support
    PendingInvestigation --> Error: support
    Complete --> [*]
```

**Xero invoice** ([invoices](https://developer.xero.com/documentation/api/accounting/invoices)). Journals post only at AUTHORISED. PAID is reached only by applying payments. An approved invoice is voided, never deleted.

```mermaid
stateDiagram-v2
    [*] --> DRAFT
    DRAFT --> SUBMITTED
    DRAFT --> AUTHORISED
    DRAFT --> DELETED
    SUBMITTED --> AUTHORISED
    SUBMITTED --> DRAFT
    SUBMITTED --> DELETED
    AUTHORISED --> PAID: payments applied
    AUTHORISED --> VOIDED
    PAID --> [*]
    VOIDED --> [*]
    DELETED --> [*]
```

**Circle transfer** ([transaction states](https://developers.circle.com/api-reference/wallets/transaction-states-and-errors)). On Arc, Circle skips `CONFIRMED` and goes `SENT` → `COMPLETE`. Notification pages spell it `CANCELED`; handle both.

```mermaid
stateDiagram-v2
    [*] --> INITIATED
    INITIATED --> QUEUED
    QUEUED --> CLEARED
    CLEARED --> SENT
    SENT --> COMPLETE: Arc, instant finality
    SENT --> CONFIRMED: other chains
    CONFIRMED --> COMPLETE
    SENT --> STUCK
    STUCK --> SENT: accelerate
    INITIATED --> CANCELLED
    QUEUED --> CANCELLED
    QUEUED --> DENIED
    SENT --> FAILED
    COMPLETE --> [*]
```

**Payouts: Stripe, then Yoco** ([Stripe payout object](https://docs.stripe.com/api/payouts/object); [Yoco payouts](https://developer.yoco.com/api-reference/yoco-api/payouts/introduction.md)). Both allow a "paid" payout to turn into a failure days later.

```mermaid
stateDiagram-v2
    [*] --> pending
    pending --> in_transit
    pending --> canceled
    in_transit --> paid
    in_transit --> failed
    paid --> failed: can flip within 5 business days
    paid --> [*]
```

```mermaid
stateDiagram-v2
    [*] --> sent
    sent --> paid
    sent --> failed: rejected at once
    paid --> unpaid: bank returns it within 5 business days
    paid --> [*]
```

### 4.2 ArcRail as it is (commit 1a114b7)

**Payment request (`Intent`)** — `src/lib/poc/books.ts:66`, transitions in `applyToIntent` (`books.ts:490`), `reconcile` (`books.ts:610`, `:703`), `expireIntent` (`books.ts:522`). An expired request reopens on a late payment; a paid one that is paid again holds the extra as customer credit.

```mermaid
stateDiagram-v2
    [*] --> open
    open --> partly_paid: less than due
    open --> paid: exact
    open --> overpaid: more than due
    partly_paid --> paid
    partly_paid --> overpaid
    paid --> overpaid: paid again, held as credit
    open --> expired: TTL, void or superseded
    partly_paid --> expired: void or written off
    expired --> open: late payment reopens it
    paid --> [*]
    overpaid --> [*]
```

**Settlement (one receipt's payout)** — `books.ts:134-151`. A refusal returns it to `queued` with a reason and a fresh attempt id.

```mermaid
stateDiagram-v2
    [*] --> queued: receipt matched, fee posted
    queued --> sending: saved before the engine call
    sending --> settled: tx seen on chain
    sending --> queued: refused, dropped or reverted
    queued --> queued: joins batch if net below 1 USDC
    settled --> [*]
```

**Payout batch** — `books.ts:153-160`.

```mermaid
stateDiagram-v2
    [*] --> open: first small payout
    open --> sending: 15 min passed or threshold reached
    sending --> settled
    sending --> open: refused
    settled --> [*]
```

**Duplicate-payout refund** — `books.ts:125-131`. This is ArcRail's only refund.

```mermaid
stateDiagram-v2
    [*] --> due: duplicate payout detected
    due --> sending
    sending --> refunded
    sending --> due: refused
    refunded --> [*]
```

**Sales invoice (`DocStatus`)** — `books.ts:46`, `approveSales` (`:280`), `refreshStatus` (`:324`), `voidSales` (`:310`). This already mirrors Xero, with `partly_paid` and `overdue` shown as states (Xero keeps them inside AUTHORISED).

```mermaid
stateDiagram-v2
    [*] --> draft
    draft --> awaiting_approval
    draft --> awaiting_payment: approve, journal posted
    awaiting_approval --> awaiting_payment
    awaiting_payment --> partly_paid
    awaiting_payment --> overdue: past due date
    partly_paid --> paid
    overdue --> paid
    awaiting_payment --> paid
    awaiting_payment --> void
    partly_paid --> void
    paid --> [*]
    void --> [*]
```

### 4.3 What the comparison says

1. **ArcRail's invoice machine is already Xero's.** Keep it.
2. **ArcRail's payment request mixes two things Stripe separates:** whether the link is usable (open or expired) and how much money has arrived (unpaid, part paid, paid). Stripe's Checkout Session keeps `status` and `payment_status` apart ([session object](https://docs.stripe.com/api/checkout/sessions/object)). ArcRail copes today by flipping `expired` back to `open` on a late payment, which works but loses the fact that the payment was late from the status itself (it survives only in the rule text). Two fields would make "expired, then paid late" a state a merchant and a webhook can see.
3. **ArcRail has no refund machine for customers** (section 2.5).
4. **ArcRail's settlement machine is safer than the benchmarks' payout machines:** a USDC payout on Arc is final on inclusion ([Arc EVM compatibility](https://docs.arc.io/arc/concepts/evm-compatibility)), so there is no "paid then returned" path. The rand simulation should add one, because real bank payouts have it.

### 4.4 Proposed ArcRail event model (R4)

Events are written to the books first, then delivered. Names follow `resource.event`. Each carries `id`, `type`, `created`, `mode` and a snapshot of the object.

| Event | When | Benchmark equivalent |
|---|---|---|
| `payment_request.created` | A link or invoice request is created | Stripe `checkout.session.created`-like |
| `payment_request.expired` | The link expires with nothing paid | Yoco `checkout.expired` |
| `payment.received` | A receipt is seen on chain (or simulated rand arrives), before matching | Ozow `Pending` |
| `payment.succeeded` | Matched to a request; carries `amount`, `paid`, `due` and how it matched (tag, memo, rule or manual) | Yoco `payment.succeeded`, Stripe `payment_intent.succeeded` |
| `payment.held` | Held or blocked by risk rules | none (ArcRail-specific) |
| `payment.released` | A held payment is approved | none |
| `invoice.paid` | The invoice reaches `paid` | Stripe `invoice.paid`, Xero `INVOICE UPDATE` |
| `refund.succeeded` / `refund.failed` | A customer refund lands or fails | Yoco `refund.succeeded` / `refund.failed` |
| `payout.queued` | A settlement is queued or joins a batch | none |
| `payout.paid` | The payout transfer is on chain | Stripe `payout.paid` |
| `payout.failed` | Refused; carries the plain-words reason | Stripe `payout.failed` |

```mermaid
sequenceDiagram
    participant C as Customer
    participant P as ArcRail pay page
    participant A as Arc chain
    participant B as ArcRail books
    participant M as Merchant system
    C->>P: open pay link
    C->>A: send USDC with memo or tag
    A-->>B: chain sync sees transfer
    B->>B: post receipt, match, post fee
    B-->>M: payment.succeeded, signed
    B->>A: payout net to merchant wallet
    A-->>B: payout in block
    B-->>M: payout.paid, signed
    M-->>B: 2xx within 15 s
    Note over B,M: retries at 5 s, 5 m, 30 m, 2 h, 5 h, 10 h, 10 h
```

**Proposed payment request (R12):** two status fields, so "expired, then paid late" and "paid, then refunded" are visible states.

```mermaid
stateDiagram-v2
    state LinkStatus {
        [*] --> open
        open --> expired: expiry or void
    }
    state PaymentStatus {
        [*] --> unpaid
        unpaid --> partly_paid
        unpaid --> paid
        partly_paid --> paid
        paid --> refunded: full refund
        paid --> partly_refunded
    }
```


---

## 5. UI and UX

### 5.1 Customer pay flow

**Benchmark**
- **Yoco:** a payment link or invoice opens a Yoco-hosted page, with no account needed. Methods are card, Apple Pay and Google Pay, with 3-D Secure where required; invoices also carry a QR code and bank details for EFT ([payment link](https://www.yoco.com/za/payment-link/); [invoicing](https://www.yoco.com/za/invoicing)). From 21 Jan 2027 a checkout with no expiry set expires after 24 hours; the payer then sees an expired page and is sent to the merchant's cancel URL, and a payment already under way can still finish up to 30 minutes later ([expiring a checkout](https://developer.yoco.com/guides/online-payments/expiring-a-checkout.md)).
- **Ozow:** choose Pay by Bank, pick a bank, then either approve in the bank app (Capitec Pay, Absa Pay, FNB, Nedbank) or sign in to internet banking on Ozow's page and approve; then return to the merchant ([pay by bank](https://hub.ozow.com/payment-methods/money-in/pay-by-bank.md)). PayShap Request shows a countdown while the payer approves in their banking app ([PayShap guide](https://ozow.com/blog/payshap-request-a-step-by-step-user-guide)). The current hosted checkout returns the payer to one `returnUrl` whether they paid or cancelled ([hosted checkout](https://hub.ozow.com/integration-methods/apis/money-in/hosted-checkout.md)).
- **Xero:** the invoice email has a Pay now button; the merchant sees when the customer opened it ([send invoices](https://www.xero.com/za/accounting-software/send-invoices/); [payment services](https://www.xero.com/za/campaigns/payment-services)).
- **Stripe:** the hosted invoice page shows status and offers invoice and receipt PDFs. Its link expires 30 days after the due date (at most 120 days) and then offers a page where the payer enters an email to get a fresh link ([hosted invoice page](https://docs.stripe.com/invoicing/hosted-invoice-page)).
- **Shared rule:** the redirect back to the merchant is never proof of payment. Yoco and Ozow both say so in the pages above.

**ArcRail today:** `/pay/$id` shows the merchant, the invoice items, the amount (with its reference tag), a QR code, a memo-payment option, a parts plan when the amount is over the 1 USDC cap, and the fee and net after payment, with an explorer link to the transaction (`src/routes/pay.$id.tsx`). It reads only one request's public view (`src/lib/poc/payview.ts`). The public invoice view is `/i/$id` (`src/routes/i.$id.tsx`).

**Gap:** the pay page is honest and detailed, but it speaks the operator's language (tags, parts, caps, testnet routing). There is no rand option yet, no payer-facing success screen that works as a receipt, no expired-link page with a way forward, and no merchant branding.

**Recommendations:** R11 (receipts) and R9 (expiry with a recovery path: "this link has expired, ask the merchant for a new one" plus the merchant's contact, as Stripe does). Keep the operator detail behind a "details" toggle so the default view is amount, merchant, pay button and status. The UI redesign session (mvp-ui-design) owns the look; these are the states it needs to design for: open, paying, part paid, paid, overpaid, expired, held for review.

### 5.2 Merchant dashboard

**Benchmark**
- **Yoco app:** tabs Hub (reports), Sales (filter by date, status, payment type and staff), Money (balance, payouts, Instant Payout, Capital, tax invoices and statements) and Manage (staff, devices, catalogue) ([App Store listing](https://apps.apple.com/za/app/yoco/id892816357); [Yoco app](https://www.yoco.com/za/app)). Opening a payout lists its transactions and exports a CSV ([reconciling payouts](https://developer.yoco.com/guides/online-payments/reconciliation/reconciling-checkout-api-payments-with-daily-payouts)). Staff get PINs and role permissions; advanced permissions are a Pro feature ([fees](https://www.yoco.com/za/fees); [card machines](https://yoco.com/za/card-machines)).
- **Xero:** a dashboard with revenue, expenses, cash in and out, and customisable widgets ([ZA dashboard](https://www.xero.com/za/accounting-software/dashboard/)). The reconcile screen suggests a match per bank line and the user clicks OK; JAX auto-reconciles only when highly confident and otherwise suggests; mistakes are undone with "Remove and redo"; cash coding codes up to 200 lines at once ([reconcile](https://www.xero.com/za/accounting-software/reconcile-bank-transactions/)). Xero's new design language uses tabular figures and aligned decimals for money ([Xero blog, 13 Nov 2026](https://blog.xero.com/?p=40619)).
- **Stripe:** payout detail lists the transactions it contains; the Disputes tab shows a deadline with Accept or Counter ([payout reconciliation](https://docs.stripe.com/payouts/reconciliation); [responding to disputes](https://docs.stripe.com/disputes/responding)).
- **Ozow:** the dashboard is behind a login. Publicly it is described as transactions, payment requests, one-at-a-time refunds, settlements and integrations ([prerequisites](https://hub.ozow.com/getting-started/prerequisites-and-onboarding.md); [payment requests](https://hub.ozow.com/integration-methods/no-code/payment-requests.md)).

**ArcRail today:** Dashboard, Sales, Purchases, Items, Reconcile (with the live payment tracker, bank rules, exceptions and held payments), Accounting (journals, find and recode, fresh books), Reports and Archive (`src/routes/app.*.tsx`). Money is formatted exactly (`src/lib/poc/money.ts:58`).

**Gap:** ArcRail's accounting screens already go further than Yoco's or Ozow's. What is missing is the **Money** view a Yoco merchant opens first: what I am owed, the next payout, payout history with drill-down, and a refund button on each payment. There are no user roles.

**Recommendations:** R10 (payout history and statement), R2 (refund button on the payment), R1 (roles: owner; staff who can take payments but not refund; accountant read-only, following Yoco's staff permissions). Use tabular figures for amounts, as Xero now does.

### 5.3 Notifications and receipts

**Benchmark:** Yoco sends receipts by SMS or email from card machines and notifies the merchant when a link or invoice is paid, but sends no notification per payout, only a monthly invoice ([digital receipts](https://www.yoco.com/za/articles/digital-receipts); [invoicing](https://www.yoco.com/za/invoicing); [payouts guide](https://support.yoco.help/en/articles/109595-yoco-payouts-guidelines-schedule-reports)). Ozow notifies the merchant immediately and leaves the payer's receipt to their bank's notification ([FAQ](https://ozow.com/faq)). Xero sends automatic invoice reminders before or after the due date, which stop once payment is matched ([invoice reminders](https://www.xero.com/us/accounting-software/invoice-reminders/)). Stripe emails receipts for successful payments and refunds in live mode, each with a web receipt link ([receipts](https://docs.stripe.com/receipts)).

**ArcRail today:** none. No email, SMS or push; no receipt; no reminders. The merchant learns of a payment from the tracker, which polls every 3 seconds (decision log, 27 Nov).

**Recommendation (R11):** a payer receipt page (and optional email) for every successful payment and refund: merchant, invoice, amount in USDC and in rand at the recorded rate, transaction hash with explorer link, and a downloadable PDF. Merchant notifications on payment received, payment held, payout sent and payout failed (better than Yoco, which does not notify per payout). Invoice reminders before and after the due date that stop once the invoice is paid (Xero). All of these are driven by the event model in section 4.4, so they come almost free once R4 exists.

### 5.4 Accessibility and localisation

**Benchmark:** Xero states that xero.com "substantially conforms to WCAG 2.2 AA", but the statement covers the marketing site, not the product ([accessibility](https://www.xero.com/za/accessibility/)). No accessibility statement was found for Yoco or Ozow, and the Yoco app declares no accessibility features on the App Store ([App Store listing](https://apps.apple.com/za/app/yoco/id892816357)). Stripe Checkout supports 34 languages, not Afrikaans or Zulu ([supported languages](https://support.stripe.com/questions/supported-languages-for-stripe-checkout-and-payment-links)). Rand formatting is inconsistent across all of them (`R50 000`, `R10k`, `R1195`, `R1,195`).

**ArcRail today:** some `aria-` attributes (for example 7 in `src/app/DocForm.tsx`, 2 in `src/routes/pay.$id.tsx`); English only; rand formatted as `R 1,234.56` (`src/lib/poc/money.ts:58`).

**Recommendation (R19):** an accessibility pass on the pay page first, since it is the public surface: keyboard flow, labels, contrast, and the payment status announced to screen readers (`aria-live`). Add a short accessibility statement. That alone puts ArcRail ahead of Yoco and Ozow publicly. Pick one rand format and use it everywhere.

---

## 6. Functionality

| Feature | Yoco | Ozow | Xero | ArcRail today |
|---|---|---|---|---|
| Payment links | Yes, single-use, plus a reusable Payment Page | Yes; SMS, email, WhatsApp (R0.35), QR, bulk Excel | Via payment services | Yes (`sales.payLink`, `intent.create`) |
| Invoices | Free; no recurring; sent invoices immutable | Via Xero | Full: quotes, repeating, reminders, approvals | Full: quotes, credit notes, repeating, approvals (`src/lib/poc/books.ts`, `xero.ts`) |
| Pay in rand | Card, EFT, wallets, BNPL | Pay by Bank, PayShap, cards | Via partners | **Not yet** (simulation decided, being built) |
| Pay in stablecoin | No | "Crypto Payments" at 1.5% ([pricing](https://ozow.com/pricing)) | No | Yes, USDC on Arc testnet, matched by memo or amount tag |
| Refunds to customers | Yes | Yes (float) | Credit note plus payment | **No** (duplicate payouts only) |
| Payouts | Daily, weekly, fast, instant | Bulk and instant (R3) | n/a | Instant or batched USDC |
| Bills and supplier payments | No | Payouts API | Bills, batch payments | Bills paid in USDC from an operating wallet |
| Bank rules, reconciliation | Via Xero (Pro plan) | Via Xero | Core feature | Built in, self-reconciling, live tracker |
| Reports | Sales, products, staff | Enterprise monthly reporting | Full suite, analytics, forecasts | P&L, BS, TB, aged, VAT201, cash summary, GL, comparisons |
| Risk holds and screening | Holds and reserves in the T&Cs | Fraud team, AVS | n/a | Per-payment review and block rules, Circle screening |
| Staff roles | PINs and permissions | Not public | User roles | **None** |
| Capital / lending | Yoco Capital | No | No | No (out of scope) |
| POS, card machines | Core business | No | No | No (out of scope) |
| Plugins and API | WooCommerce, Shopify, Wix; two APIs | 10 plugins; One API | App store; full API | **None** |

Sources for the rows are in sections 2, 3 and 5. **Inferred conclusion:** ArcRail's accounting depth is Xero-class, and its settlement speed beats Yoco's paid tier. Its gaps are all at the edges where merchants and customers touch it: refunds, login, API, notifications.

---

## 7. Infrastructure and architecture

**Benchmark**
- **Xero** runs on AWS "with servers in the US" ([Xero and GDPR](https://www.xero.com/au/data/xero-and-gdpr/)), having moved from Rackspace in 2016 (about 1.4 PB, 120 databases) ([CIO](https://www.cio.com/article/203854/xero-completes-major-data-migration-to-amazon-web-services.html)). Its 20–21 Oct 2025 global incident, about 25 hours, was attributed to "an ongoing global issue with" AWS ([Xero status](https://status.xero.com/incidents/8q1vxrlwpkcp)); AWS's own summary puts that event in us-east-1 ([AWS](https://aws.amazon.com/message/101925/)). **Inferred:** a dependency on one region. Xero describes its core as a monolith with large multi-tenant databases that it is breaking up behind an API layer, using Temporal for durable execution ([Built In, 1 Oct 2026](https://builtin.com/articles/how-xeros-vancouver-engineering-hub-building-ai-ready-future)).
- **Yoco:** cloud-native on Kubernetes and AWS, **inferred from a job ad** ([POS engineer ad](https://portfoliojobs.partechpartners.com/companies/yoco-2-04f5d2ab-cf5d-4b75-94c5-ebff46d9ab11/jobs/65237051-senior-fullstack-engineer-pos-team-technology-cape-town-south-africa)). Its privacy policy says personal information may be processed outside South Africa, including on cloud infrastructure ([privacy policy, July 2026, s11](https://a.storyblok.com/f/111633/x/0eeca0ff8c/privacy-policy-july-2026-docx.pdf)). During a July 2026 card incident merchants were told they could "transact in standalone mode", an offline fallback on the terminal ([incident](https://status.yoco.com/incidents/01KY2PA3C9XDR8WNT18630T24W)).
- **Ozow:** "multiple data centres" with "no single points of failure", stress-tested to over 4,000 transactions every 15 seconds; the cloud provider is not named ([Ozow blog, 2022](https://ozow.com/blog/building-a-tech-infrastructure-that-lasts-by-heathesh-bhandari)). A job ad says "AWS or Azure" (**inferred from job ad**, [Greenhouse](https://job-boards.greenhouse.io/ozow/jobs/8012912003)). Staging and production are separate hosts ([getting started](https://hub.ozow.com/getting-started.md)).
- **Circle:** 2-of-2 MPC for wallet keys, with Circle hosting both nodes by default ([key management](https://developers.circle.com/wallets/key-management.md)).
- **Data residency:** none of the SA providers states that data stays in SA. Xero states that it does not.

**ArcRail today:** a single Node 22 process (TanStack Start, Vite) bound to `127.0.0.1` (`vite.config.ts:12`). The books are one JSON file, `.data/poc-books.json`, written to a temp file and renamed, with one writer at a time (`src/lib/poc/store.server.ts:2`, `:27`). Chain reads fail over across four public Arc operators, and settlement needs at least two of them to agree on the block (README, "The proof"; `src/lib/arcrail/rpc.ts`). Signing is by Circle developer-controlled wallets or local keys (README, "Keys"). A view-only copy runs on Netlify with signing off (`scripts/netlify-build.ts`; `src/lib/arcrail/keystore.server.ts:56`).

**Gap:** fine for a single-operator testnet desk, not for many merchants. A JSON file has no concurrent writers, no point-in-time recovery and no per-merchant isolation. Staging and production are not separate.

**Recommendations**
- **R13:** move the books to a transactional database (PostgreSQL) before a second merchant exists: append-only ledger and event tables, merchant id on every row, daily backups with a tested restore. Separate staging from production with different keys and wallets, as Ozow does. Keep the write-ahead signing journal exactly as it is; it is the strongest part of the design.
- Host in an SA cloud region if POPIA's cross-border rules (s72) make that simpler. This is decision D8, not a numbered recommendation, because it is a cost and legal call.
- Keep the multi-operator proof. None of the benchmarks offers it: a merchant can verify settlement without trusting ArcRail.

---

## 8. Tech stack

Labels: **stated** (the company says it) or **inferred from job ad** (with the ad's URL). Nothing here is copied from their code.

| | Languages and frameworks | Platform | Evidence |
|---|---|---|---|
| Yoco | Scala and Kotlin (JVM) backend; React and React Native front end; Python for data | Kubernetes on AWS; AWS/GCP for data | Inferred from job ads ([POS](https://portfoliojobs.partechpartners.com/companies/yoco-2-04f5d2ab-cf5d-4b75-94c5-ebff46d9ab11/jobs/65237051-senior-fullstack-engineer-pos-team-technology-cape-town-south-africa), [data](https://portfoliojobs.partechpartners.com/companies/yoco-2-04f5d2ab-cf5d-4b75-94c5-ebff46d9ab11/jobs/55026461-senior-data-engineer)). Stated: docs published as Markdown with an LLM index, an OpenAPI file and an MCP server ([llms.txt](https://developer.yoco.com/llms.txt)) |
| Ozow | .NET 8 C#, JavaScript, Python, React | Docker, Kubernetes, "AWS or Azure" | Inferred from job ad ([Greenhouse](https://job-boards.greenhouse.io/ozow/jobs/8012912003)). Stated: webhooks via Svix ([verify a webhook](https://hub.ozow.com/integration-methods/apis/money-in/verify-a-webhook.md)) |
| Xero | C#/.NET, React and TypeScript | AWS, Kubernetes, Docker; Temporal | Inferred from job ad ([Built In job](https://builtin.com/job/senior-software-engineer/8034377)); Temporal stated ([Built In article](https://builtin.com/articles/how-xeros-vancouver-engineering-hub-building-ai-ready-future)). Stated: official SDKs generated from OpenAPI 3.0 specs ([Xero-OpenAPI](https://github.com/XeroAPI/Xero-OpenAPI)) |
| Stripe | Ruby with the Sorbet type checker (about 15M lines) | AWS for the card vault | Stated ([Sorbet](https://stripe.dev/blog/sorbet-stripes-type-checker-for-ruby); [security](https://docs.stripe.com/security)) |
| **ArcRail** | TypeScript, React 19, TanStack Start and Router, Tailwind 4, viem, Circle SDKs | Node 22; `node:test`; GitHub Actions CI | `package.json`; `.github/workflows/ci.yml` |

The public GitHub names `github.com/yoco` and `github.com/ozow` belong to unrelated accounts, so neither company publishes code there.

**Lessons (inferred):**
- The benchmarks publish an **OpenAPI spec** and generate SDKs and docs from it (Yoco lists `openapi.json` in its llms.txt; Xero generates its SDKs). Write ArcRail's public API (R5) spec-first.
- Two of the three use an **open webhook standard or a hosted webhook service** (Yoco on Standard Webhooks; Ozow on Svix). ArcRail can implement Standard Webhooks itself in a few hundred lines; it does not need a vendor.
- Yoco and Xero publish docs for **AI agents** (llms.txt, MCP servers). An `llms.txt` for ArcRail's public API is cheap.
- ArcRail's TypeScript end to end, exact bigint money and typed chain client (viem) are sound. Nothing in the benchmarks argues for changing them.

---

## 9. Cybersecurity

**Benchmark**

| Control | Yoco | Ozow | Xero | Stripe | Circle |
|---|---|---|---|---|---|
| Certifications | No public PCI level found; the T&Cs make merchants comply with PCI DSS ([Payment T&Cs cl. 2.3](https://a.storyblok.com/f/111633/x/523c4cd452/yoco-payment-services-t-cs-september-2026-docx.pdf)) | "PCI-DSS Level 1 processes"; PASA-licensed ([security](https://ozow.com/security)) | ISO/IEC 27001:2022, SOC 2; PCI Level 2 merchant, SAQ A ([security](https://www.xero.com/security/)) | PCI Service Provider Level 1, SOC 1/2/3 ([security](https://docs.stripe.com/security)) | SOC 2 Type 2 for Mint and Wallets ([Circle blog](https://www.circle.com/blog/circle-receives-soc-2-type-2-examination-report)) |
| User MFA | Not found | Payer approves every payment at their bank with 2FA ([security](https://ozow.com/security)) | **Mandatory for all users**, no opt-out ([MFA FAQ](https://www.xero.com/security/multi-factor-authentication/faq/)) | Passkeys, hardware keys, TOTP, SSO ([security](https://docs.stripe.com/security)) | n/a |
| API credentials | `sk_test_`/`sk_live_`; live keys need a verified domain ([auth](https://developer.yoco.com/docs/checkout-api/authentication.md)) | OAuth client credentials; secret shown once ([hosted checkout](https://hub.ozow.com/integration-methods/apis/money-in/hosted-checkout.md)) | OAuth2 granular scopes ([scopes FAQ](https://developer.xero.com/faq/granular-scopes)) | Restricted keys, IP and country policies, 7-day rotation overlap ([keys](https://docs.stripe.com/keys)) | Entity secret sent as a single-use ciphertext per request ([entity secret](https://developers.circle.com/wallets/dev-controlled/entity-secret-management.md)) |
| Disclosure | Not found | A bug bounty is mentioned in a 2022 blog post ([blog](https://ozow.com/blog/building-a-tech-infrastructure-that-lasts-by-heathesh-bhandari)) | Bugcrowd VDP, no rewards ([VDP](https://www.xero.com/au/security/vulnerability-disclosure/)) | HackerOne bounty ([security](https://docs.stripe.com/security)) | Not reviewed |
| Merchant guidance | API security page: TLS only, encrypted sensitive data, audit log, rate limits ([API security](https://developer.yoco.com/docs/api/security)) | Shared-responsibility page: vault secrets, verify every notification, separate payout requester and approver ([secure integration](https://hub.ozow.com/getting-started/building-a-secure-integration.md)) | Changelog tightens scopes with dated deadlines ([changelog](https://developer.xero.com/changelog)) | Signature plus IP allowlist on webhooks ([keys](https://docs.stripe.com/keys)) | Verify the raw body; cache the key per id ([verify signatures](https://developers.circle.com/api-reference/verify-webhook-signatures)) |

**ArcRail today** (README, "Security model"; code as cited):
- One signer module; the destination, chain id and calldata are not parameters of the signing function (`src/lib/arcrail/keystore.server.ts`).
- A hash-chained, write-ahead journal; tampering is detected at start-up and signing stops (`src/lib/arcrail/journal.ts`).
- Caps counted from the chain, failing closed; amount, velocity and blocklist rules; Circle address screening (`src/lib/poc/caps.ts`, `src/lib/poc/books.ts:438`, `src/lib/poc/compliance.server.ts`).
- A same-origin check on every POST (`src/lib/arcrail/origin.ts`), a view-only gate (`src/lib/poc/guard.ts`), and 32-byte hex scrubbed from errors (`src/lib/arcrail/plainerror.ts`).
- **No login.** Any same-origin caller can POST any action, including payouts. The README says: "It has no login: do not expose it to a network."

**Gap:** the money-moving core is better guarded than most; the front door has no lock.

**Recommendations**
- **R1:** merchant login with **mandatory MFA**, as Xero requires (passkeys first, TOTP fallback); roles (owner, staff, accountant read-only); and a second approver for payouts and refunds above a limit, which is Ozow's guidance. Every action records who did it.
- **R17:** a security baseline before any public URL: a `security.txt` and disclosure policy (Xero's no-reward VDP is a cheap model); rate limits with 429 and `Retry-After` on public endpoints (Yoco, Xero); secrets in a secrets manager rather than `.env` once real merchants exist; key rotation with an overlap window (Stripe's 7 days); dependency scanning in CI.
- Claim no certification ArcRail does not hold. Yoco's public pages make no PCI-level claim either; only Ozow, Xero, Stripe and Circle do.

---

## 10. System safety and operational processes

### 10.1 Idempotency, retries, rate limits and webhook signing

Covered in sections 3.2 and 3.3. ArcRail's engine-side safety (request ids, sealed journal, `sending` saved before the call, chain-confirmed settlement, operator failover) is already stronger than what Yoco or Ozow document. The gaps are at the HTTP edge (R6) and outbound webhooks (R4).

### 10.2 Reconciliation controls

**Benchmark:** Ozow says to match settlement to bank deposit on `reference`, not amount and date, and to treat the bank statement as the source of truth ([reconcile settlements](https://hub.ozow.com/integration-methods/apis/payment-operations/reconcile-settlements.md)). Xero's bank feed requires the opening balance plus all lines to equal the closing balance, and uses `TransactionId` for duplicate detection ([statements](https://developer.xero.com/documentation/api/bankfeeds/statements)). Stripe keeps an append-only ledger moving `pending` → `available` ([balance transactions](https://docs.stripe.com/reports/balance-transaction-types)).

**ArcRail today:** each observed transfer is recorded once, by hash (`observe`, `src/lib/poc/books.ts:465`). An outbound transfer ArcRail did not create becomes an exception, "Money left the collection wallet without an ArcRail instruction" (`reconcile`, `books.ts:607`). Duplicate payouts are detected and refunded. Month close compares the chain balance with the ledger (`runClose`). This is the self-reconciliation the decision log calls the differentiator, and it holds up against every benchmark.

**Recommendation (part of R14):** run the month-close comparison on every sync, not only at close, and alert the operator whenever the difference is not zero. Ozow's and Xero's balance rules are what auditors expect to see.

### 10.3 Status, incidents and uptime

**Benchmark:** Yoco runs a public status page on incident.io with components for card machines, online payments, the app and payouts ([status.yoco.com](https://status.yoco.com/)). Xero's Atlassian status page groups components by product and region, including South Africa, with RSS feeds; in the Oct 2025 incident it named the cause within 23 minutes and posted updates every 1–8 hours ([status.xero.com](https://status.xero.com/); [incident](https://status.xero.com/incidents/8q1vxrlwpkcp)). Circle's status page lists components per chain, mainnet and testnet ([status.circle.com](https://status.circle.com/)). No official Ozow status page was found. **None** of them publishes an uptime percentage or SLA on the pages opened.

**ArcRail today:** a network status endpoint for the operator (`GET /api/poc/network`); no public status page; no alerting.

**Recommendation (R14):** a public status page with four components (pay pages, payments in, payouts, and Arc as seen by ArcRail, fed from the existing operator checks), plus a one-page incident runbook: who declares an incident, first post within 30 minutes, a set update interval, "monitoring" before "resolved", and a short note afterwards. Watch Circle's status page as an upstream dependency.

### 10.4 Change management, versioning and testing

**Benchmark:** Stripe publishes dated API versions, with monthly non-breaking releases and two breaking releases a year, and pins each account to a version ([versioning](https://docs.stripe.com/api/versioning); [blog](https://stripe.com/blog/api-versioning)). Xero has no dated versions but labels each changelog entry additive, behaviour change or breaking, with target dates, and gives about 18 months for its scope change ([changelog](https://developer.xero.com/changelog)). Ozow keeps its deprecated API running with no new features and no end date ([deprecated hosted checkout](https://hub.ozow.com/integration-methods/apis/deprecated-integrations/hosted-checkout.md)). Yoco locks live keys until a domain is verified, and test transactions never mix with live sales ([auth](https://developer.yoco.com/docs/checkout-api/authentication.md)).

**ArcRail today:** CI runs typecheck, lint, tests and build on every push (`.github/workflows/ci.yml`); live flows are audited on chain, with each fix written test-first (`docs/AUDIT_LIVE.md`); the decision log records every change of behaviour.

**Recommendation (part of R5):** version the public API from its first release (`/v1`), keep a changelog with Xero's three labels, and promise a deprecation window. Cheap now, expensive later.

### 10.5 Fraud and risk

**Benchmark:** Stripe Radar scores every payment and lets rules allow, block, review or request 3DS ([Radar](https://docs.stripe.com/radar)). Ozow flags repeated voucher purchases and freezes accounts with the bank's fraud team ([Ozow blog](https://ozow.com/blog/how-to-protect-your-business-against-payment-fraud)). Ozow calls a merchant verification webhook before every payout and does not move money if it fails ([send a payout](https://hub.ozow.com/integration-methods/apis/money-out/send-a-payout.md)). Yoco excludes high-risk transactions from Instant Payout and holds funds during review ([instant payout](https://support.yoco.help/en/articles/109522-instant-payout)).

**ArcRail today:** a scored rule engine with allow, review and block (`assess`, `src/lib/poc/books.ts:438`); Circle address screening that can only tighten a decision; an optional payout allowlist; caps counted from the chain; held receipts kept in a liability account (2160) until released.

**Recommendation:** add Ozow's two-person rule for payouts and refunds above a limit (part of R1) and a merchant-level pause (R16). ArcRail's rule engine is already Radar-shaped; it needs a review-queue screen more than new rules.

---

## 11. Ranked recommendations

Ranked by impact on a credible MVP: what a merchant, an investor or a partner bank would notice missing first.

| # | Recommendation | Benchmark it follows | Size | Covered elsewhere? |
|---|---|---|---|---|
| **R1** | **Merchant login with mandatory MFA, roles, and a second approver for large payouts and refunds** | Xero mandatory MFA; Yoco staff permissions; Ozow requester and approver | M | The decision log lists merchant login as pending (passkeys with email fallback) |
| **R2** | **Customer refunds**, full or partial, in USDC to the payer's address, with a credit note and an idempotency key | Yoco, Ozow, Stripe, Xero | M | No |
| **R3** | **Merchant record and verification status that gates payouts** (simulated checks on testnet) | Yoco and Ozow staged onboarding | M | mvp-compliance owns the FICA rules; this is the data model and the gate |
| **R4** | **Signed merchant webhooks** (Standard Webhooks), an event log, a retry ladder and a delivery log | Yoco, Ozow (Svix), Stripe | M | No |
| **R5** | **A small public API, written spec-first** (`/v1/payment_requests`, refunds, payouts), test and live keys, `mode` on every object, a changelog and deprecation window | Yoco Checkout API, Ozow One API, Stripe | L | No |
| **R6** | **`Idempotency-Key` on every public POST**: 24 h, replay header, 409 and 422 rules | Yoco, Stripe | S | The engine side is already done |
| **R7** | **Per-merchant payout schedule**: instant (USDC default), daily (rand T+1), manual; paused while unverified | Yoco and Stripe schedules | S | The fiat simulation needs the daily schedule |
| **R8** | **Minimum fee per payment**, with the fee shown before payment | Ozow 1.5% min R1; Peach and Yoco fixed parts | S | No |
| **R9** | **Per-link expiry** (invoice due date, or 24 h for quick sales), an expired page that offers a way forward, and no reuse of an expired request's tag for a grace period | Yoco 24 h default from Jan 2027; Stripe 24 h and invoice-link recovery | S | No |
| **R10** | **Payout statements**: history, drill-down, CSV per payout and per period, a Xero-format export | Yoco payout CSV and entries API; Ozow settlement line items | M | mvp-xero-insights may touch exports |
| R11 | Payer receipts, merchant notifications (payment, hold, payout) and invoice reminders | Yoco, Stripe, Xero | M | No |
| R12 | Split link status from payment status so "paid late" and "refunded" are visible states | Stripe Checkout Session | S | No |
| R13 | Books in PostgreSQL with a merchant id on every row, backups and a tested restore; staging separate from production | Xero multi-tenant databases | L | No |
| R14 | Public status page, a one-page incident runbook, and a ledger-versus-chain check on every sync that alerts when it is not zero | Yoco, Xero, Circle status pages | S | No |
| R15 | A plain dispute stance for USDC ("final; ask the merchant") and a report-a-problem record | Ozow pay-by-bank, Stripe stablecoin payments | S | mvp-compliance (terms wording) |
| R16 | Merchant-level payout pause with a reason | Yoco withholding clauses | S | No |
| R17 | Security baseline: disclosure policy and `security.txt`, rate limits, secrets manager, key rotation, dependency scanning | Xero VDP, Stripe keys, Yoco rate limits | S | mvp-compliance may cover parts |
| R18 | A Xero bridge as a Payment Service; a WooCommerce plugin once the API exists | Ozow, Peach and Yoco Xero integrations | L | No |
| R19 | Accessibility pass and statement for the pay page; one rand format | Xero WCAG 2.2 AA statement | S | mvp-ui-design |
| R20 | A `returned` state for simulated rand payouts | Yoco `unpaid`, Stripe `paid` → `failed`, Ozow `PayoutReturned` | S | Fiat simulation |

Sizes are rough, for one engineer: S under a day, M a few days, L a week or more.

**What ArcRail should keep, because it beats the benchmarks:** instant USDC settlement at no extra charge (Yoco charges 1.5% for Instant Payout); books that reconcile themselves, including per-payout attribution that Stripe cannot do for instant payouts; the sealed write-ahead journal; chain-counted caps that fail closed; and a settlement proof a merchant can check without trusting ArcRail.

---

## 12. Decisions for the user

Settled decisions are not re-asked: batching small payouts, fresh books on the Circle wallets, simulated EFT, card and bank transfer with rand at T+1, and the brand blend. (The decision log's "Decisions to come" table still lists four of these as open, so it may want tidying.)

| # | Decision | Options | Recommendation and why |
|---|---|---|---|
| **D1** | Fee shape | (a) 1.5% only, as now; (b) 1.5% with a minimum: about R1 (0.055 USDC) on mainnet and about 0.01 USDC on testnet; (c) 1.5% plus a fixed R1.50 | **(b).** On mainnet it matches Ozow exactly (1.5%, min R1.00). On testnet an R1 minimum would swallow every payment under the 1 USDC cap, so the testnet minimum is scaled to one payout's gas. (c) is Peach's model and makes every payment dearer. |
| **D2** | Customer refunds: who bears the cost | (a) the original fee is not returned, and the refund itself is free; (b) the fee is returned; (c) a per-refund charge like Ozow's R3 | **(a).** Stripe does not return fees, and Yoco does not say it does. ArcRail pays the refund's gas, as it does for payouts. |
| **D3** | Payout schedule choices | (a) instant only; (b) instant by default, plus daily and manual | **(b).** Daily is needed anyway for rand T+1, and some merchants want one line a day in their bank. |
| **D4** | Public API and webhooks in the MVP | (a) yes, minimal: payment requests, refunds, payouts read, about ten events; (b) later, app only | **(a).** Every benchmark leads with an API, and the same events drive receipts and notifications (R11). |
| **D5** | Rand rate source and spread | (a) the fixed demo rate, as now (18.10); (b) a live mid-market feed, locked per request until it expires, no spread; (c) a live feed with a 0.5–1% spread | **(b)** for the simulation, shown on the pay page with its time. Locking the rate for a quote's life follows Circle's CPN quote pattern ([CPN OFI quickstart](https://developers.circle.com/cpn/quickstarts/integrate-with-cpn-ofi)). A spread is a pricing decision for when rand is real. |
| **D6** | Dispute stance for USDC payments | (a) final, refunds only through the merchant, plus a report-a-problem record; (b) an ArcRail-run dispute process | **(a).** It is how Ozow treats pay-by-bank and how Stripe treats stablecoin payments. A lawyer should confirm the consumer-protection wording. |
| **D7** | Default payment-link expiry | (a) as now: 1 hour for quick sales, 24 hours for invoice links; (b) 24 hours for quick sales and the due date for invoice links; (c) never | **(b).** Yoco (from Jan 2027) and Stripe both default to 24 hours for checkouts, and an invoice link should live until the invoice is due. Pair it with a grace period before an expired request's tag is reused (R9). |
| **D8** | Where data is hosted | (a) any region; (b) a South African region (for example AWS af-south-1) | **(b)** if cost allows. POPIA s72 limits cross-border transfers, and none of Yoco, Ozow or Xero says data stays in SA, so "your data stays in South Africa" is a claim ArcRail could make that they do not. |
| **D9** | Login method (already pending in the log) | (a) passkeys with email fallback; (b) passkeys plus mandatory TOTP; (c) a hosted auth provider | **(a), with MFA mandatory:** a passkey counts as the second factor, and email-fallback users must add TOTP. Xero makes MFA mandatory with no opt-out. |

---

## 13. Sources

Every page relied on above, all accessed 28 Nov 2026. Pages that failed, or were seen only in search results, are listed so nothing rests on them silently.

### Yoco
- **Developer:** [llms.txt](https://developer.yoco.com/llms.txt), [accepting a payment](https://developer.yoco.com/guides/online-payments/accepting-a-payment.md), [refunding](https://developer.yoco.com/guides/online-payments/refunding-a-payment.md), [listen for events](https://developer.yoco.com/guides/online-payments/webhooks/listen-for-events.md), [verifying events](https://developer.yoco.com/guides/online-payments/webhooks/verifying-the-events), [reconciling payouts](https://developer.yoco.com/guides/online-payments/reconciliation/reconciling-checkout-api-payments-with-daily-payouts.md), [expiring a checkout](https://developer.yoco.com/guides/online-payments/expiring-a-checkout.md), [payment link](https://developer.yoco.com/guides/payments/creating-a-payment-link.md), [create checkout](https://developer.yoco.com/api-reference/checkout-api/checkout/create-checkout.md), [get checkout](https://developer.yoco.com/api-reference/checkout-api/checkout/get-checkout.md), [refund checkout](https://developer.yoco.com/api-reference/checkout-api/checkout/refund-checkout.md), [payment notification](https://developer.yoco.com/api-reference/checkout-api/webhook-events/payment-notification.md), [register webhook](https://developer.yoco.com/api-reference/checkout-api/webhooks/register-webhook.md), [update webhook](https://developer.yoco.com/api-reference/checkout-api/webhooks/update-webhook.md), [payouts intro](https://developer.yoco.com/api-reference/yoco-api/payouts/introduction.md), [fetch payout](https://developer.yoco.com/api-reference/yoco-api/payouts/fetch-payout-v-1-payouts-payout-id-get.md), [payout entries](https://developer.yoco.com/api-reference/yoco-api/payouts/list-payout-entries-v-1-payouts-payout-id-payout-entries-get.md), [Checkout auth](https://developer.yoco.com/docs/checkout-api/authentication.md), [Checkout idempotency](https://developer.yoco.com/docs/checkout-api/idempotency.md), [testing](https://developer.yoco.com/docs/checkout-api/testing.md), [REST API](https://developer.yoco.com/docs/api/using-the-rest-api.md), [API idempotency](https://developer.yoco.com/docs/api/idempotency.md), [API security](https://developer.yoco.com/docs/api/security), [WooCommerce](https://developer.yoco.com/plugins/woocommerce.md)
- **Help centre:** [verification requirements](https://support.yoco.help/en/articles/291759-verification-requirements-for-individuals-and-businesses), [payouts guide](https://support.yoco.help/en/articles/109595-yoco-payouts-guidelines-schedule-reports), [instant payout](https://support.yoco.help/en/articles/109522-instant-payout) (limits also checked directly), [fast payout](https://support.yoco.help/en/articles/291925-fast-payout), [weekly payout](https://support.yoco.help/en/articles/415381-weekly-payout), [Yoco balance](https://support.yoco.help/en/articles/109523-yoco-balance), [plans and fees](https://support.yoco.help/en/articles/270145-all-about-yoco-plans-and-fees), [refunds](https://support.yoco.help/en/articles/109539-how-to-refund-a-payment), [chargebacks](https://support.yoco.help/en/articles/109516-chargebacks-faqs)
- **Site and legal:** [fees](https://www.yoco.com/za/fees), [online payment](https://www.yoco.com/za/online-payment/), [payment link](https://www.yoco.com/za/payment-link/), [invoicing](https://www.yoco.com/za/invoicing), [app](https://www.yoco.com/za/app), [capital](https://www.yoco.com/za/capital), [digital receipts](https://www.yoco.com/za/articles/digital-receipts), [card machines](https://yoco.com/za/card-machines), [Main T&Cs July 2026](https://a.storyblok.com/f/111633/x/7bdec1626c/yoco-main-t-cs-july-2026-docx.pdf), [Payment T&Cs Sept 2026](https://a.storyblok.com/f/111633/x/523c4cd452/yoco-payment-services-t-cs-september-2026-docx.pdf), [privacy policy July 2026](https://a.storyblok.com/f/111633/x/0eeca0ff8c/privacy-policy-july-2026-docx.pdf), [status](https://status.yoco.com/), [July 2026 incident](https://status.yoco.com/incidents/01KY2PA3C9XDR8WNT18630T24W), [App Store listing](https://apps.apple.com/za/app/yoco/id892816357), [Yoco on Xero](https://apps.xero.com/za/app/yoco)
- **Job ads (stack inferred):** [POS engineer](https://portfoliojobs.partechpartners.com/companies/yoco-2-04f5d2ab-cf5d-4b75-94c5-ebff46d9ab11/jobs/65237051-senior-fullstack-engineer-pos-team-technology-cape-town-south-africa), [data engineer](https://portfoliojobs.partechpartners.com/companies/yoco-2-04f5d2ab-cf5d-4b75-94c5-ebff46d9ab11/jobs/55026461-senior-data-engineer)
- **Failed:** the Pty Ltd FICA guide (404), Main T&Cs Sept 2026 (403), privacy policy Sept 2026 (403).

### Ozow
- **Site:** [pricing](https://ozow.com/pricing) (also checked directly), [become a merchant](https://ozow.com/become-a-merchant), [terms](https://ozow.com/terms-conditions) (first 400k of about 773k characters read), [how to refund](https://ozow.com/how-to-refund), [Xero](https://ozow.com/integrations/xero), [FAQ](https://ozow.com/faq), [security](https://ozow.com/security), [PayShap guide](https://ozow.com/blog/payshap-request-a-step-by-step-user-guide), [fraud blog](https://ozow.com/blog/how-to-protect-your-business-against-payment-fraud), [infrastructure blog](https://ozow.com/blog/building-a-tech-infrastructure-that-lasts-by-heathesh-bhandari)
- **Hub:** [getting started](https://hub.ozow.com/getting-started.md), [prerequisites](https://hub.ozow.com/getting-started/prerequisites-and-onboarding.md), [secure integration](https://hub.ozow.com/getting-started/building-a-secure-integration.md), [statuses](https://hub.ozow.com/integration-methods/statuses.md), [settlements](https://hub.ozow.com/payment-methods/settlements-and-float/settlements.md), [refunds](https://hub.ozow.com/payment-methods/refunds.md), [pay by bank](https://hub.ozow.com/payment-methods/money-in/pay-by-bank.md), [PayShap Request](https://hub.ozow.com/payment-methods/money-in/payshap-request.md), [One API](https://hub.ozow.com/api-reference/one-api.md), [hosted checkout](https://hub.ozow.com/integration-methods/apis/money-in/hosted-checkout.md), [verify a webhook](https://hub.ozow.com/integration-methods/apis/money-in/verify-a-webhook.md), [refund API](https://hub.ozow.com/integration-methods/apis/payment-operations/refund-a-payment.md), [reconcile settlements](https://hub.ozow.com/integration-methods/apis/payment-operations/reconcile-settlements.md), [send a payout](https://hub.ozow.com/integration-methods/apis/money-out/send-a-payout.md), [deprecated hosted checkout](https://hub.ozow.com/integration-methods/apis/deprecated-integrations/hosted-checkout.md), [test cases](https://hub.ozow.com/integration-methods/apis/deprecated-integrations/payin-test-cases-payments-api.md), [plugins](https://hub.ozow.com/integration-methods/plugins-and-platforms.md), [Xero plugin](https://hub.ozow.com/integration-methods/plugins-and-platforms/xero.md), [payment requests](https://hub.ozow.com/integration-methods/no-code/payment-requests.md)
- **Job ad (stack inferred):** [Senior Software Engineer](https://job-boards.greenhouse.io/ozow/jobs/8012912003)
- **Failed:** oldhub.ozow.com (DNS; retired); the "Keeping payments safe and secure" blog post (404), so its AWS claim is unverified; a Paystack status incident (404).

### Xero
- **Site:** [ZA pricing](https://www.xero.com/za/pricing-plans/), [payment services](https://www.xero.com/za/campaigns/payment-services), [send invoices](https://www.xero.com/za/accounting-software/send-invoices/), [reconcile](https://www.xero.com/za/accounting-software/reconcile-bank-transactions/), [dashboard](https://www.xero.com/za/accounting-software/dashboard/), [invoice reminders](https://www.xero.com/us/accounting-software/invoice-reminders/), [accessibility](https://www.xero.com/za/accessibility/), [security](https://www.xero.com/security/), [MFA FAQ](https://www.xero.com/security/multi-factor-authentication/faq/), [VDP](https://www.xero.com/au/security/vulnerability-disclosure/), [Xero and GDPR](https://www.xero.com/au/data/xero-and-gdpr/), [payments terms](https://www.xero.com/za/legal/terms/payments-terms), [ZA payments apps](https://apps.xero.com/za/function/payments), [status](https://status.xero.com/), [Oct 2025 incident](https://status.xero.com/incidents/8q1vxrlwpkcp), [FY26 results](https://announcements.asx.com.au/asxpdf/20260514/pdf/06zkqzlkq0xnph.pdf), [design language blog](https://blog.xero.com/?p=40619)
- **Developer:** [invoices](https://developer.xero.com/documentation/api/accounting/invoices), [payments](https://developer.xero.com/documentation/api/accounting/payments), [credit notes](https://developer.xero.com/documentation/api/accounting/creditnotes), [types](https://developer.xero.com/documentation/api/accounting/types), [payment services](https://developer.xero.com/documentation/api/accounting/paymentservices), [payment services guide](https://developer.xero.com/documentation/guides/how-to-guides/payment-services-integration-with-xero), [processor receipts](https://developer.xero.com/documentation/guides/how-to-guides/handling-payment-processor-receipts-in-xero), [bank feed statements](https://developer.xero.com/documentation/api/bankfeeds/statements), [webhooks](https://developer.xero.com/documentation/guides/webhooks/overview), [idempotency](https://developer.xero.com/documentation/guides/idempotent-requests/idempotency), [scopes](https://developer.xero.com/documentation/guides/oauth2/scopes), [granular scopes FAQ](https://developer.xero.com/faq/granular-scopes), [limits](https://developer.xero.com/faq/limits), [changelog](https://developer.xero.com/changelog), [Xero-OpenAPI](https://github.com/XeroAPI/Xero-OpenAPI). developer.xero.com renders in the browser, so most of its pages were read from the site's own published page-data JSON, which carries the same text.
- **Third party:** [CIO on the AWS migration](https://www.cio.com/article/203854/xero-completes-major-data-migration-to-amazon-web-services.html), [Built In on architecture](https://builtin.com/articles/how-xeros-vancouver-engineering-hub-building-ai-ready-future), [Built In job ad](https://builtin.com/job/senior-software-engineer/8034377), [AWS Oct 2025 summary](https://aws.amazon.com/message/101925/)
- **Failed or not usable:** central.xero.com articles render only in the browser, so the reconcile detail here comes from xero.com product pages and the developer docs; xui.xero.com redirects to a login.

### Stripe
- [PaymentIntent lifecycle](https://docs.stripe.com/payments/paymentintents/lifecycle), [Checkout Session object](https://docs.stripe.com/api/checkout/sessions/object), [hosted invoice page](https://docs.stripe.com/invoicing/hosted-invoice-page), [refunds](https://docs.stripe.com/refunds), [disputes](https://docs.stripe.com/disputes/how-disputes-work), [responding to disputes](https://docs.stripe.com/disputes/responding), [payout object](https://docs.stripe.com/api/payouts/object), [payouts](https://docs.stripe.com/payouts) (first 100k of about 135k characters read), [payout reconciliation](https://docs.stripe.com/payouts/reconciliation), [payout reconciliation report](https://docs.stripe.com/reports/payout-reconciliation), [balance transaction types](https://docs.stripe.com/reports/balance-transaction-types), [webhooks](https://docs.stripe.com/webhooks), [event types](https://docs.stripe.com/api/events/types), [idempotent requests](https://docs.stripe.com/api/idempotent_requests), [versioning](https://docs.stripe.com/api/versioning), [keys](https://docs.stripe.com/keys), [test clocks](https://docs.stripe.com/billing/testing/test-clocks), [stablecoin payments](https://docs.stripe.com/payments/stablecoin-payments), [receipts](https://docs.stripe.com/receipts), [Radar](https://docs.stripe.com/radar), [security](https://docs.stripe.com/security), [pricing](https://stripe.com/pricing), [supported languages](https://support.stripe.com/questions/supported-languages-for-stripe-checkout-and-payment-links), [blog: API versioning](https://stripe.com/blog/api-versioning), [blog: Sorbet](https://stripe.dev/blog/sorbet-stripes-type-checker-for-ruby)
- **Unresolved:** the pricing page's separate 0.8% "Stablecoins" line could not be tied to a product, so the 1.5% stablecoin-payments rate is used here. status.stripe.com did not render.

### Circle and Arc
- [transaction states](https://developers.circle.com/api-reference/wallets/transaction-states-and-errors), [create transfer](https://developers.circle.com/api-reference/wallets/developer-controlled-wallets/create-developer-transaction-transfer), [verify signatures](https://developers.circle.com/api-reference/verify-webhook-signatures), [webhook notifications](https://developers.circle.com/wallets/webhook-notifications), [entity secret](https://developers.circle.com/wallets/dev-controlled/entity-secret-management.md), [Gas Station](https://developers.circle.com/wallets/gas-station), [key management](https://developers.circle.com/wallets/key-management.md), [CPN OFI quickstart](https://developers.circle.com/cpn/quickstarts/integrate-with-cpn-ofi), [SOC 2 blog](https://www.circle.com/blog/circle-receives-soc-2-type-2-examination-report), [status](https://status.circle.com/), [Arc gas and fees](https://docs.arc.io/arc/references/gas-and-fees), [Arc EVM compatibility](https://docs.arc.io/arc/concepts/evm-compatibility), [Arc connect](https://docs.arc.io/arc/references/connect-to-arc)
- **Note:** several Circle and Arc pages contain an embedded block of instructions addressed to AI agents (install skills, add a server). It was ignored.

### Stitch and Peach
- [Stitch pricing](https://stitch.money/pricing), [Stitch pay-by-bank integration](https://docs.stitch.money/payment-products/payins/paybybank/integration-process), [Stitch disbursements](https://docs.stitch.money/payment-products/payouts/disbursements), [Peach fees](https://www.peachpayments.com/fees), [Peach webhooks](https://developer.peachpayments.com/docs/checkout-webhooks), [Peach and Xero](https://developer.peachpayments.com/docs/dashboard-xero)
- **Failed:** two Stitch help pages (403, 404) and two Peach payout pages (404).

The full research notes behind this document, with every claim tagged and every URL tried, are kept outside the repo in the session notes folder.

---

## 14. From their open-source code

Read on 28 Nov 2026 with `gh`, read-only; nothing copied. Licences: stripe-node, the Xero repos and the community Yoco plugin are MIT; Circle's SDK and samples are Apache-2.0. Quotes are a line or less, with links.

### 14.1 What exists

| Company | Public code | Verdict |
|---|---|---|
| Yoco | The `yoco` GitHub org has **no public repos**. Only community code: [medusa-payment-yoco](https://github.com/Nolunga/medusa-payment-yoco) (MIT), [flutter_yoco](https://github.com/Miso-0/flutter_yoco) | No official SDK or plugin. Community code shows how developers use the API, not Yoco's own rules. |
| Ozow | No official org (`ozow` on GitHub is an unrelated user). Community only: [omnipay-ozow](https://github.com/tradesafe/omnipay-ozow) (MIT), [easy_ozow](https://github.com/wdtheprovider/easy_ozow) | No official code. Community code confirms the legacy form-post hash scheme below. |
| Xero | Official and rich: [Xero-OpenAPI](https://github.com/XeroAPI/Xero-OpenAPI), [xero-node](https://github.com/XeroAPI/xero-node), [xero-php-webhook](https://github.com/XeroAPI/xero-php-webhook), [XeroWebhooksReceiver](https://github.com/XeroAPI/XeroWebhooksReceiver) | Best source for books and webhooks. |
| Circle | [circle-nodejs-sdk](https://github.com/circlefin/circle-nodejs-sdk), [arc-commerce](https://github.com/circlefin/arc-commerce), [payments-sample-app](https://github.com/circlefin/payments-sample-app), [arc-fintech](https://github.com/circlefin/arc-fintech), [arc-p2p-payments](https://github.com/circlefin/arc-p2p-payments) | Closest to ArcRail: an Arc USDC checkout with a webhook handler. |
| Stripe | [stripe-node](https://github.com/stripe/stripe-node) (MIT) | Reference for retries, idempotency and signatures. |

### 14.2 Patterns extracted

| Area | What the code does | Source |
|---|---|---|
| **Stripe signature** | Header `t=…,v1=…`; signed string is `${timestamp}.${payload}`; `DEFAULT_TOLERANCE = 300` s; typed failure reasons including `timestamp_outside_tolerance`; needs the raw body | [Webhooks.ts](https://github.com/stripe/stripe-node/blob/master/src/Webhooks.ts) |
| **Stripe retries** | Backoff 0.5 s doubling to a 5 s cap, jittered to half-to-full, never under the base; retries connection errors, 409 and 5xx; obeys the server header `stripe-should-retry: true/false` over its own rules; one extra retry on a closed connection even when retries are off | [RequestSender.ts](https://github.com/stripe/stripe-node/blob/master/src/RequestSender.ts) |
| **Stripe idempotency** | The SDK **auto-keys every POST** (`stripe-node-retry-<uuid>`), reused across its own retries, so a retry cannot double-charge | same file |
| **Stripe versioning** | Dated, named version pinned in the SDK and generated from the OpenAPI spec (`2026-11-18.endive`) | [apiVersion.ts](https://github.com/stripe/stripe-node/blob/master/src/apiVersion.ts) |
| **Xero webhook** | Signature is `base64(HMAC-SHA256(raw body, key))` in `x-xero-signature`; constant-time compare (`hash_equals`); **200 if valid, 401 if not**; the sample warns the body must be read raw | [xero-php-webhook](https://github.com/XeroAPI/xero-php-webhook/blob/master/index.php) |
| **Xero payload** | Thin: `resourceId`, `tenantId`, `eventCategory`, `eventType`, `eventDateUtc`, plus per-batch `firstEventSequence`, `lastEventSequence`, `entropy` | [xero-webhooks.yaml](https://github.com/XeroAPI/Xero-OpenAPI/blob/master/xero-webhooks.yaml) |
| **Xero invoice enum** | `DRAFT, SUBMITTED, DELETED, AUTHORISED, PAID, VOIDED`; types `ACCREC`, `ACCPAY` and credit-note, overpayment and prepayment variants | [xero_accounting.yaml](https://github.com/XeroAPI/Xero-OpenAPI/blob/master/xero_accounting.yaml) |
| **Xero API shape** | `idempotencyKey` parameter on writes; `pageSize` (sample 100); `unitdp` to choose decimal places; `summarizeErrors` for per-item validation results; `ValidationException` with `ErrorNumber`; payments carry `PaymentID`, `BatchPaymentID`, `Reference`, `IsReconciled` | same spec |
| **Circle statuses** | Payment: `pending, confirmed, paid, failed, action_required`. Payout: `pending, complete, failed`. Settlement: `pending, settled`, with `details[]`. The SDK's default base URL is `api-sandbox.circle.com` (sandbox by default, live is opt-in) | [models](https://github.com/circlefin/circle-nodejs-sdk/tree/main/src/generated/models), [base.ts](https://github.com/circlefin/circle-nodejs-sdk/blob/main/src/generated/base.ts) |
| **Circle webhook (arc-commerce)** | Reads `x-circle-signature` and `x-circle-key-id`; fetches the public key from `/v2/notifications/publicKey/{keyId}`; `createVerify("SHA256")` over the raw body; 400 missing headers, 403 bad signature, 422 missing `notificationId` or `notificationType`; answers `webhooks.test`; maps `QUEUED/SENT/PENDING` to pending, then `CONFIRMED`, `COMPLETE`, `FAILED`; **the settle step is one database function, so duplicate or racing deliveries credit at most once**; every event is stored with a `signature_valid` flag | [route.ts](https://github.com/circlefin/arc-commerce/blob/master/app/api/circle/webhook/route.ts) |
| **Yoco (community)** | Amounts in **integer cents**; local minimum check (R2.00); `Idempotency-Key` built from session, resource and amount (`initiate-<session>-<resource>-<cents>`), so a retried checkout replays; maps Yoco `expired` to cancelled | [yoco-payment.ts](https://github.com/Nolunga/medusa-payment-yoco/blob/main/src/services/yoco-payment.ts) |
| **Ozow (community)** | Legacy form post: `HashCheck` is SHA-512 over the fields in a fixed order plus the private key, **lowercased** before hashing; an `IsTest` switch; `Optional1..5` echo fields for your own reference | [PurchaseRequest.php](https://github.com/tradesafe/omnipay-ozow/blob/master/src/Message/PurchaseRequest.php) |

The community Yoco key has the same shape as ArcRail's engine request id (`apiguard.ts:12`): subject plus amount. Independent confirmation the pattern is right.

### 14.3 Gaps in ArcRail, ranked

ArcRail files read: `src/lib/poc/money.ts`, `apiguard.ts`, `api.server.ts`, `src/lib/arcrail/plainerror.ts`, `rpc.ts`.

1. **No webhook handler, inbound or outbound.** Circle's own sample shows what ArcRail needs for Circle notifications: raw body, key-id header, public-key fetch, 400/403/422, a test event, one atomic settle step. Today ArcRail only polls the chain. *(Supports R4.)*
2. **No event dedupe store.** Circle's sample keeps `notificationId` and settles once under a race; Xero sends batches with sequences. ArcRail needs an events table keyed by event id before any webhook, so replays are harmless. *(R4.)*
3. **No replay window on signatures.** Stripe signs the timestamp and rejects over 300 s. Xero and Circle sign the body only, so a captured delivery can be replayed. For ArcRail's own webhooks use the timestamped scheme (Standard Webhooks, R4) and enforce 300 s; take Xero's constant-time compare and 401 on failure.
4. **No HTTP idempotency at the edge** (confirms R6). Stripe's SDK keys every POST by default; ArcRail's "Create invoice" does not. Add `Idempotent-Replayed` and a typed "key reused with a different body" error.
5. **Retry rules are ad hoc.** `transientFailure` in `plainerror.ts` retries 429, 5xx and timeouts and honours `Retry-After`, which is good. Missing against Stripe: jitter (`rpc.ts` doubles 30 s to 5 min with none, so two instances retry in step) and a way to say "do not retry" (`stripe-should-retry: false`). Add jitter and a never-retry class for reverts.
6. **No `mode` on objects and no API version.** Circle's SDK defaults to sandbox and Stripe pins a dated version. Stamp `mode: "test"` (R5) and an `Arcrail-Version` header so schemas can change without breaking merchants.
7. **Error codes are free text.** Circle publishes `payment-error-code`, `payout-error-code` and `transfer-error-code` enums; Xero returns `ErrorNumber` plus `Type`. ArcRail refusals already return `code, stage, detail` (`api.server.ts:274`); publish the list as a stable enum.
8. **No pagination.** Xero has `pageSize`; Stripe uses cursors. Add cursor pagination to list endpoints before a merchant has a few hundred rows.
9. **Status vocabulary.** Circle's payout `pending/complete/failed` and settlement `pending/settled` map closely to ArcRail's `queued, sending, settled`; consider showing Circle's words externally and keeping ours internal. Keep the invoice states: Xero's enum is the same set.
10. **Reconciliation fields.** Xero payments carry `BatchPaymentID` and `IsReconciled`; Circle settlements carry `id`, `entityId` and `details[]`. ArcRail has settlement and batch ids; expose them in every list and webhook so a merchant can match a statement line to one batch.

**Where ArcRail is already ahead:** money is `bigint` wei with a 6-decimal rule and no floats (`money.ts`), stricter than Yoco's integer cents or Xero's `unitdp`; a sealed write-ahead journal before broadcast; testnet-only by construction.

### 14.4 Not found or not checked

- No official Yoco or Ozow WooCommerce plugin repos on GitHub. WordPress.org plugin zips were not downloaded (needs permission).
- Circle's `payments-sample-app` has only a StableFX signature debug page, so `arc-commerce` was read instead.
- `xero-node` was not read in depth; the OpenAPI spec it is generated from was. Stripe's handling of several `v1` signatures (secret rotation) was not confirmed from code.
