# Payoneer Integration Preparation

Status: architecture prepared; integration is NOT enabled. No Payoneer credentials, API permissions, or sandbox account have been supplied or verified.

## 1. Product boundaries — do not treat Payoneer as one generic rail

| IO API Market role | Payoneer capability | Preparation decision |
|---|---|---|
| Buyer pays the platform | Approved-payer receiving account / Accounts Receivable; Checkout is a separate product | A disabled-by-default receiving-account transfer workflow in the explicitly configured USD or IDR currency is implemented. Only Payoneer-approved payers may send; Admin manually checks payer approval and the exact bank statement before credit. This is not a generic checkout. |
| Seller receives marketplace earnings | No Payoneer rail | Seller payouts remain separate from Owner disbursements: Indonesian IDR bank transfer, or verified PayPal and USDT TRC-20 / USDT BEP-20 / USDC Solana USD destinations. Do not enable Payoneer for Sellers. |
| Owner receives platform earnings | Mass Payout to the Owner's registered Payoneer payee, if the program permits it | A disabled-by-default manual workflow is implemented; Admin verifies the Payee ID and manually submits/settles in Payoneer Console. No API submission is enabled. |
| Owner moves Payoneer funds to an Indonesian bank | Payoneer Withdrawal API or Payoneer account UI | Separate owner-consented flow; never infer that a payout to a Payoneer payee is the same as a bank withdrawal. |

Payoneer Checkout is not assumed to be available to this Indonesian PT Perorangan. The public Checkout page states eligibility limitations, including US/Hong Kong entity conditions and a stated monthly webstore-volume threshold. Accounts Receivable, Checkout, Mass Payout, and Withdrawal are distinct products and require separate approval/access.

## 2. Integration workstreams

### A. Seller and Owner disbursement — Mass Payout

1. Obtain Payoneer partner/program approval and sandbox credentials.
2. Create a unique opaque Payoneer `payee_id` mapped to each internal Seller/Owner beneficiary. Never use email, bank number, or other PII as the identifier.
3. Redirect the beneficiary to Payoneer's registration link. Existing Payoneer account holders must use the supported connect-existing-account flow.
4. Do not mark the beneficiary eligible until Payoneer reports the payee as active/approved and internal KYC and destination ownership checks pass.
5. Before payout submission, reserve the corresponding payable balance in the existing IO API Market ledger and require independent approval plus a different execution administrator.
6. Submit payout with a stable unique `client_reference_id`. Persist provider request/response references without storing access tokens or full bank details.
7. Treat submission as asynchronous. Poll the documented status endpoint and/or consume the program's configured callbacks. A successful HTTP response is not proof of completed settlement.
8. Reconcile final provider status, amount, currency, fees, reference, and evidence before marking the payout paid and releasing/closing ledger reservations.

Payoneer requires active registered payees and sufficient prefunded program balance. Mass Payout supports batches, but the first release should use single-item payouts until the reconciliation and retry paths are proven. A retry of the same payout must reuse its original client reference; never create a fresh reference after an ambiguous timeout.

### B. Owner withdrawal from Payoneer balance to bank

This is a separate user-consented account-service flow. The documented process obtains the Owner's OAuth-authorized account context, checks withdrawal eligibility and available balances, creates a withdrawal quote/request, displays fees and FX to the Owner, and commits only after explicit confirmation. Handle Payoneer's MFA/challenge response without bypassing it.

The Owner's bank account must already be registered and approved within Payoneer. Do not collect Payoneer passwords or MFA codes in IO API Market.

### C. Buyer collections

Do not activate Payoneer as a Buyer checkout method merely because the platform has Mass Payout access. Confirm the exact Payoneer Accounts Receivable or Checkout product, supported payer countries, currencies, merchant entity requirements, refund/dispute lifecycle, and API access first. Payment requests/receiving accounts are not interchangeable with a card checkout session.

## 2A. Current repository implementation (14 Dec 2026)

The current application code prepares these manual, disabled-by-default flows:
- Buyer top-up: Payoneer receiving account details (currency explicitly configured as USD or IDR) are shown only when `PAYONEER_RECEIVING_ACCOUNT_ENABLED=true`; Admin confirmation requires a normalized unique bank statement reference, approved-payer evidence reference, and an independent note. Expired transfers can be recorded as `manual_review` evidence but are never credited by that route.
- Owner USD payout: Owner may register a Payoneer Mass Payout Payee ID only when `PAYONEER_OUTGOING_PAYOUT_ENABLED=true`. Admin manually verifies the payee in Payoneer Console; a different Admin claims execution and manually submits the transfer. The completed per-payee item reference and independent evidence are recorded. The shared batch ID is not accepted as the item reference.
- Owner settlement account: Owner can register a Payoneer USD receiving-account reference and email; Admin independently reviews it before eligibility.
- Seller payout: Indonesian IDR bank transfer plus independently verified PayPal and crypto USD destinations; Payoneer is not a Seller payout rail.
- Payoneer API foundation is not wired into these manual routes. No Payoneer token, payout submission, webhook, or automated settlement flow is enabled.

The normal Buyer confirmation endpoint refuses expired intents. The late-review endpoint only records evidence and explicitly returns `credited:false`; it does not provide a credit override. Any later accounting correction requires a separately approved, auditable manual ledger workflow.

## 3. Security and financial invariants

- Separate program-level Mass Payout credentials from per-user OAuth tokens for account services. Separate sandbox and production secrets.
- Store secrets only in Railway secret variables or a dedicated secret manager. Never return them to Buyer, Seller, Owner, logs, or audit payloads.
- Use TLS, strict outbound host allowlists, timeouts, bounded retries, and schema validation for every provider response.
- Verify callbacks using the exact authentication/signature contract supplied for the approved Payoneer program. Reject unsigned, invalid, replayed, stale, or mismatched events. Do not invent a webhook HMAC scheme.
- Enforce unique provider event IDs and unique payout client references. Match beneficiary, internal payout ID, amount, currency, and status before ledger changes.
- Never mark a payout paid from a browser redirect or a submitted reference alone.
- Preserve maker-checker separation: the admin approving a payout cannot execute or settle that same payout.
- Keep Buyer, Seller, Owner, and Admin data scopes separate. Payoneer payee IDs are opaque references; sensitive identity/bank details stay encrypted and masked.
- Preserve existing ledger idempotency and balanced postings. Provider failure, timeout, duplicate callback, late callback, reversal, and cancellation must not double-debit or double-credit.
- Keep Payoneer disabled until sandbox evidence and independent reconciliation pass.

## 4. Required access and configuration inventory

Do not create or populate these values until Payoneer supplies the corresponding credentials and the product access is confirmed.

| Configuration (proposed names) | Purpose |
|---|---|
| `PAYONEER_MASS_PAYOUT_ENV` | `sandbox` or `production`; defaults to sandbox |
| `PAYONEER_MASS_PAYOUT_BASE_URL` | Exact API base URL supplied/confirmed for the program |
| `PAYONEER_PROGRAM_ID` | Approved Mass Payout program ID |
| `PAYONEER_PROGRAM_CLIENT_ID` / `PAYONEER_PROGRAM_CLIENT_SECRET` | Program authentication, if issued for the selected API package |
| `PAYONEER_ACCOUNTS_OAUTH_CLIENT_ID` / `PAYONEER_ACCOUNTS_OAUTH_CLIENT_SECRET` | Separate user-consent account-service OAuth client, if granted |
| `PAYONEER_WEBHOOK_SECRET_OR_PUBLIC_KEY` | Only the verification material and format documented for the approved callback product |

Names are an implementation proposal, not a claim that Payoneer uses one universal authentication scheme. Exact token endpoint, scopes, callback verification, and credential types must be taken from the integration package issued to this account.

## 5. Sandbox acceptance tests before enabling any rail

- Payee registration, existing-account linking, pending/approved/rejected states.
- Owner and Seller beneficiary isolation; no cross-account payee ID reuse.
- Single payout success, asynchronous pending, failure, cancellation, reversal, and insufficient prefunding.
- Timeout after provider acceptance; retry with the exact same client reference and verify no duplicate transfer.
- Duplicate, invalid-signature, stale, out-of-order, and mismatched callbacks.
- Amount/currency/beneficiary/reference tampering and concurrent approval/execution attempts.
- Fee and FX reconciliation; no guessed exchange rate or fee.
- Owner withdrawal quote, fee display, explicit consent, MFA challenge, commit, and final bank evidence.
- Buyer collections tested only after Payoneer confirms the eligible product and Indonesian PT Perorangan access.
- Ledger balance, reservation release, and audit trail reconciled for every outcome.

## 6. Go-live gates

Payoneer can be enabled only after:
1. PT Perorangan and marketplace use case are accepted by Payoneer.
2. Product access is confirmed separately for Mass Payout, account Withdrawal, and Buyer collection (if required).
3. Sandbox credentials, program ID, API guide, callback contract, and support contact are issued.
4. Indonesia payout/withdrawal route, currency, fees, limits, settlement timing, and account-holder matching are confirmed.
5. Automated tests, sandbox evidence, webhook replay tests, ledger reconciliation, and independent admin review pass.
6. Production credentials are configured separately and a limited-value pilot is approved.

## Official references

- Payoneer Developer Platform: https://www.payoneer.com/developers-docs/
- Mass Payout payee onboarding: https://www.payoneer.com/developers-docs/mass-payout/mass-payee-onboarding/
- Mass Payout submission: https://www.payoneer.com/developers-docs/mass-payout/mass-submit-payout/
- Withdrawal to bank: https://www.payoneer.com/developers-docs/withdrawal/withdraw-to-bank/
- Payoneer Checkout eligibility and product notes: https://www.payoneer.com/checkout/

## 7. Receiving Accounts API integration (prepared, not activated)\n\nBased on the official Receiving Accounts guide (`POST /v4/accounts/{account_id}/receiving_account` and `GET /v4/accounts/{account_id}/receiving_accounts`):\n\n- The integration module exposes create/list client functions using fixed Payoneer sandbox/production origins.\n- Both calls require the accountholder's user-authorized bearer token and opaque `account_id` obtained through the consent flow; Mass Payout program credentials are not interchangeable.\n- Creation validates currency and maps `id`, `currency`, `status`, status description, and bank `details` name/value pairs.\n- Listing maps `result.items`, `result.total`, and nested `details.items`.\n- API origins cannot be overridden by caller input; timeouts and response-shape checks are enforced.\n- Tokens are passed at call time and are not persisted or logged by these helpers.\n- This client is not yet connected to OAuth consent lifecycle, Owner UI, or Buyer top-up crediting. Receiving bank details do not prove that a payment arrived; independent bank-statement review remains mandatory.\n- The guide demonstrates sandbox calls. Production remains disabled until Payoneer grants account-service access, token scopes, currency eligibility, and account consent.\n\nOfficial source: https://www.payoneer.com/developers-docs/accounts-receivable/receiving-accounts/\n\n## 8. Implemented safe foundation (merged, not activated)

The repository now includes `src/integrations/payoneer.js` and `test/payoneer-integration-foundation.test.js`.

Implemented and tested:
- Fixed Payoneer sandbox/production API origins (caller-supplied base URLs are ignored).
- Provider remains disabled by default; activation requires explicit program-access and feature gates, and production additionally requires a production approval gate.
- Payee registration request builder with opaque internal payee IDs and HTTPS-only redirect validation.
- Mass Payout request builder with exact decimal-string amounts, unique client references, and the documented maximum batch size of 500.
- Payout status path builder with identifier validation and URL encoding.

Not implemented yet: OAuth/token lifecycle, live API calls, callback authentication, persistence of Payoneer payee IDs, onboarding/payout routes, Buyer collection, and Owner withdrawal. These remain gated on the exact Payoneer integration package and account approvals. The foundation is not wired into any payment UI or payout workflow.
