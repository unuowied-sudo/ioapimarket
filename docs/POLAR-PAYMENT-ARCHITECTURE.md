# Polar Central Payment Architecture

Status: implementation design / staging only  
Branch: `feat/polar-central-payment-ecosystem`  
Baseline: `feat/payoneer-payouts-mainline`

## 1. Product decisions (locked)

Polar is the primary payment ecosystem and the central hosted checkout / merchant-of-record rail for IO API Market. It is not an optional add-on and must be represented consistently in the buyer payment experience, finance reporting, reconciliation, and owner reporting.

The five principal ecosystem rails are:

1. Polar.sh
2. PayPal
3. USDT on TRON (TRC-20)
4. USDT on BNB Smart Chain (BEP-20)
5. USDC on Solana

Lemon Squeezy and Payoneer are optional and independently gated. Payoneer replaces Wise only for the relevant receiving / payout use cases when explicitly enabled and eligible; it is not a required method. Wise must remain retired and must not be re-enabled. Do not introduce Xendit or another unapproved provider.

PayPal and the three crypto rails must remain available to both Buyer and Seller where the relevant payment / receiving workflow supports them. Owner finance must represent all five principal rails. Provider availability is always capability- and verification-gated; a UI option must not imply that a provider account is active.

## 2. Separate the money flows

Polar is the primary Buyer checkout rail for eligible IO API Market digital products and subscriptions. Polar acts as merchant of record for those transactions; the platform must not record a paid purchase merely because a browser returns from checkout.

Seller earnings are internal marketplace liabilities allocated only after a verified, paid Polar order (or a separately verified payment on an explicitly enabled alternative rail). Seller withdrawals remain a distinct payout workflow with independent review, idempotency, provider evidence, and global reference uniqueness.

Owner receipts from Polar must be reconciled from Polar's actual order / fee / refund / dispute / payout ledger. Do not manufacture an owner balance from checkout creation or from gross order value. Polar's native merchant payout is a separate provider settlement path; it must not be represented as a generic PayPal / crypto / Payoneer payout destination unless Polar explicitly supports that destination for the account.

The owner-level PayPal, USDT TRC-20, USDT BEP-20, USDC Solana, and eligible Payoneer withdrawal workflows remain separate platform treasury rails. No automatic conversion between IDR, USD, and crypto is allowed without an explicit, auditable FX rule.

## 3. Required checkout lifecycle

1. Authenticate the Buyer on the server.
2. Resolve the exact marketplace product / package / subscription from trusted database state. Never accept a client-supplied amount, seller, commission, Polar product ID, or entitlement from the browser as authoritative.
3. Create a local payment intent in a pending state with an immutable snapshot: buyer, seller allocation inputs, internal product, Polar product/price reference, currency, amount, billing mode, and expiry.
4. Create a Polar hosted checkout using server-side credentials and a stable internal correlation ID in checkout metadata / external customer identity where supported.
5. Persist the Polar checkout ID and return only a validated HTTPS Polar checkout URL.
6. For `order.paid`, retrieve the order through Polar's authenticated `GET /v1/orders/{id}` API and compare its paid status, base subtotal, currency, product, checkout, customer external ID, and internal intent metadata against the locked local intent. The signed `order.paid` payload itself includes `checkout_id`, so it can safely recover the checkout correlation when `checkout.created` is delayed or arrives out of order; the API response remains authoritative. The current implementation persists the verified order ID and timestamp but leaves the wallet intent in `manual_review`; it does not yet credit wallets or allocate Seller payable entries. Migration 062 and `POST /api/v1/customers/orders/polar-checkout` add a separate direct checkout path for paid USD monthly/annual per-skill subscriptions. It snapshots the server-resolved listing/plan, uses buyer-scoped idempotency, and verifies the authoritative order in the webhook. Verified subscription purchases remain `manual_review_verified`: no order, entitlement, Seller payable, or Owner payable is created until the refund/dispute and balanced-ledger settlement workflow is implemented.
7. Treat browser success / cancel redirects as UX only. They are never proof of payment.
8. Reconcile late, duplicate, missing, refunded, disputed, and out-of-order events without double-credit or double-reversal.

## 4. Webhook and event processing requirements

Polar webhook verification uses the documented Standard Webhooks headers (`webhook-id`, `webhook-timestamp`, `webhook-signature`) and signs `<id>.<timestamp>.<raw body>` with HMAC-SHA256. The verifier checks both Polar's legacy full-secret UTF-8 key and the Standard Webhooks base64-decoded `whsec_` key where applicable, uses constant-time comparison, and rejects timestamps outside a five-minute window. Keep this contract aligned with Polar's official SDK because secret-generation formats have changed over time.

The receiver must:
- require a Buyer-scoped `Idempotency-Key` for Polar checkout creation; a retry must return the same checkout or a reconciliation-pending state, never create a second checkout blindly;
- recover a lost checkout response from a signed `checkout.created` webhook only when intent, Buyer, product, amount, currency and Polar URL all match;

- retain the exact raw request bytes;
- verify the signature, timestamp tolerance, and delivery identifier using the documented Polar scheme;
- reject missing, malformed, expired, or invalid signatures;
- persist the provider delivery ID, event type, resource ID, payload hash, signature result, and processing status;
- enforce idempotency with a unique provider + delivery identity;
- detect a reused delivery identity with a different payload as a security conflict;
- acknowledge only after durable event persistence;
- process events asynchronously / transactionally with row locks;
- for `order.paid`, fetch the authoritative order through `GET /v1/orders/{id}` and compare exact intent, Buyer external ID, product, checkout, USD currency and base subtotal before linking the order to the intent; this is implemented, but remains `manual_review` and performs no ledger credit;
- keep retryable API/network failures in the durable inbox and return a retryable response; duplicate delivery IDs may safely re-run the authoritative check without duplicating any financial posting;
- never trust a client redirect, email, or unverified event body to settle money;
- keep unknown outcomes in a reconciliation hold instead of releasing reserved funds.

## 5. Ledger invariants

- Every posted transaction is balanced.
- A Polar order can create at most one marketplace sale allocation.
- A refund / dispute can reverse no more than the corresponding captured and allocated amount.
- Partial refunds must be represented as partial reversals, not full-order reversals.
- Fees, tax, net proceeds, seller share, and owner share must be separate ledger postings.
- Provider settlement and marketplace seller liability are different accounting events.
- Seller payable balances must not be confused with Polar's merchant balance.
- Never create a negative seller balance silently; route insufficient reversal recovery to a controlled debt / reserve / manual-review state.
- Provider references and transaction IDs must be globally unique across Owner and Seller payouts where they represent the same external transfer.
- All money calculations use integer minor units / exact decimal strings; never binary floating point.

## 6. Subscription and usage-billing boundaries

Polar may manage recurring subscription lifecycle, proration, payment recovery, and customer portal flows. IO API Market remains responsible for enforcing product-specific entitlements and marketplace access in its own authorization layer.

The platform's existing Basic / Plus / Pro packages, per-call or per-skill billing, monthly / annual cadence, call limits, and over-limit rules must be mapped deliberately to Polar products, prices, benefits, and/or meters. Do not assume Polar's credit or meter state automatically enforces our API gateway limits. The platform must continue to enforce usage limits server-side.

## 7. Account and environment safety

Required configuration should be separated for sandbox and production. Current implementation configuration:

- `POLAR_ACCESS_TOKEN` (must include the `checkouts:write` and `products:read` scopes for direct marketplace subscription checkout)
- `POLAR_WEBHOOK_SECRET`
- `POLAR_ENV` (sandbox / production)
- `POLAR_PRODUCT_ID` (the custom-price product UUID for Buyer wallet funding)
- `POLAR_MONTHLY_PRODUCT_ID` and `POLAR_ANNUAL_PRODUCT_ID` (separate recurring custom-price product UUIDs; each must be configured with the matching one-month or one-year Polar recurring interval. Direct subscription checkout fails closed unless both are valid, and the authoritative order's subscription interval is checked against the selected plan)
- `POLAR_OWNER_SETTLEMENT_ENABLED` (default off; manual Owner supplier settlement registration gate)
- `POLAR_PAYOUT_ACCOUNT_ID` (the exact configured Polar payout account UUID; never accepted from the browser as authoritative)
- `APP_PUBLIC_URL` for success / cancel redirects

Never expose access tokens or webhook secrets to browser code, logs, API responses, or public diagnostics. Fail closed when credentials, product mapping, webhook verification, or environment consistency is missing.


### Owner supplier settlement

The Owner finance screen can register a separate `polar` / `polar_connect` settlement account only when `POLAR_OWNER_SETTLEMENT_ENABLED=true` and `POLAR_PAYOUT_ACCOUNT_ID` is configured. The server injects that payout account UUID into the settlement record; the browser cannot choose or override the payout destination. Settlement currency is fixed to USD. An independent admin must verify the Polar dashboard account before any settlement record is accepted. Record gross, fee and net amounts from Polar's actual payout/ledger evidence, then reconcile against the bank statement using the existing provider-clearing ledger. This is not an automatic Polar payout API and does not create an Owner withdrawal destination. Keep it disabled until Polar confirms the actual account's payout eligibility and the configured payout account ID.

## 8. Rollout and release gates

- Staging only; no production deployment as part of this work.
- Existing PayPal and crypto payment / payout flows must remain functional.
- Lemon Squeezy remains opt-in and independently gated.
- Payoneer remains disabled unless the account's receiving / Mass Payout capability is explicitly approved and configured.
- Wise remains retired.
- No schema migration is applied until its forward path, rollback / recovery plan, and data preflight are tested.
- No merge until unit tests, integration tests, migration checks, webhook replay tests, role-boundary tests, and accounting invariants pass.
- Verify CI against the exact PR head SHA before marking any gate green.

## 9. Open implementation checks (must be resolved before live enablement)

1. Confirm Polar account eligibility, business onboarding, and merchant-of-record approval for IO API Market's exact product category and legal entity.
2. Confirm supported payout destination / country / currency for the actual Polar account. Do not infer Indonesia eligibility from Polar's general global-market claims.
3. Confirm the current webhook signature implementation and subscribe to the documented `order.paid`, `order.updated`, `order.refunded`, and relevant `refund.*` / dispute events using Polar's official documentation / SDK. `order.paid` is now used for authoritative order lookup, but refunds/disputes are not yet auto-reconciled.
4. Confirm the exact product and price catalog for one-time API purchases, Basic / Plus / Pro plans, monthly / annual subscriptions, usage overages, and prepaid credits. The current direct Polar checkout path is deliberately limited to paid USD monthly/annual per-skill subscriptions; it requires separate monthly and annual recurring Polar custom-price products, and verifies the returned order's recurring interval against the selected plan. Per-call usage and other pricing modes are not converted to Polar recurring checkout. The Buyer wallet top-up product must be configured as a Polar custom-price product; Polar ignores the checkout amount override for fixed/free prices and caps custom checkout amount at 99,999,999 cents. The integration enforces this API ceiling and validates the returned checkout amount, currency and product before returning a checkout URL.
5. Confirm how marketplace seller allocation and refunds / chargebacks are handled contractually and operationally under the single Polar supplier account.
6. Confirm whether any Polar native payout can be directed to a destination other than the supported connected payout account. Until proven, keep Polar settlement separate from platform alternative payout rails.

## Official references

- Polar integration and SDK: https://polar.sh/integrate
- Polar subscriptions: https://polar.sh/features/subscriptions
- Polar credits and prepaid balances: https://polar.sh/features/credits
- Polar finance and payouts: https://polar.sh/features/finance
- Polar payment processor partners: https://polar.sh/legal/payment-processor-partners
- Polar buyer terms / merchant-of-record role: https://polar.sh/legal/checkout-buyer-terms
- Polar acceptable use policy: https://polar.sh/legal/acceptable-use-policy
