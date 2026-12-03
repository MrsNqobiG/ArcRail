# Plug-in readiness report

Scope: tests and code reading only, no live sends. Date: 2026-11-29. Baseline: `npm run check` green (Node 22 and 24 in CI).

## Verdict

**Not ready to plug into a real system.** The money logic (ledger, fees, payout engine, proof, caps) is well tested and behaves as claimed. The wrapper around it is a single-user demo: no login, a JSON file for storage, one merchant, simulated rand rails, testnet-only caps. Treat it as a correct core with no production shell.

## Component table

Ready = Yes / Yes with conditions / No.

| Component | What it does | How it is verified | Ready? | What is missing |
| --- | --- | --- | --- | --- |
| Transfer engine (8 stages, caps, write-ahead journal) | Signs once, journals before broadcast, replays instead of double-signing | `journal.test`, `resume.test`, `repair.test`, `failover.test`, `policy.test`; live txs in `AUDIT_LIVE.md` | Yes with conditions | Caps are testnet constants (1 / 5 USDC); journal is one local file, one process |
| Proof (roots, block hash, 2+ operators) | Recomputes the block proof itself | `proof.test` against a real Arc block; `chainproof.test`; `verify-evidence` | Yes with conditions | Not a light client: consensus signatures are not checked |
| Signer: local keys | Two keys in `.env` or `.data` | `keystore.test` | No | Plain-text keys. Needs KMS/HSM or Circle signing |
| Signer: Circle wallets | Circle DCW signs and broadcasts | `circle.test` (mocked) | Yes with conditions | Never run with real Circle keys (`DEMO.md`) |
| Invoices, quotes, bills, credit notes, repeating | Sales and purchase documents with VAT | `books.test`, `xero.test`, `qty.test`, `split.test`, `leftovers.test` | Yes with conditions | Single merchant; no document numbering per tenant |
| Pay links, QR, memo payments | Matches payments by amount or memo | `memo.test`, `payview.test`, `rulepay.test`, `tracking.test` | Yes with conditions | Public `/pay` and `/i` pages have no rate limiting or bot protection |
| Smart settlement (instant vs 15-min batch) | Pays merchant net of 1.5% fee, by gas price | `settlement.test`, `settlerules.test`, `batch.test`, `payoutgas.test`, `payouts.test` | Yes with conditions | Fee is a demo constant; payout destination is the one merchant wallet |
| Live payment tracker | One row per payment | `pipeline.test`, `tracking.test` | Yes | Polling only, no push |
| Ledger, reports, VAT201, cash flow, budgets, insights | Double-entry books and reports | `books.test`, `reports.test`, `cashflow.test`, `budgets.test`, `insights.test`, `AUDIT_BOOKS.md` | Yes with conditions | VAT201 is a working report, not an SARS e-filing |
| Approvals, audit trail, bank rules, recode | Controls on books | `approvals.test`, `audit.test`, `actions.test` | Yes with conditions | Audit trail is not tied to a user: no user exists |
| Daily close / chain reconcile | Ties ledger to chain balances | `moneymap.test`, `backfill.test`, `audit-live.test` | Yes | Needs chain RPC availability; fails closed |
| Refunds, duplicate payouts, held items | Exception handling | `refunds.test`, `payouts.test`, `screening.test` | Yes with conditions | Refund path is operator-driven, no customer self-service |
| Treasury: Circle App Kit (swap, bridge, Gateway) | Estimates and actions | `kits.test`, `chaincap.test` | No | Only estimates have run; no real swap/bridge/deposit. Hourly kit ledger is now on disk (`poc-kit-ledger.json`), not in memory, but is per-process |
| Compliance controls (POPIA, records, travel rule, review queue, disclosures) | Controls and export | `compliance/*.test`, `compliance.server.test` | Yes with conditions | Controls, not legal approval (`COMPLIANCE.md`); no DPO workflow, retention jobs not scheduled |
| Sanctions / screening | Static OFAC subset plus local blocklist | `screening.test`, `policy.test` | No | Circle Compliance Engine is not enabled (Arc not listed, needs approval); the static list is not a feed |
| Rand on-ramp / off-ramp + float | Simulated EFT/card/bank, float in USDC | `fiat/fiat.test`, `fiatbooks.test`, `transfer.test` | No (simulation) | No payment partner (Ozow/Peach/Stitch/bank); fixed rate 18.10; no real settlement files or chargebacks |
| Books store (`poc-books.json`) | Whole books as one JSON file, atomic rename, one write chain | `store.test` | No | Not a database; one process; whole-file rewrite per change; no backups, no migrations beyond `migrateBooks`; corrupt file stops start-up |
| HTTP API (`/api/poc`) | All actions behind one POST | `apiguard.test`, `guard.test` | No | **No authentication.** Only a same-origin check, which a non-browser client bypasses by sending no `Origin` header. `GET /api/poc/books` returns all books and contact data to any caller who can reach the port |
| Reset / fresh start | Wipe or archive books | `store.test`, `archive.test` | No | `reset` has no confirmation and no auth. Fixed here: it now waits for in-flight changes |
| Merchant outbound webhooks | n/a | none | No | Does not exist. Merchants cannot be told about paid/settled/failed events |
| Multi-merchant / tenancy | n/a | none | No | One org, one collection wallet, one operating wallet |
| Multi-instance operation | n/a | none | No | Write chain, journal and kit ledger are in-process or per-disk. Two instances double-sign payouts or lose books updates |

## What I fixed

- `fix: reset runs on the books' single-writer chain…` A reset could run while a change was in flight, and the in-flight change then saved the old books over the new ones on disk while memory held the new ones. Test: `store.test` "a reset waits for a change in flight…".

No other defect found in the main and failure paths I read. I did not re-run every feature's live path: live evidence is in `AUDIT_LIVE.md`.

## Must build before production, by risk

1. **Authentication and authorisation.** Merchant login, sessions, roles, and per-action permission. Today anyone who can reach the port can read the books, move funds within the desk, and reset. Same-origin is a CSRF guard, not auth.
2. **Real database with transactions.** Replace the JSON file with Postgres: row-level writes, backups, point-in-time recovery, migrations, and a ledger with database constraints (debits equal credits).
3. **Safe multi-instance operation.** Distributed lock or queue for the payout engine, journal and kit ledger in the database, idempotency keys enforced there. Until then: exactly one instance.
4. **Key custody.** Remove plain-text signing keys. Circle wallets with real keys proven end to end, or KMS/HSM, with spending policy at the custodian.
5. **Real compliance screening.** A maintained sanctions/AML provider replacing the static list, plus the licensing and FIC/POPIA programme `COMPLIANCE.md` lists. Legal blocker, not just code.
6. **Real rand rails.** A payment partner for collection and payout, settlement files, reconciliation, chargebacks, and a real FX source. Today rand is a simulation.
7. **Merchant tenancy.** Per-merchant org, wallets, fees and settlement rules.
8. **Outbound webhooks** with signing, retries and a delivery log.
9. **Production caps and limits.** Replace the 1 / 5 USDC testnet caps with configured per-merchant limits, and mainnet chain support behind explicit review.
10. **Public-page hardening.** Rate limits and bot protection on `/pay` and `/i`, structured logs, metrics and alerts.

## Path to real money

Goal: real businesses moving real money and real stablecoin. Testnet stays fine until step 9, and the code stays testnet-only until the mainnet switch is built and reviewed. Steps 1 to 4 come first: nothing that holds another business's data or money should run before them.

### Build order

| # | Build | Why this position |
| --- | --- | --- |
| 1 | Merchant accounts, login, 2FA | Nothing is safe to expose without it |
| 2 | Real database with transactions | Everything later stores state |
| 3 | Multi-merchant isolation | Needs accounts (1) and database (2) |
| 4 | API with idempotency keys | Needs the database; protects money-moving calls from retries |
| 5 | Outbound webhooks | Needs tenancy, database, stable event ids |
| 6 and 7 | Monitoring and alerts; backups | Before any real balance; can run alongside 5 |
| 8 | Live sanctions screening; rand on-ramp and off-ramp partner; licences | Long lead time (contracts, approvals): **start in week 1, in parallel**, finish before 9 |
| 9 | Mainnet switch | Last: only after 1 to 8 and legal sign-off |

### 1. Merchant accounts and login with 2FA

- Tables: `users` (email, argon2id password hash, encrypted TOTP secret, hashed recovery codes, status), `sessions` (hashed id, user, ip, user agent, expiry), `memberships` (user, merchant, role: owner / finance / viewer).
- Login: email and password, then TOTP (RFC 6238) on every session; WebAuthn later. Lockout and per-IP rate limit. Server-side sessions in httpOnly SameSite=Lax cookies, rotated on login, 12 h idle expiry.
- Enforcement: one middleware in front of `/app` routes and `handlePocApi` (GET and POST). Public routes are an explicit allowlist: `/pay/*`, `/i/*`, `GET /api/poc/intent/*`, `GET /api/poc/public-invoice/*`. Everything else returns 401.
- Roles gate actions: viewers read; finance posts and approves; only owners change settlement, risk rules or payout wallet. Approvals record the user id (the audit trail has no user today). `reset` is removed from production.

### 2. Real database with transactions

- Postgres, one table per aggregate (documents, lines, journal entries and lines, payments, payouts, intents, audit log, settings) instead of one JSON blob. A database constraint keeps each journal entry balanced; money columns are `numeric(78,0)` wei.
- Each action becomes one transaction. The pure functions (`books.ts` and friends) are kept: load the affected rows, run them, write the diff. Row versions detect conflicts.
- The write-ahead payout rule stays: a `payouts` row in state `queued` commits before the engine is called. The engine journal moves to a `signed_txs` table.
- Migration: a one-off importer from `poc-books.json`, tested by loading the demo seed and comparing every report.

### 3. Multi-merchant isolation

- `merchant_id` on every row, with Postgres row-level security keyed to a per-request setting so a missed `WHERE` cannot leak. Per merchant: collection and operating wallets, fee plan, settlement rules, risk rules, document numbering.
- One Circle wallet set per merchant, never a shared hot wallet. Engine caps become per-merchant limits in config under a platform ceiling.
- Test: a two-merchant fixture where every read and write endpoint is called with merchant A's session against merchant B's ids and must return 404.

### 4. API with idempotency keys

- Public API under `/v1`, authenticated by hashed, scoped (read / write), rotatable API keys, with rate limits.
- Every POST that creates or moves money requires an `Idempotency-Key`. Table `idempotency` (merchant, key, request hash, response). Same key and body replays the stored response; same key with a different body returns 422. Keys expire after 24 h.
- It sits on what exists: the engine already replays by request id (`payRequestId`); the outer key derives the engine id.

### 5. Outbound webhooks (signed, retried)

- Tables `webhook_endpoints` (merchant, url, secret, events), `webhook_events` (id, type, payload) and `webhook_deliveries` (event, endpoint, attempt, status, next attempt).
- Events are written in the same transaction as the state change (outbox pattern): `payment.received`, `payment.held`, `payout.sent`, `payout.failed`, `invoice.paid`, `refund.created`.
- A worker sends `POST` with `X-ArcRail-Signature: t=<ts>,v1=<HMAC-SHA256(secret, ts.body)>`, a 10 s timeout, and exponential backoff over 24 h, then marks failed with a manual retry in the app. Event ids are stable so receivers can de-duplicate. HTTPS only; block private-IP targets (SSRF).

### 6. Monitoring and alerts

- Structured JSON logs with request and merchant ids, no secrets. Metrics: payout queue age, unsettled count, chain-sync lag, operator disagreement, daily-close difference, webhook failure rate, login failures.
- Page on: daily close does not tie; payout stuck over 15 minutes; journal seal check fails; operating or float wallet under threshold; engine refuses to sign; worker heartbeat missing.

### 7. Backups

- Managed Postgres with point-in-time recovery, a daily snapshot copied to a second region, and a quarterly restore drill that must end with the daily close tying out. Encrypted at rest. Engine journal and evidence files go to versioned object storage, because they are the proof record. Records are kept five years (FIC Act, `COMPLIANCE.md` section 2).

### 8a. Live sanctions screening

- Replace the static OFAC subset with a maintained provider (Circle Compliance Engine if Arc is listed and approved; otherwise a chain-analytics provider such as Chainalysis, TRM or Elliptic) behind the existing screening interface (`policy.ts`, `screening.test`).
- Screen every payer address on receipt and every payout destination before send; keep the held-for-review queue. Fail closed: provider down means hold, not release. Store the provider result and list version with each decision; rescreen known counterparties nightly.

### 8b. Real rand on-ramp and off-ramp partner

- Choose a licensed partner for pay-ins (Ozow, Peach Payments or Stitch for EFT and cards) and for payouts and USDC conversion (a licensed local CASP, exchange or bank). The simulator already sits behind `fiat/provider.ts`; write a real provider implementing it.
- Also needed: signed partner webhooks with replay protection, settlement-file reconciliation against the ledger, chargeback and failed-payout handling, a live FX quote with a locked window, and partner-held float unless legal review allows the desk's own wallet.
- Test in the partner's sandbox first; the daily close must tie rand clearing (1030) to the partner statement.

### 8c. Licences and legal items (`docs/COMPLIANCE.md`)

Not code; start on day one because they take months. Counsel decides which apply:

- **FAIS / FSCA crypto-asset licence** (section 4), if ArcRail intermediates crypto payments.
- **FIC Act accountable institution / CASP registration, item 22** (section 2), with customer due diligence, five-year records and the **travel rule** (Directive 9, section 3).
- **POPIA** (section 1): appoint and register an information officer, fix the retention start date, sign operator agreements with Circle and the rand partner.
- **NPS Act / SARB** (section 5): rand collection needs a licensed partner or authorisation.
- **Exchange control** (section 6): decide whether USDC leaving SA or going to self-custody needs SARB approval.
- Start with the "Questions for counsel" list at the end of that file.

### 9. The mainnet switch

- Environments `local`, `testnet`, `production` as one config object read at start-up: chain id and RPC list, caps, fee plan, key source, screening provider, partner credentials. Today chain 5042 is refused in code; the switch becomes an explicit allowlist per environment. Production refuses to boot unless auth is on, the database is reachable, custodian keys are present, screening is configured and the monitoring heartbeat works.
- Keys per environment: production uses custodian-controlled wallets (Circle or KMS/HSM) with a spending policy and multi-approval above a limit; no key material in `.env`; testnet keys cannot load in production and the reverse.
- Caps: per-merchant daily and per-transfer limits, low for the first real merchants and raised by manual review. The chain-derived hourly cap stays as a platform ceiling.
- Rollout: one pilot merchant with a small limit and daily manual reconciliation for 30 days, then widen.

### Not covered

Penetration test, dependency scanning and an incident-response runbook are also required before real money and are not designed here.
