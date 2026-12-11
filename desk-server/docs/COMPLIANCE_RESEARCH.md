# ArcRail MVP: SA and FATF compliance research (compiled 2026-11-28)

**How to read this.** "opened: yes" means I fetched the official document and read its text. For PDFs I extracted the text locally with pdftotext. "opened: no" means I saw only a search-engine snippet, or the site refused the request (HTTP 403/500). Treat those claims as **unverified**. Quotes are 15 words or fewer. Everything else is paraphrase. This is research, not legal advice.

**Caveats on the texts I used**

- The POPIA text is the 2013 Government Gazette version, hosted by the Information Regulator.
- The FIC Act text is the FIC's _unofficial_ 2024 booklet.
- The NPS Act text is a Juta consolidation, amended up to Act 22 of 2008, hosted by the SARB.
- fatf-gafi.org returned HTTP 403 to every fetch, so **all FATF content below is unverified**.

---

## Flags: claims in the brief that do not hold, or that need correcting

1. **"Schedule 1 item 19 = CASPs" is wrong.** CASPs are **item 22**. Item 19 is "money or value transfer provider", which may matter for ArcRail's rand payout leg. Item 12 covers FAIS financial services providers. Directive 9 applies to items 12 and 22.
2. **SDA R1m is out of date.** Exchange Control Circular 6/2026, dated 2026-04-08, raised the single discretionary allowance to **R2m**. The R10m foreign capital allowance is unchanged.
3. **The travel rule threshold is not R5,000.** Directive 9 applies to any "qualifying transfer" of value **above zero**. Below R5,000 the ordering CASP sends reduced information and need not verify it.
4. **The 28 May 2026 Joint Communication exists, and its substance holds.** It is a SARB NPSD and FSCA document. The SARB signed it on 2026-05-21 and the FSCA on 2026-05-28. The numbering "Joint Communication 1 of 2026" and the claim that the PA and FIC co-issued it come from search snippets only. The PDF does not show either, so both are **unverified**.
5. **No official source addresses "testnet USDC is not a domestic payment".** The NPS Act defines "money" but does not define "payment" or "funds". The conclusion about testnet tokens is **my inference**.
6. **FSCA "how many licensed" has no single verified current number.** The only opened official figure is 248 approved out of 420 applications at 10 Dec 2024. The FSCA homepage says "75" with no date. Media reports of about 300 are unverified.
7. **The Tornado Cash delisting on 21 March 2025 is confirmed** on treasury.gov and ofac.treasury.gov.

---

## 1. POPIA (Act 4 of 2013)

Source: https://inforegulator.org.za/wp-content/uploads/2025/08/PROTECTION-OF-PERSONAL-INFORMATION-ACT-4-OF-2013.pdf (**opened: yes**). This is the Act as gazetted in GG 37067 on 26 Nov 2013.

| Provision                  | Paraphrase / short quote                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| s8 Accountability          | The responsible party must ensure all conditions are met, both when it decides the purpose and means of processing and during processing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| s9 Lawfulness              | Processing must be lawful and reasonable, and must not infringe privacy.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| s10 Minimality             | Processing must be "adequate, relevant and not excessive" for its purpose.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| s11 Justification          | Grounds include consent, performance of a contract, and a legal obligation, among others.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| s14 Retention              | Records may not be kept longer than the purpose requires. Exceptions: retention is required or authorised by law, reasonably required for lawful functions, required by contract, or consented to. Records must be destroyed, deleted or de-identified as soon as reasonably practicable, in a way that prevents reconstruction (s14(4)-(5)). Processing must be restricted in some cases (s14(6)). **For ArcRail:** FIC Act s23 (five years) is a "required by law" retention ground.                                                                                                                                                                                   |
| s18 Notification           | When collecting information, the responsible party must take reasonably practicable steps so the data subject knows: (a) what is collected and the source; (b) the party's name and address; (c) the purpose; (d) whether supplying it is voluntary or mandatory; (e) the consequences of not supplying it; (f) any law requiring the collection; (g) any intended cross-border transfer and the protection level abroad; (h) recipients, the nature of the information, rights of access and rectification, the right to object, and the right to complain to the Regulator, with its contact details.                                                                  |
| s19 Security               | The responsible party must take "appropriate, reasonable technical and organisational measures" against loss or unlawful access. It must identify foreseeable risks, maintain safeguards, verify them regularly and update them. It must have regard to generally accepted security practice.                                                                                                                                                                                                                                                                                                                                                                            |
| s22 Breach notice          | The Regulator and the data subject must be notified "as soon as reasonably possible" after a compromise is discovered.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| s23 Access                 | A data subject who proves their identity may ask, free of charge, whether information is held. They may also request the record itself, including the identity of third parties with access, within a reasonable time.                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| s24 Correction/deletion    | A data subject may ask for information that is inaccurate, irrelevant, excessive, out of date, incomplete, misleading or unlawfully obtained to be corrected or deleted. They may also ask for deletion of records no longer authorised under s14. The responsible party must act "as soon as reasonably practicable".                                                                                                                                                                                                                                                                                                                                                   |
| s55(2) Information officer | Officers may take up their duties only after the responsible party "has registered them with the Regulator".                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| s72 Cross-border           | Transfers to a third party in a foreign country are allowed only if one of these applies: (a) the recipient is bound by law, binding corporate rules or an agreement giving adequate protection, substantially similar to POPIA and including onward-transfer rules; (b) the data subject consents; (c) the transfer is necessary for a contract with the data subject; (d) it is necessary for a contract made in the data subject's interest; or (e) it benefits the data subject, consent is impracticable, and the data subject would likely consent. **For ArcRail:** this applies to non-SA cloud hosts, Circle and other US APIs, and travel-rule counterparties. |

- **Information officer registration on the eServices portal.** Search snippets say registration is done on eservices.inforegulator.org.za, is free, issues a certificate, and that the old portal was retired on 1 May 2024. **opened: no (unverified).**
- **POPIA Regulations amendment.** Snippets say the amendment was gazetted in GG 52523 on 17 April 2025, at https://www.justice.gov.za/legislation/notices/2025/20250417-gg52523gon6126-POPIA-Regulations-Amendment.pdf. **opened: no (unverified).** Separately, the gazette file I did open at inforegulator.org.za/wp-content/uploads/2025/05/POPIA-document-gazz.pdf is GG 52712 (a s61 code-of-conduct notice), not the amendment.
- **Security-compromise reporting.** Snippets say reports must be made through the eServices portal from April 2025 (Regulator media statement and fact sheet). **opened: no (unverified).**
- **POPIA Act amendments.** I found none in 2025-2026.

## 2. FIC Act 38 of 2001

Source: FIC unofficial booklet, 2024 edition, https://www.fic.gov.za/wp-content/uploads/2024/05/2024.3-GN-FIC-Act-booklet.pdf (**opened: yes**). It contains the Act, the MLTFC Regulations and the Schedules.

- **Schedule 1 item 22 (CASPs).** A person carrying on the business, for or on behalf of a client, of any of five activities: (a) exchanging crypto for fiat or fiat for crypto; (b) exchanging one crypto asset for another; (c) transferring crypto between addresses or accounts; (d) safekeeping or administering crypto, or instruments that control it; (e) financial services related to an issuer's offer or sale of crypto. "Crypto asset" means a digital representation of "perceived value that can be traded or transferred electronically". The community of users treats it as a medium of exchange, unit of account or store of value. It excludes digital fiat and Financial Markets Act securities. The FIC CASP page gives the same wording: https://www.fic.gov.za/accountable-institut/crypto-asset-service-providers/ (**opened: yes**).
- **Item 19** is a "money or value transfer provider". **Item 12** is a FAIS financial services provider. **Item 23** is a clearing system participant handling EFTs. (Booklet, opened: yes.)
- **Commencement of the Schedule 1 amendment: 19 December 2022.** The FIC consultation paper on draft Directive 9, para 13, says Schedule 1 was amended "with effect from 19 December 2022", adding item 22. https://www.fic.gov.za/wp-content/uploads/2024/04/Consultation-paper-Draft-Directive-9-on-the-travel-rule-relating-to-crypto-asset-transfers.pdf (**opened: yes**). The gazette date of 29 Nov 2022 comes from a snippet (**unverified**). I did not locate or open the gazette notice itself.
- **s21 CDD.** Before concluding a single transaction or establishing a business relationship, and in line with its RMCP, the institution must establish and verify the identity of the client, of anyone the client acts for, and of anyone acting for the client. (opened: yes)
- **Single transaction threshold: R5,000.** MLTFC Regulation 1A sets the threshold at "not less than R5 000,00". (opened: yes)
- **s22 / s22A records.** s22: keep the CDD information obtained under ss21-21H. s22A: keep a record of every transaction, sufficient for it to be "readily reconstructed". (opened: yes)
- **s23 retention: at least 5 years.**
  - From termination of the business relationship.
  - From conclusion of the transaction.
  - From submission of an s29 report.
  - s24 allows records to be kept electronically or by a third party.

  (opened: yes)

- **s28 cash threshold reports.** Cash paid or received above the prescribed amount must be reported. MLTFC Regulation 22B sets the amount at **R49,999.99**. (opened: yes)
- **s29 suspicious and unusual transaction reports.** These apply to any person carrying on, managing or employed by a business who knows or suspects proceeds of crime, transactions with no apparent lawful purpose, structuring to avoid reporting, tax evasion, and similar. (opened: yes)
- **s42 RMCP.** An accountable institution must "develop, document, maintain and implement" an AML/CFT/CPF risk management and compliance programme. (opened: yes)
- **s43B registration.** Every Schedule 1 institution must register with the FIC. Changes to its particulars must be notified within 90 days. (opened: yes)

**FIC guidance covering CASPs**

- **PCC 57 (July 2023).** Interprets item 22. It focuses on the economic activity, not the technology. Entities established, registered or licensed in SA that perform item 22 activities must register with the FIC (para 2.6). Pure peer-to-peer parties are not CASPs (para 2.7). It includes risk indicators. https://www.fic.gov.za/wp-content/uploads/2023/09/2023.07-PCC-PCC-57-CASPs.pdf (**opened: yes**)
- **PCC 61 of 2026 (30 March 2026).** Travel-rule guidance for item 22 and item 12 CASPs. https://www.fic.gov.za/wp-content/uploads/2026/03/2026.3-PCC-_Travel-Rule-for-CASPS.pdf (**opened: yes**). Details are in section 6.
- **Other items listed on the FIC CASP page** (opened: yes): PCC 53 on RMCPs, Directive 7 of 2023 on risk and compliance returns, the 2025 CASP sector risk assessment, and the FIC Act reference guide.
- **Directive 11 of 2026 and Directive 12 of 2026.** Snippets say Directive 11 covers 2026 risk and compliance returns, with a 30 June 2026 deadline for CASPs. They say Directive 12 covers RMCP submissions and was issued 4 Sept 2026. **opened: no (unverified).**
- **FIC/FSCA joint travel-rule advisory, 17 April 2025.** https://www.fic.gov.za/wp-content/uploads/2025/04/2025.4-GN-Advisory-Travel-Rule-17-April-2025-2-1.pdf **opened: no.**

## 3. FAIS and the FSCA

- **General Notice 1350 of 2022.** Published in GG 47334 on 19 Oct 2022. https://www.gov.za/sites/default/files/gcis_document/202210/47334gen1350.pdf (**opened: yes**)
  - It declares a crypto asset a financial product under paragraph (h) of the "financial product" definition in FAIS s1.
  - Crypto asset: not issued by a central bank, but tradable, transferable or storable "for the purpose of payment, investment and other forms of utility". It applies cryptographic techniques and uses DLT.
  - It took effect on the date of publication. Signed by Commissioner U. Kamlana.
- **FSCA press release, 12 Dec 2024**, hosted on fic.gov.za: https://www.fic.gov.za/wp-content/uploads/2025/01/FSCA-media-release-Update-on-licensed-crypto-asset-service-providers.pdf (**opened: yes**)
  - CASP licensing began on 1 June 2023.
  - At 10 Dec 2024: 420 applications, 248 approved, 9 declined, 106 withdrawn, 56 pending.
  - Unlicensed activity faces regulatory action, except for applicants who applied "by 30 November 2023" and are still pending. So 30 Nov 2023 was the cut-off for being allowed to keep operating while pending.
  - The exemption from regulatory examinations was extended to 30 June 2025.
  - FAIS authorisation does not recognise crypto as legal tender, and the SARB does not recognise crypto as currency.
- **FSCA homepage.** It says the FSCA has "approved a total of 75 institutions to be licensed as CASPs". The statement is undated and conflicts with the 248 figure above. https://www.fsca.co.za/ (**opened: yes**, but date unknown)
- **Media figures.** Reports of about 300 approved out of 512 (Dec 2025) and 533 applications by 31 March 2026 are media only. **opened: no (unverified).** The FSCA's 15 April 2026 update was not opened.
- **Do payment or merchant services trigger FAIS?** The Joint Communication (section 8) says yes when an intermediary facilitates them.
  - Para 5.4: financial services may arise when a customer transfers crypto to a merchant through an intermediary.
  - Para 5.5: intermediaries "must be licensed by the FSCA". Pure DeFi peer-to-peer transfers are not.
  - Para 5.7: licensing is required "under section 7(1) of the FAIS Act".
  - Para 5.3: authorisation is under s8, or appointment as a representative under s13.
  - **For ArcRail:** holding a collection wallet and paying merchants in USDC is likely intermediary activity once real value is involved.

## 4. NPS Act 78 of 1998, SARB directives, PASA and the IFWG paper

- **NPS Act definitions.** https://www.resbank.co.za/content/dam/sarb/what-we-do/payments-and-settlements/NPS%20Act.pdf (**opened: yes**; Juta consolidation)
  - **"money"** means a banknote or coin issued by the Reserve Bank under the SARB Act.
  - **"payment instruction"** means "an instruction to transfer funds or make a payment".
  - **"payment system"** enables payments or "facilitates the circulation of money".
  - **"payment" and "funds" are not defined.**
  - **s7**: only listed institutions, or persons acting under SARB directives (s7(c)), may as a regular business accept money or payment instructions to pay third persons.
- **Directive 1 of 2007, payments to third persons.** GN 1110, GG 30261, 6 Sept 2007. https://www.resbank.co.za/content/dam/sarb/what-we-do/payments-and-settlements/regulation-oversight/D1_2007(ThirdParty).pdf (**opened: yes**)
  - A **beneficiary service provider** accepts money from multiple payers for a beneficiary. That is the ArcRail collection model.
  - A **payer service provider** pays multiple beneficiaries for a payer.
  - Duties:
    - Be appointed as the client's agent.
    - Keep records (date, amount, payer or beneficiary) for 5 years.
    - Keep these divisions separate from system-operator divisions.
    - Run safe systems.
    - Inform its bank, which informs the payment system management body (PASA).
  - Contravention is an offence under s12.
- **Directive 2 of 2007, system operators.** GN 1111, GG 30261, 6 Sept 2007. https://www.resbank.co.za/content/dam/sarb/what-we-do/payments-and-settlements/regulation-oversight/D2_2007(SysOp).pdf (**opened: yes**, header only)
- **Newer directive (draft).** "Directive in respect of specified payment activities within the national payment system – Directive X of 2026", NPSD draft for consultation, May 2026 (Annexure D to Prudential Communication 10 of 2026). https://www.resbank.co.za/content/dam/sarb/publications/prudential-authority/pa-public-awareness/communication/2026/prudential-communication-10-of-2026/Annexure%20D-%20Draft%20Authorisation%20Framework.pdf (**opened: yes**)
  - TPPPs need SARB authorisation. Tier 1 applies at R5m or more in average monthly value over 6 consecutive months (para 24.1). Tier 2 applies below that (para 24.2). Sponsorship arrangements are also provided for (para 8).
  - It defines "crypto asset" for payment purposes (para 3.19) and excludes crypto from e-money.
  - Annexure J says it will repeal Directive 1 of 2007, Directive 2 of 2024 (EFT credit instructions) and Position Paper 1 of 2009 on e-money.
  - **Status:** draft. I found no evidence it has been finalised.
  - A March 2025 earlier draft exists (not opened).
- **Other 2025-2026 items (snippets only).**
  - Draft directive on issuing and acquiring for offshore merchants (cross-border payment facilitators, 2026).
  - Directive 1 of 2025 on low-value cross-border EFTs in the CMA.
  - **opened: no (unverified).**
  - I found no directive specifically titled "payment facilitation" beyond these.
- **PASA TPPP registration.** https://authorisation.pasa.org.za/so-and-tppp/tppp-registration (**opened: yes**; note **pasa.org.za is not on the allowed official list**, so this is supplementary)
  - Registration goes through a sponsoring bank and is compulsory for Directive 1/2007 activity.
  - There is no PASA fee. It takes about 21 working days.
  - TPPPs that process instructions themselves must meet system-operator technical requirements.
- **IFWG CAR WG position paper on crypto assets, 11 June 2021.** https://archive.treasury.gov.za/comm_media/press/2021/IFWG_CAR%20WG_Position%20paper%20on%20crypto%20assets_Final.pdf (**opened: yes**)
  - Rec 2: add CASPs to FIC Act Schedule 1.
  - Rec 5: crypto has no legal tender status and is not e-money.
  - Rec 6: crypto is not used for settlement in market infrastructure.
  - Rec 19: NPS Act review to allow regulation of non-legal-tender instruments.
  - Recs 11-18: exchange control recommendations.

## 5. Exchange control

- **Exchange Control Circular 6/2026, 2026-04-08.** https://www.resbank.co.za/content/dam/sarb/what-we-do/financial-surveillance/financial-surveillance-documents/2026/6-2026.pdf (**opened: yes**)
  - Amends the Currency and Exchanges Manual for Authorised Dealers.
  - The SDA rises from R1m to **R2m** per calendar year. The under-18 travel allowance rises from R200k to R400k.
  - The R10m foreign capital allowance is unchanged.
- **Exchange Control Circular 19/2026, 2026-07-31.** https://archive.treasury.gov.za/comm_media/press/2026/Exchange%20Control%20Circular%20No.%2019-2026.pdf (**opened: yes**)
  - FinSurv invites comment on the draft Crypto Asset Manual for cross-border activities.
  - The final manual depends on promulgation of the Capital Flow Management Regulations, which are "presently under review".
  - Comments closed on 30 Sept 2026.
- **NT/SARB joint media statement.** https://www.resbank.co.za/content/dam/sarb/publications/media-releases/2026/cross-border-crypto.pdf (**opened: yes**)
  - The PDF is dated 03 August 2026, even though Circular 19/2026 says the statement was issued "on even date" (31 July).
  - The draft Capital Flow Management Regulations were published on 17 April 2026.
  - **Trigger point:** a transfer is cross-border, and reportable to FinSurv, when crypto moves between a domestic Authorised CASP and an offshore CASP, or from a domestic Authorised CASP to a non-custodial wallet.
  - "Only individuals, at this stage" may externalise crypto, using the SDA or FCA. For SA entities these transfers are non-permissible.
  - Inward transfers from non-custodial wallets are non-permissible.
  - The statement does not declare crypto an official currency.
- **Draft Crypto Asset Manual (2026-07-31).** https://www.resbank.co.za/content/dam/sarb/what-we-do/financial-surveillance/financial-surveillance-documents/draft-circulars-and-documents-for-comments/Draft%20Crypto%20Assets%20Manual%202026-07-31.pdf (**opened: yes**)
  - "Authorised CASP" means an item 22 CASP authorised by National Treasury for cross-border flows.
  - Crypto assets "are not legal tender in South Africa", so merchants may refuse them.
  - It refers to the R2m SDA and the R10m FCA.
- **"Crypto not currently covered by exchange control."**
  - _Standard Bank v SARB_ [2025] ZAGPPHC 481 (15 May 2025): snippets say the court held crypto is not "money" or "currency" under the Exchange Control Regulations as they stand. https://www.saflii.org/za/cases/ZAGPPHC/2025/481.html **opened: no (403), unverified.**
  - The SARB FinSurv FAQ on crypto (SDA/FCA may be used to buy crypto abroad) returned HTTP 500. **opened: no (unverified).**
  - The 15 May 2026 NT/SARB statement saying the draft Regulations do not criminalise possession was not opened (unverified).

## 6. Travel rule: FIC Directive 9 of 2024

Sources: GG 51556, GN 5543, 15 Nov 2024, https://www.gov.za/sites/default/files/gcis_document/202411/51556gon5543.pdf (**opened: yes**). The same document is on the FIC site.

- **Legal basis and scope.** Issued under FIC Act s43A(2) to implement FATF R16 for crypto. It applies to **items 12 and 22** acting as ordering, intermediary or recipient CASPs, for domestic and cross-border transfers.
- **In force 30 April 2025** (para 9.1). Non-compliance leads to an administrative sanction under s45C.
- **Threshold.** A "qualifying transfer" is a transaction in a business relationship "which is any value above zero" (para 2.1.9).
- **Originator information (para 4.2).**
  - For natural persons: full name; SA ID number, or passport or foreign ID number plus date of birth; residential address if readily available, otherwise country of birth.
  - For legal persons: registered name, registration number and address.
  - In all cases: the originator's DLT address, and the account number or a unique transaction reference.
  - The originator information must be subject to CDD (para 4.3).
- **Beneficiary information (para 4.4).** Full name, DLT address, and account number with the recipient CASP if readily available.
- **Single transaction below R5,000 (paras 4.5-4.6).** The minimum is names, DLT addresses and account or reference numbers for both parties. Verification is not required unless ML/TF is suspected.
- **Counterparty due diligence (para 4.7).** Before sending information, the CASP must identify the counterparty CASP and assess its confidentiality and sanctions exposure.
- **No compliance, no transfer (para 4.8).** The transfer may not be executed if the CASP cannot comply.
- **Timing of transmission (paras 7.2-7.3).** Information must be sent before or with the transfer. Batches are allowed. "Post facto transmission ... is not permitted."
- **Unhosted wallets (para 8).** CASPs need risk-based policies, must obtain more information when risk is higher, and must include all of this in the RMCP.
- **PCC 61 (opened: yes).**
  - Para 3.1: a zero threshold applies to every transfer within a business relationship.
  - Para 3.5: for a once-off transfer below R5,000, information must still be obtained and transmitted, but need not be verified.
  - Para 4.27: CASPs must collect originator and beneficiary information even for unhosted-wallet transfers.
  - Para 4.28: EDD for clients who send to unhosted wallets.
  - Para 4.31: monitor patterns of unhosted-wallet transfers.

## 7. FATF Recommendations 15 and 16 (all **unverified**; fatf-gafi.org returned 403)

- **R15 / INR.15** (snippets from the FATF Updated Guidance VA/VASP, 2021):
  - VASPs must be licensed or registered and apply the full FATF measures.
  - CDD is required for occasional transactions above USD/EUR 1,000.
  - The travel rule applies to VA transfers, with an optional de minimis threshold of USD/EUR 1,000. Below it, names and a wallet address or reference are still required.
  - **opened: no.**
- **R16 (wire transfers):** de minimis threshold no higher than USD/EUR 1,000 for cross-border transfers. **opened: no.**
- **June 2025 revision of R16:** snippets of the FATF page "update-Recommendation-16-payment-transparency-june-2025" say:
  - The revision was agreed at the June 2025 Plenary and published on 18 June 2025.
  - The scope widens to cross-border payments and value transfers generally.
  - Standardised originator and beneficiary information (name, address, date of birth) applies to cross-border P2P payments above USD/EUR 1,000.
  - Compliance is targeted from 2030.
  - Annex IV to the Methodology followed in Oct 2025, and draft implementation guidance went to consultation in June 2026.
  - **opened: no (403), unverified.**

## 8. Specific claims checked

**(a) "SARB NPSD and FSCA said crypto assets are not money, not funds, and not legal tender in their Joint Communication of 28 May 2026": HOLDS, with a date nuance.**

Source: "Joint Communication: Crypto assets for domestic payment purposes", file ref 18/4/1_Crypto Assets. https://www.resbank.co.za/content/dam/sarb/what-we-do/payments-and-settlements/regulation-oversight-and-supervision/designation-notices/280526%20Joint%20Communication_Crypto%20assets%20for%20domestic%20payment%20purposes.pdf (**opened: yes**)

- **Signatories.** Arif Ismail, Head of NPSD, SARB, dated 2026-05-21. Katherine Gibson, Deputy Commissioner, FSCA, dated 2026-05-28. The filename prefix "280526" matches 28 May 2026.
- **Purpose (para 1.1).** Crypto used for payments is not "payment" under the NPS Act, is outside the Act, and is "neither money as defined in the NPS Act nor funds". It is therefore not legal tender.
- **Scope (para 3.1).** Domestic payments only. Stablecoins are included.
- **Para 4.1.** "Payment" is not defined in the NPS Act. The SARB reads it as money or funds, so crypto does not meet that meaning.
- **Para 4.2.** Crypto has no legal tender status.
- **Para 4.5.** A future NPS Act revision would let the SARB declare crypto to be a payment instrument. The SARB is unlikely to do so for unbacked crypto or for foreign-currency stablecoins such as USD stablecoins. The IFWG is analysing rand stablecoins and sandbox testing.
- **Para 5.2.** The FAIS declaration was not meant to legitimise crypto as currency.
- **Para 6.** Intermediaries facilitating crypto payment-type activity must be FAIS-authorised, but "currently do not need to be authorised" under the NPS Act.
- **Unverified.** The labels "Joint Communication 1 of 2026" and PA/FIC as co-issuers do not appear in the PDF.

**(b) "Advice or intermediary services on crypto assets need FAIS authorisation (GN 1350 of 19 Oct 2022; FAIS Act s7)": HOLDS.**

- GN 1350 is dated 19 Oct 2022 (opened: yes).
- Joint Communication para 5.7 cites "section 7(1) of the FAIS Act". Para 5.3 cites s8 (FSP authorisation) and s13 (representatives).
- I did not open the FAIS Act text itself.

**(c) "Testnet USDC is not a domestic payment under the NPS Act": PARTLY SUPPORTED, by inference only.**

- The NPS Act defines "money" (banknotes and coin) but not "payment" or "funds" (opened: yes).
- The Joint Communication says crypto, including stablecoins, is outside the NPS Act and is neither money nor funds.
- No source mentions testnet tokens. Treating valueless testnet tokens as outside both the NPS Act and FAIS is my **inference**, not a cited position.
- The **rand leg** is different. If ArcRail collects real rand from multiple payers for merchants, NPS Act s7 and Directive 1/2007 (beneficiary service provider, PASA TPPP registration) apply. The draft 2026 directive's TPPP authorisation would also apply once it is final.

**(d) "OFAC removed Tornado Cash from the SDN list on 21 March 2025": HOLDS.**

- Treasury press release sb0057, dated March 21, 2025: Treasury lifted the sanctions on Tornado Cash, with reference to _Van Loon v. Department of the Treasury_. https://home.treasury.gov/news/press-releases/sb0057 (**opened: yes**)
- OFAC Recent Actions for 20250321: SDN deletion of TORNADO CASH, including its website and Ethereum addresses. Roman Semenov's CYBER2 tag was removed, and his DPRK3 tag remains. https://ofac.treasury.gov/recent-actions/20250321 (**opened: yes**)

---

## Sources I could not open (HTTP errors)

- fatf-gafi.org: all pages and PDFs (403).
- saflii.org: _Standard Bank v SARB_ HTML and PDF (403).
- resbank.co.za: the FinSurv FAQ page and the "crypto-assets" joint-statement HTML page (500).
- treasury.gov.za: two links returned 301 redirects to archive.treasury.gov.za, which I then opened.
