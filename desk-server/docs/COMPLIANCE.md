# ArcRail compliance map (for counsel)

**Status: controls in place; legal review required.** This is an engineer's map of the obligations that may apply to ArcRail and of what the code enforces. It is not legal advice. It makes no claim of compliance with any law, and no regulator has reviewed it. Every "does the MVP trigger it" answer below is a question for counsel, not a conclusion.

Prepared 2026-11-28. Sources are listed with each obligation. "Opened" means a research subagent fetched the official document and read its text; those findings were not all re-checked by hand. "Unverified" means only a search snippet was seen, or the site refused the request. The three findings that correct the brief and changed code defaults were re-checked against the documents themselves: Directive 9 paras 2.1.9, 4.5-4.6 and 9.1 (gazette PDF), Schedule 1 item 22 (FIC CASP page), and Exchange Control Circular 6/2026 (SARB PDF). The full research notes, with a URL and opened/unverified mark for each claim, are in [COMPLIANCE_RESEARCH.md](COMPLIANCE_RESEARCH.md).

## What ArcRail is, for this map

- Merchants issue invoices. Customers pay in rand (simulated today) or in USDC on **Arc testnet** (chain 5042002).
- ArcRail collects into a collection wallet, keeps a processing fee, and settles the merchant at once in USDC (rand settlement is simulated). It also runs payouts, refunds of duplicate payouts, internal transfers, bill payments and the merchant's books.
- **Today nothing has value.** Testnet USDC comes from a faucet. It cannot be redeemed and has no rand value. No real rand moves.
- **The product it models does handle value.** A live version would hold customer money in transit and pay it to merchants. Most obligations below are dormant on testnet and live the day real value moves. The map is written for that day.

## Summary

| Area                          | Triggered on testnet?                                 | Likely triggered when live                          | Code enforces now                                                                          | Needs a licence, partner or lawyer                                                                      |
| ----------------------------- | ----------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| POPIA                         | **Yes.** Contacts hold real-looking names and emails. | Yes                                                 | Minimum-data rule, privacy notice, export and erase, retention                             | Information officer registration, s72 transfer basis, operator agreements, **login and access control** |
| FIC Act (CASP, item 22)       | Unclear; counsel to confirm                           | Likely, for USDC collection and transfer            | 5-year evidence records, audit file                                                        | FIC registration (s43B), RMCP (s42), CDD (s21), STR/CTR reporting                                       |
| FIC Directive 9 (travel rule) | Not enforced                                          | Likely, if item 22 applies                          | Details per transfer, reduced and full tiers, never blocks                                 | Identity collection and verification, counterparty-CASP due diligence, a messaging provider             |
| FAIS / FSCA CASP licence      | Unclear; counsel to confirm                           | Likely, as an intermediary in crypto payments       | Disclosures; no advice given                                                               | FSCA CASP licence (FAIS s7/s8) or a licensed partner                                                    |
| NPS Act and SARB TPPP rules   | No rand moves                                         | Yes, for rand collection (Directive 1 of 2007)      | Testnet labels; rand is simulated                                                          | Sponsoring bank and PASA registration; watch the 2026 draft directive                                   |
| Exchange control              | No                                                    | Possibly, if USDC moves offshore or to self-custody | Mainnet refused; desk wallets only                                                         | Authorised CASP status; FinSurv advice                                                                  |
| Sanctions screening           | Demo control                                          | Yes                                                 | Static OFAC subset, local blocklist, Circle screening when set, review queue, decision log | A maintained screening provider; a sanctions policy                                                     |
| Consumer disclosures          | Yes, on public pages                                  | Yes                                                 | Testnet and not-legal-tender notices, fee shown before payment, draft terms                | Final terms, complaints process, ombud                                                                  |

## 1. POPIA (Protection of Personal Information Act 4 of 2013)

**Source:** the Act as gazetted, GG 37067, hosted by the Information Regulator: https://inforegulator.org.za/wp-content/uploads/2025/08/PROTECTION-OF-PERSONAL-INFORMATION-ACT-4-OF-2013.pdf (opened).

**What it requires (relevant sections)**

- s8: the responsible party is accountable for every condition.
- s10: processing must be "adequate, relevant and not excessive".
- s14: records are kept no longer than the purpose needs, unless a law requires or allows it. They must then be destroyed, deleted or de-identified.
- s18: notify the data subject at collection. The notice covers what is collected, who the responsible party is, the purpose, whether it is voluntary, the law, cross-border transfers, and the person's rights, including complaining to the Regulator.
- s19: appropriate, reasonable technical and organisational security measures.
- s22: report a security compromise to the Regulator and the data subject.
- s23: access on request. s24: correction or deletion on request.
- s55(2): information officers act only once registered with the Regulator.
- s72: transfers abroad need adequate protection, consent, or a contract that requires them.

**Does the MVP trigger it?** Probably yes, even on testnet. The books hold contact names and emails, and wallet addresses that can be linked to people. On invoices, the merchant is likely the responsible party and ArcRail its operator. Counsel to confirm.

**What the code enforces now**

- **Minimum data** (`src/lib/poc/compliance/privacy.ts`, `minimalContact`). A contact keeps only name, kind, email and wallet; any other posted field is dropped. A 13-digit SA ID number in a name or email is refused, as are malformed emails and wallets. `contact.create` in the API goes through this rule.
- **Privacy notice** at `/legal/privacy`, built from `PRIVACY_NOTICE`. It covers the s18 items. Placeholders in [brackets] are for the business and counsel; none are invented.
- **Data-subject export** (`exportContact`, Compliance page, then "Export data"). It returns the contact, their documents and their payments, and nothing about anyone else.
- **Erase** (`eraseContact`). Name, email and wallet are removed. The name is also replaced in document references and ledger memos.
  - Amounts, entries, the trial balance and the chain evidence stay. Tests check that the trial balance and every entry amount are identical before and after.
  - The erasure log records which fields were cleared, never the values.
  - Setting `hold` refuses erasure while the contact's records are under retention.
- **Retention setting:** 5 to 10 years for transaction records. The floor cannot be lowered.

**Open gaps a lawyer or engineer must close**

- **No login or access control.** `GET /api/poc/books` returns all contacts, including emails, to anyone who can reach a running copy, and GET routes skip the same-origin check. The compliance actions are POST-only, but this remains the biggest open s19 gap. It must be closed before real personal information is stored.
- **Information officer.** Not appointed and not registered.
- **Operator agreements.** None yet with the merchant, or with service providers (s20-21).
- **Transfers abroad (s72).** Circle's screening API and the explorer are outside SA, so a lawful basis is needed.
- **Breach process (s22).** None written.
- **Retention clock.** Retention runs from each transaction date, not from the end of the business relationship as FIC Act s23 can require.

## 2. FIC Act 38 of 2001: accountable institutions, CDD and record-keeping

**Source:** FIC's unofficial 2024 booklet (Act, MLTFC Regulations, Schedules): https://www.fic.gov.za/wp-content/uploads/2024/05/2024.3-GN-FIC-Act-booklet.pdf (opened). CASP page: https://www.fic.gov.za/accountable-institut/crypto-asset-service-providers/ (opened). PCC 57: https://www.fic.gov.za/wp-content/uploads/2023/09/2023.07-PCC-PCC-57-CASPs.pdf (opened).

**What it requires**

- **Schedule 1 item 22 (crypto asset service provider).** This covers anyone who, as a business and for or on behalf of a client:
  - exchanges crypto and fiat;
  - exchanges one crypto asset for another;
  - **transfers crypto assets**;
  - safekeeps or administers them; or
  - provides financial services related to an issuer's offer.
- Item 22 took effect on 19 December 2022, per the FIC Directive 9 consultation paper, para 13 (opened). The gazette itself was not opened.
- **Correction to the brief:** CASPs are **item 22**, not item 19.
  - Item 19 is "money or value transfer provider", which may matter for the rand settlement leg.
  - Item 12 covers FAIS financial services providers.
- **s21 CDD:** identify and verify the client. The single-transaction threshold is R5,000 (MLTFC Reg 1A).
- **s22 / s22A:** keep CDD records, and a record of every transaction "readily reconstructed".
- **s23:** keep records for at least **5 years** from the end of the relationship, the transaction, or a s29 report. **s24:** records may be kept electronically or by a third party.
- **Reporting:** s28 cash threshold (above R49,999.99) and s29 suspicious and unusual transactions.
- **Programme and registration:** s42 RMCP and s43B registration with the FIC.
- **PCC 57:** focuses on the economic activity, not the technology. Pure peer-to-peer parties are not CASPs.

**Does the MVP trigger it?** On testnet it is unclear: no value moves, and the desk moves tokens only between its own wallets. A live ArcRail that collects USDC from payers and transfers it to merchants looks like item 22(c) transfer activity "on behalf of a client". The rand leg may fall under item 19. Counsel to confirm.

**What the code enforces now** (`src/lib/poc/compliance/records.ts`)

- Every customer payment, merchant payout, refund, internal transfer and bill payment is an evidence record. So is any other outflow seen on chain (a duplicate payout, or money that left without an ArcRail instruction): a test checks that every transaction in the books has a record. Each carries:
  - the tx hash and chain id;
  - created, sent and settled timestamps;
  - from and to wallets;
  - the engine request id (outbound) or the payment reference (inbound);
  - status and a keep-until date.
- Records are derived from the books and the engine's own journal, so there is no second copy that can drift.
- Missing evidence on a completed record is flagged by name, for example `requestId` on a bill paid before journal lookup existed. It is never silently passed.
- **Retention:** 5 years from the transaction by default; the setting can lengthen it to 10, never shorten it. `mayPurge` is the rule any future purge must pass; nothing in the app deletes records today.
- **Export audit file** (Compliance page): CSV or JSON for a date range.
  - The JSON adds the screening decisions, human review decisions, travel-rule details and erasure log.
  - CSV cells starting with `= + - @` are neutralised.
- **Reset safety:** resetting the demo books first writes the full audit file to `.data/records/`.

**Needs a licence, partner or lawyer**

- FIC registration (s43B) and an RMCP (s42).
- CDD on merchants and, where required, on payers.
- STR and CTR reporting workflows.
- A records custodian that survives the app (the demo stores JSON on one disk).
- A view-only hosted copy keeps books in memory only, so it is **not** a records store.

## 3. FIC Directive 9 (travel rule) and FATF Recommendations 15 and 16

**Source:** Directive 9 of 2024, GG 51556, GN 5543, 15 Nov 2024: https://www.gov.za/sites/default/files/gcis_document/202411/51556gon5543.pdf (opened). PCC 61 of 2026: https://www.fic.gov.za/wp-content/uploads/2026/03/2026.3-PCC-_Travel-Rule-for-CASPS.pdf (opened). FATF pages returned HTTP 403, so **all FATF content is unverified**.

**What it requires**

- **Scope:** item 12 and item 22 CASPs. In force 30 April 2025.
- **Threshold:** any value above zero (para 2.1.9; PCC 61 para 3.1). **Correction to the brief:** R5,000 is not the trigger. Below R5,000 a reduced set applies (paras 4.5-4.6): both parties' names, DLT addresses and account or reference numbers, with no verification unless ML/TF is suspected.
- **Full originator details:**
  - name;
  - SA ID number, or a passport number with date of birth;
  - address, or country of birth;
  - DLT address;
  - account number or reference.
- **Beneficiary details:** name, DLT address and account.
- **Before sending:** do due diligence on the counterparty CASP.
- **Timing:** send the details before or with the transfer. Sending them afterwards is not allowed.
- **No compliance, no transfer** (para 4.8).
- **Unhosted wallets:** apply risk-based policies.
- **FATF (unverified):**
  - R15 requires VASPs to be licensed or registered.
  - R16 sets a USD/EUR 1,000 de minimis threshold for full details.
  - The June 2025 R16 revision widens payment transparency, with compliance targeted from 2030.

**Does the MVP trigger it?** Only if item 22 applies. On testnet, no.

**What the code enforces now** (`src/lib/poc/compliance/travel.ts`)

- Every outbound transfer is listed with its rand value at the books' rate and its tier:
  - "reduced" below the threshold;
  - "full" at or above it (R5,000 by default, configurable).
- For each, the page shows the originator and beneficiary fields still missing. Known wallets and the request id are filled in.
- A person can save names. A 13-digit ID number is refused.
- **Not enforced on testnet:** nothing is ever blocked. Identity numbers and addresses are not collected at all, so the full tier always shows them as missing. The page says so in plain words.
- Saved details go into the JSON audit file.

**Needs a licence, partner or lawyer**

- Collecting and verifying originator identity.
- A travel-rule messaging protocol and provider.
- Counterparty-CASP due diligence.
- An unhosted-wallet policy.
- Turning "never blocks" into "no compliance, no transfer" before real value moves.

## 4. FAIS and the FSCA crypto-asset declaration and licensing

**Sources:**

- General Notice 1350 of 2022, GG 47334, 19 Oct 2022: https://www.gov.za/sites/default/files/gcis_document/202210/47334gen1350.pdf (opened).
- FSCA release, 12 Dec 2024: https://www.fic.gov.za/wp-content/uploads/2025/01/FSCA-media-release-Update-on-licensed-crypto-asset-service-providers.pdf (opened).
- SARB NPSD and FSCA, "Joint Communication: Crypto assets for domestic payment purposes", signed 21 and 28 May 2026: https://www.resbank.co.za/content/dam/sarb/what-we-do/payments-and-settlements/regulation-oversight-and-supervision/designation-notices/280526%20Joint%20Communication_Crypto%20assets%20for%20domestic%20payment%20purposes.pdf (opened).

**What it requires**

- **The declaration:** crypto assets are a financial product under FAIS (GN 1350).
- **When a licence is needed:** advice or intermediary services on crypto assets need FSP authorisation (FAIS s7(1), s8). The Joint Communication says this covers intermediaries that facilitate crypto payments to merchants (paras 5.4-5.7).
- **Licensing history:**
  - CASP licensing began on 1 June 2023.
  - 30 Nov 2023 was the cut-off for applicants to keep operating while their application was pending. It was not a licensing deadline.
  - At 10 Dec 2024: 248 approved of 420 applications.
  - Later figures are not verified. The FSCA homepage shows an undated "75".

**Does the MVP trigger it?** Not on testnet, as far as the sources go (inference: no value moves). A live ArcRail that collects USDC for merchants is likely an intermediary under the Joint Communication's reading. Counsel to confirm.

**What the code enforces now**

- No advice anywhere.
- Fee disclosure before payment.
- The testnet notice on every public page.
- Mainnet (chain 5042) is refused by name before any key is used (`src/lib/arcrail/policy.ts`).

**Needs a licence, partner or lawyer:** an FSCA CASP licence, or operating as a representative or juristic representative of a licensed FSP. That brings the FAIS General Code, fit-and-proper and complaints duties.

## 5. National Payment System Act 78 of 1998 and the SARB position on third-party payment providers

**Sources:**

- NPS Act (Juta consolidation, SARB-hosted): https://www.resbank.co.za/content/dam/sarb/what-we-do/payments-and-settlements/NPS%20Act.pdf (opened).
- Directive 1 of 2007: https://www.resbank.co.za/content/dam/sarb/what-we-do/payments-and-settlements/regulation-oversight/D1_2007(ThirdParty).pdf (opened).
- Draft "Directive in respect of specified payment activities", May 2026: https://www.resbank.co.za/content/dam/sarb/publications/prudential-authority/pa-public-awareness/communication/2026/prudential-communication-10-of-2026/Annexure%20D-%20Draft%20Authorisation%20Framework.pdf (opened).
- IFWG CAR WG position paper, June 2021: https://archive.treasury.gov.za/comm_media/press/2021/IFWG_CAR%20WG_Position%20paper%20on%20crypto%20assets_Final.pdf (opened).
- The Joint Communication above.

**What it requires**

- **s7:** only listed institutions, or persons acting under SARB directives, may as a regular business accept money or payment instructions to pay third persons.
- **Directive 1 of 2007:** a **beneficiary service provider** accepts money from many payers for a beneficiary. That is the ArcRail rand collection model. Its duties:
  - act as the client's agent;
  - keep records for 5 years;
  - run safe systems;
  - be known to its bank and PASA (registration through a sponsoring bank).
- **The 2026 draft directive** would require SARB authorisation for third-party payment providers. Tier 1 is R5m or more a month; Tier 2 is below that. It would repeal Directive 1 of 2007. **It is still a draft.**
- **The Joint Communication** says crypto used for payments, stablecoins included:
  - is not "payment" under the NPS Act and is neither money nor funds, so it is not legal tender (paras 1.1, 4.1-4.2);
  - is unlikely to be accepted by the SARB as a domestic payment instrument if it is a foreign-currency stablecoin such as USD (para 4.5);
  - can be facilitated by intermediaries without NPS authorisation for now, but they need FAIS authorisation (para 6).

**Does the MVP trigger it?** The USDC leg: no, on the Joint Communication's reading. The rand leg: not today, because rand is simulated. A live rand collection would put ArcRail inside s7 and Directive 1 of 2007. Counsel to confirm.

**What the code enforces now**

- Rand payments are simulated, and every public page says no real money moves.
- Payouts go only to the desk's own wallets on testnet (`allowedPeers` in `policy.ts`).

**Needs a licence, partner or lawyer:** a sponsoring bank and PASA TPPP registration (or SARB authorisation once the 2026 directive is final), or using a licensed payment provider for the rand leg. Note that PASA's site is not on the list of official sources used here.

## 6. Exchange control for crypto assets and stablecoins

**Sources:**

- Exchange Control Circular 6/2026, 8 Apr 2026: https://www.resbank.co.za/content/dam/sarb/what-we-do/financial-surveillance/financial-surveillance-documents/2026/6-2026.pdf (opened).
- Circular 19/2026, 31 Jul 2026: https://archive.treasury.gov.za/comm_media/press/2026/Exchange%20Control%20Circular%20No.%2019-2026.pdf (opened).
- NT/SARB joint statement on cross-border crypto: https://www.resbank.co.za/content/dam/sarb/publications/media-releases/2026/cross-border-crypto.pdf (opened).
- Draft Crypto Asset Manual: https://www.resbank.co.za/content/dam/sarb/what-we-do/financial-surveillance/financial-surveillance-documents/draft-circulars-and-documents-for-comments/Draft%20Crypto%20Assets%20Manual%202026-07-31.pdf (opened).

**What it requires**

- **Allowances:**
  - The single discretionary allowance is now **R2m** a year. **Correction:** the R1m figure is out of date.
  - The foreign capital allowance stays at R10m.
- **The draft framework**, which depends on Capital Flow Management Regulations that are still under review:
  - A crypto transfer is cross-border when it moves between a domestic authorised CASP and an offshore CASP, or to a non-custodial wallet.
  - Only individuals may externalise crypto for now. SA entities may not.
  - Inward transfers from non-custodial wallets are not permitted.
- **Not verified:** the _Standard Bank v SARB_ (2025) ruling that crypto is not "currency" under the current Regulations. SAFLII returned 403.

**Does the MVP trigger it?** No. No rand is exchanged and nothing of value crosses a border. Live: USDC paid in from self-custody wallets, or settled to merchants' self-custody wallets, may meet the draft trigger points. That could matter a great deal for an entity, given the "only individuals" position.

**What the code enforces now**

- Mainnet is refused.
- The desk signs only between its own wallets.
- No rand–crypto exchange exists in the code.

**Needs a licence, partner or lawyer:** whether ArcRail's model is workable under the draft Crypto Asset Manual, authorised CASP status, and FinSurv reporting.

## 7. Sanctions and screening

**What exists, and what this work adds** (`src/lib/poc/compliance/review.ts`)

- **Before:** three automatic checks feed `assess()`, which logs every decision to `b.decisions`; a "review" receipt is held in 2160.
  - A static OFAC SDN subset (`policy.ts`, republished 2026-10-09). OFAC's Tornado Cash delisting of 21 March 2025 was confirmed at https://home.treasury.gov/news/press-releases/sb0057 (opened).
  - A local blocklist.
  - Circle Compliance Engine screening when configured (`compliance.server.ts`). Circle does not list Arc testnet, and on testnet its verdicts follow test-address suffixes.
- **Added:**
  - A **manual-review queue:** held receipts, and payouts whose latest decision is "review".
  - A person **releases** or **rejects** each one, with a reason and their name, linked to the automatic decision it answers.
    - Release puts a receipt into normal matching. A released payout can go ahead on its next attempt.
    - Reject makes the receipt "blocked": the money stays in 2160 and the rule text says to return it. It is never an allocatable exception, so it cannot be applied to an invoice or paid out to the merchant.
    - A release covers later attempts at the same payout, so it is not queued again.
  - A block is final and never queued.
  - "Approve and release" on Reconcile is now logged the same way.
  - **One screening log** of every automatic and human decision, in the Compliance page and the JSON audit file.

**Gaps:**

- There is no login, so "who decided" is free text.
- A rejected receipt has no return-to-sender workflow yet; it sits blocked in 2160 until someone returns it by hand.
- The OFAC subset is static, not a maintained UN/EU/UK/US feed.
- There is no sanctions policy or escalation path.

## 8. Disclosures

**Added** (`src/lib/poc/compliance/disclosures.ts`, `src/app/Disclosure.tsx`)

- **Testnet notice.** The pay page, online invoice and app header all say: testnet, no value, not money, not legal tender, cannot be redeemed for rand. The full version adds that ArcRail holds none of the licences or registrations above, and links the privacy notice and the draft terms.
- **Fee disclosure before payment.** The pay page states the fee before anything is sent: the payer pays exactly the amount shown; the merchant pays the fee (1.50%, a demo rate) out of its payout; gas is ArcRail's cost.
  - `intentView` now carries `feeBp`. Before this, the fee showed only after settlement.
- **Draft terms** at `/legal/terms`, marked "DRAFT FOR COUNSEL", with placeholders for entity details, liability, governing law and complaints.
- **Wording fix.** The pay page said "✓ Verified ArcRail merchant". No merchant verification (KYB) exists, so it now says "ArcRail merchant (testnet demo)".

A test fails if any notice, page text or this document claims compliance, approval, a licence or an authorisation for ArcRail.

## 9. The desk's own legal notice (`src/lib/arcrail/policy.ts`) checked against sources

| Claim in `LEGAL_NOTICE` / `LEGAL_POINTS`                                                                | Holds?                                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| SARB NPSD and FSCA Joint Communication of 28 May 2026: crypto is not money, not funds, not legal tender | **Holds.** Document opened. It was signed 21 May (SARB) and 28 May 2026 (FSCA). The "1 of 2026" numbering and PA/FIC co-issue seen in snippets are unverified.                                               |
| Advice or intermediary services on crypto need FAIS authorisation (GN 1350 of 19 Oct 2022; FAIS s7)     | **Holds.** GN 1350 opened; Joint Communication para 5.7 cites s7(1). The FAIS Act text itself was not opened.                                                                                                |
| Testnet USDC "is not a domestic payment under the NPS Act"                                              | **Inference only.** The Act does not define "payment" or "funds"; no source mentions testnet tokens. Reasonable, but counsel should confirm.                                                                 |
| OFAC removed Tornado Cash on 21 March 2025                                                              | **Holds.** treasury.gov opened.                                                                                                                                                                              |
| "No personal information is requested or stored"                                                        | **Does not hold for the MVP.** The merchant books store contact names, emails and wallets. It is true only of the original operator desk screen.                                                             |
| The desk "does not … hold anyone else's assets, … or intermediate a transaction between other people"   | **Does not hold for the MVP.** The merchant app collects payments into a collection wallet and settles merchants net of a fee. On testnet these are the desk's own wallets, but the model is intermediation. |
| A business doing this for clients "needs its own licence, FIC registration, a POPIA programme…"         | Consistent with sections 1-5.                                                                                                                                                                                |
| "Not a cross-border payment … not an exchange-control transaction"                                      | Holds for testnet (no value).                                                                                                                                                                                |

`policy.ts` is owned by another part of the build and pinned by `policy.test.ts`, so it is not edited here. Counsel should approve new wording for the two claims that no longer hold.

## Questions for counsel

1. **Who is the responsible party?** On merchant invoices, is ArcRail an operator for each merchant under POPIA, or a responsible party in its own right? What operator agreement (s20-21) is needed?
2. **Item 22:** does a live ArcRail that collects USDC from payers into its own wallet and settles merchants fall within FIC Act Schedule 1 item 22(c) (transfer on behalf of a client)? Does the simulated rand leg fall within item 19 (money or value transfer)?
3. **Erasure versus retention:** if a payer asks to be erased, does FIC Act s23 require ArcRail to keep their identity details, not only the transaction, for five years? Is "anonymise now, keep chain evidence" acceptable, or must the default be "hold"?
4. **Retention start:** for merchants and their customers, does the 5-year period run from each transaction or from the end of the business relationship?
5. **FAIS:** on the Joint Communication's reading (paras 5.4-5.7, 6), must ArcRail hold its own FSCA CASP licence, or can it operate as a representative of a licensed partner? What is the testnet position?
6. **Travel rule:** with a zero threshold, what originator data must be collected from a customer paying an invoice from a self-custody wallet, and when? Can ArcRail rely on the paying CASP's data?
7. **Rand leg:** is collecting rand for merchants beneficiary-service-provider activity under Directive 1 of 2007? Should ArcRail use a licensed payment partner instead? How will the 2026 draft directive's tiers apply?
8. **Stablecoins:** given Joint Communication para 4.5 (USD stablecoins unlikely to be accepted for domestic payments), is a USDC settlement option for SA merchants viable, or should it be rand-only with USDC as a collection rail?
9. **Exchange control:** under the draft Crypto Asset Manual, are USDC receipts from self-custody wallets "inward non-permissible" for an entity? Does settling a merchant's USDC to a self-custody wallet count as externalisation?
10. **Cross-border data:** what s72 basis covers sending wallet addresses to Circle's screening API in the US, and using a hosted explorer?
11. **Sanctions:** which lists must be screened (UN, OFAC, EU, UK, TFS under FIC Act s26A), how often, and what must happen to funds from a blocked address?
12. **Wording:** approve or replace the privacy notice, the draft terms and the testnet notice, and new wording for the two `policy.ts` claims in section 9.
13. **"Verified merchant":** what merchant onboarding (KYB) is required before any such label could be used?

## Controls index (code and tests)

| Control                                           | Code                                                                     | Tests                     |
| ------------------------------------------------- | ------------------------------------------------------------------------ | ------------------------- |
| Record-keeping, audit file, retention             | `src/lib/poc/compliance/records.ts`, `state.ts`, `actions.server.ts`     | `records.test.ts` (9)     |
| POPIA minimum data, export, erase, privacy notice | `privacy.ts`, `src/routes/legal.privacy.tsx`                             | `privacy.test.ts` (9)     |
| Travel-rule readiness                             | `travel.ts`                                                              | `travel.test.ts` (6)      |
| Screening review queue and log                    | `review.ts`                                                              | `review.test.ts` (7)      |
| Disclosures, fee before payment, draft terms      | `disclosures.ts`, `src/app/Disclosure.tsx`, `src/routes/legal.terms.tsx` | `disclosures.test.ts` (5) |
| API actions, archive before reset                 | `actions.server.ts`                                                      | `actions.test.ts` (4)     |
| UI                                                | `src/routes/app.compliance.tsx` (Compliance page)                        | (typecheck and lint)      |

Everything runs on Arc testnet only. Controls in place; legal review required.
