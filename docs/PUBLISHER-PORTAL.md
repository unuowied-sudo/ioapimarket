# Publisher Portal and marketplace requirements

This specification translates the Publisher Portal reference into an implementation contract.

## Seller onboarding
A developer profile contains legal/display name, technical notification email, support/documentation URLs and a verification state. Payout destinations are separate records. Sensitive payout destination data must be encrypted by the application with a managed key before persistence; only a non-reversible fingerprint may be used for deduplication/display. Never store wallet private keys, seed phrases, PayPal passwords or Wise credentials.

Supported developer payout destinations:
- PayPal account
- Wise recipient/account
- USDT on BNB Smart Chain (BEP-20), represented as its own payout provider (`usdt_bep20`)
- USDC on Solana, represented as its own payout provider (`usdc_solana`)

All four payout providers are independent choices and may be registered simultaneously as separate destination records. A developer can keep distinct PayPal, Wise, USDT BEP-20 and USDC Solana destinations, each with its own verification and enabled/disabled status. A payout destination is not a buyer checkout method. Buyer collection and developer payouts must use separate provider adapters, authorization scopes, webhook verification and ledgers. This foundation stores payout configuration only; it does not initiate transfers.

## API / Skill listing
A listing requires HTTPS base and health-check URLs, HTTP methods and paths represented by an OpenAPI document, input/output schemas, an optional Skill manifest, server-side upstream secret reference, rate limit, timeout, sample input/output, privacy declaration and pricing configuration.

The upstream secret reference is an environment/secret-manager key name, never the secret value. The buyer calls the marketplace gateway; the gateway authenticates to the developer's upstream service. Browser clients must never receive upstream credentials.

## Pricing and accounting
Supported pricing models are freemium, subscription (monthly/yearly) and pay-as-you-go per call. Store money as integer minor units and currency code. The ledger is append-only and idempotent; balances are derived from ledger entries. A platform commission is recorded separately from developer earnings. Commission rates must be versioned and snapshotted per charge in a later billing implementation.

## Verification and review
The static API review helper checks required submission fields and emits PASS, CONDITIONAL or FAIL. A PASS is not possible without reviewer evidence for SSRF/egress controls, TLS verification, upstream authentication and a successful health check. These checks must run in an isolated environment with restricted outbound networking. Never probe arbitrary submitted URLs from the production API process.

Before public listing, verify sample request/response, auth isolation, rate limits, timeout behavior, privacy declaration, prohibited-use attestation and support contact. Failed or conditional listings must not be public.

## Payment and payout boundaries
No payment provider is marked active by this schema. PayPal, Wise, BEP-20 and Solana transfers require provider-specific integration, webhook/chain verification, idempotency, sanctions/fraud controls and reconciliation. Crypto deposits require network and token-contract validation plus confirmation policy. Never treat a client screenshot or client-supplied transaction hash as proof of payment.

## Migration
Apply after migrations 002 through 009:

```sh
psql "$DATABASE_URL" -f sql/migrations/010_publisher_marketplace_foundation.sql
```

This migration establishes data structures only. API routes, UI, provider integrations, live payout execution and production controls remain separate implementation stages.


## Public storefront discovery and reviews

- `GET /api/v1/storefront/categories` returns categories represented by approved listings.
- `GET /api/v1/storefront/apis?q=&category=&sort=&limit=&offset=` supports search, category filtering and sorting by popularity, rating, newest or name.
- `GET /api/v1/storefront/apis/popular` ranks approved listings using successful calls over the last 30 days, then rating and review count.
- `GET /api/v1/storefront/apis/:slug` returns public listing details and pricing.
- `GET /api/v1/storefront/apis/:slug/reviews` returns published reviews.
- `POST /api/v1/storefront/apis/:slug/reviews` accepts a 1–5 star rating, title and review body from an authenticated account. One review per account/listing is allowed; subsequent submissions update that review.

The popularity metric reads `api_listing_usage_daily`. It is not a live usage counter until the API gateway records successful calls, unique buyers and revenue into this table. Reviews currently use the platform's authenticated account identity; before opening buyer reviews publicly, implement a dedicated marketplace-customer identity and verified-purchase entitlement so staff/admin accounts cannot masquerade as customers and only genuine buyers can review.

Apply migration `011_storefront_discovery_reviews.sql` after migration 010, then migration `012_purchase_entitlement_integrity.sql`.


## Buyer accounts, verified reviews and API metering

Buyer identities are separate from admin/operator accounts:
- POST /api/v1/customers/register creates a marketplace customer (password minimum 14 characters) and returns a 30-day bearer session.
- POST /api/v1/customers/login authenticates a marketplace customer.
- POST /api/v1/customers/logout revokes the current customer bearer session.
- POST /api/v1/storefront/apis/:slug/reviews requires a customer bearer token and an active entitlement linked to an order whose payment status is paid. An admin account cannot submit a buyer review.
- Public review reads use api_customer_reviews; internal API security decisions remain in api_listing_reviews.

Payment-provider integrations must create paid orders and entitlements only after verifying provider-signed webhooks or independently confirmed on-chain settlement. Do not expose any public endpoint that lets a browser mark an order paid or grant an entitlement. Refunds must transition the order and entitlement to refunded/revoked before the review can be submitted or remain eligible.

Trusted API gateway metering:
- POST /api/v1/integrations/gateway/usage accepts signed gateway events only.
- Configure MARKETPLACE_METERING_SECRET on the platform and trusted gateway.
- Headers: X-Marketplace-Timestamp (Unix seconds) and X-Marketplace-Signature (hex HMAC-SHA256).
- Signature input: timestamp + "." + JSON.stringify(requestBody), using the exact transmitted JSON serialization.
- Body: { eventId, listingSlug, outcome: "success"|"failure", buyerFingerprint: "sha256:<64 lowercase hex>", occurredAt? }.
- Events are idempotent by event ID; duplicate deliveries do not inflate counts. Buyer fingerprints must be keyed/pseudonymized by the gateway and must never contain raw email, IP address, API key or payment identifiers.
- Popularity is computed from successful gateway calls in the rolling 30-day window. A signed event is trusted only if the secret is protected and the reporting gateway is the only holder.

This stage describes the customer identity, entitlement and usage event foundations. Buyer wallet checkout rails are implemented separately; production launch still requires provider sandbox verification, operational refund/dispute review, email verification and customer session revocation controls. Migration 012 adds database triggers that only allow entitlements to be granted against a paid order item belonging to the same customer and API listing, and automatically revoke active entitlements when an order is refunded, failed or cancelled. The schema alone does not prove a payment was collected.


## Buyer MCP and Seller onboarding

Migration `013_buyer_seller_mcp_gateway.sql` adds buyer API keys, seller-owned Remote MCP server records, tool usage audit and included-call quota fields.

### Buyer MCP
- Create a buyer account, purchase an API/Skill, then create a key with `POST /api/v1/customers/api-keys` using the customer session bearer token.
- The raw `iom_live_` key is returned once. Only its hash is stored. List keys with `GET /api/v1/customers/api-keys`; revoke with `POST /api/v1/customers/api-keys/revoke`.
- Connect an MCP client to `https://YOUR_MARKETPLACE_HOST/mcp/v1` using `Authorization: Bearer iom_live_...`.
- The stateless Streamable HTTP-compatible endpoint implements initialize, ping, tools/list and tools/call. It exposes only approved listings with a paid, active buyer entitlement.
- OpenAPI REST operations are converted to namespaced MCP tools. Seller Remote MCP tools are proxied through the marketplace runtime after the seller server and listing have both been approved.
- Calls enforce the listing per-minute limit and reserve an included-call entitlement quota atomically. Failed upstream calls release the reserved call. Exhausted quotas are blocked. Pay-as-you-go wallet debit/top-up is not yet implemented and those entitlements receive no included calls until a billing integration is added.

### Seller
- Create/update a developer profile with `POST /api/v1/publisher/profile`.
- Register REST/OpenAPI listings with `POST /api/v1/publisher/apis`. The seller supplies a public HTTPS base URL, same-origin health-check URL, OpenAPI document, rate limit, timeout and a server-side `MCP_SECRET_*` reference for upstream bearer authentication.
- Alternatively register a Remote MCP server with `POST /api/v1/publisher/mcp-servers`, test discovery with `POST /api/v1/publisher/mcp-servers/:id/test`, then create a listing using `POST /api/v1/publisher/mcp-servers/:id/listing`.
- Sellers cannot self-approve. An owner/admin must review the Remote MCP server and listing. API listing PASS requires reviewer-controlled evidence for SSRF/egress, TLS, upstream authentication and health check using `POST /api/v1/admin/apis/:id/review`.
- Set `MARKETPLACE_UPSTREAM_ALLOWED_HOSTS` to a comma-separated allowlist of seller REST API hostnames. Configure `MCP_ALLOWED_HOSTS` for seller Remote MCP hostnames. Outbound network egress firewalling remains mandatory to mitigate DNS rebinding between validation and connection.

### Important production limits
The current implementation does not yet integrate checkout/payment webhooks, wallet deposits, pay-as-you-go balance debits, subscription renewal, or a production-grade network egress proxy. Buyer API keys are bearer secrets: store them in the buyer's secret manager, never in source control or browser local storage. A buyer can revoke a compromised key from the customer account.


## Owner wallet and personal-bank payout workflow

Migration `014_billing_wallet_owner_payout.sql` adds a balanced double-entry ledger, IDR buyer/seller/owner accounts, payment intent and webhook records, encrypted payout destinations, owner profile KYC status and payout request workflow.

### Owner (individual) setup
1. Configure `MARKETPLACE_PAYOUT_ENCRYPTION_KEY` as a base64-encoded random 32-byte key in a secret manager. Do not commit it.
2. As the owner, save your legal name and email with `PUT /api/v1/owner/profile`.
3. An owner/admin reviewer verifies the profile with `POST /api/v1/admin/owner-profiles/:id/review` and decision `verified`.
4. Add your personal bank account using `POST /api/v1/owner/payout-destinations`. The account holder name must match the verified legal name. The account number is AES-256-GCM encrypted; only a SHA-256 fingerprint and last four digits are exposed.
5. A reviewer verifies the bank destination with `POST /api/v1/admin/payout-destinations/:id/review`.
6. Review owner balances, destinations and payout history with `GET /api/v1/owner/finance`; request a withdrawal with `POST /api/v1/owner/payouts`.
7. An owner/admin approves or cancels the request with `POST /api/v1/admin/payouts/:id/review`. Once the bank transfer is actually completed, record its provider reference with `POST /api/v1/admin/payouts/:id/settle`. A failed transfer releases the reserved balance back to the owner.

### Accounting controls
- Ledger transactions use immutable debit/credit postings, integer IDR amounts and idempotency keys. Database deferred constraints reject unbalanced transactions.
- A payout approval reserves the owner liability before any transfer is marked paid. A failed payout reverses that reservation.
- Owner funds, seller payable balances and buyer wallets are separate account types. The owner payout flow never reads or transfers seller balances.
- This PR implements the accounting and approval workflow, not an automatic bank transfer or a live buyer checkout. Signed payment/payout webhooks, reconciliation and production KYC checks remain separate integration stages.
- Do not enable personal-bank payouts for a company-registered merchant unless the PSP confirms the legal entity is an eligible withdrawal destination.


## Retired payment provider: Xendit

Xendit is not part of the approved IO API Market payment ecosystem and has been removed from active API routes and runtime configuration. Migration `044_retire_xendit_payment_provider.sql` expires any still-pending Xendit intents while preserving historical paid, failed, expired and refunded records for audit and accounting. Do not restore Xendit checkout or webhook routes.

## Lemon Squeezy and Wise settlement providers

Owner settlement accounts are registered independently from buyer checkout providers and from seller payouts. Lemon Squeezy is represented as an external merchant payout source (bank transfer or PayPal); Wise Business is a separate treasury account/transfer rail. Neither provider credential is stored in the database.

### Important current eligibility limits
- Lemon Squeezy lists Indonesia for bank payouts and pays to a bank or verified PayPal account. However, its official documentation currently says it is no longer accepting new sign-ups and will shut down on 31 March 2027. Treat this as a legacy/temporary payout source only, not a new platform dependency.
- Wise can send IDR to Indonesian individual and business bank accounts, but its current Indonesia business onboarding page says it only onboards freelancers/self-employed users and other company types are not yet accepted. Therefore the PT Perorangan Wise Business route stays pending/ineligible until Wise confirms PT onboarding in writing. Do not attempt automated Wise payouts for this PT until eligibility and API access are verified.
- Wise Platform API access requires a direct Wise Platform onboarding/credentials; a standard Wise Business account does not automatically grant partner API access.

### Settlement workflow
1. Register provider account metadata at `POST /api/v1/owner/settlement-accounts`; credentials stay in the secret manager and are never accepted in the API body.
2. Admin independently verifies provider account ownership and confirms the provider accepts this legal entity. Only then may it set eligibility to `eligible` and verification to `verified`.
3. Record an external payout at `POST /api/v1/admin/settlement-records`. This record remains `reported`; it does not credit the ledger.
4. Reconcile only after matching the bank statement using `POST /api/v1/admin/settlement-records/:id/reconcile`. Reconciliation requires a verified, eligible provider account and sufficient provider-specific clearing balance. It debits PT bank cash by net, debits provider-fee expense by the fee, and credits provider clearing by gross. It cannot create new revenue or owner payable.

### Provider webhook verification
- Lemon Squeezy uses `X-Signature`: HMAC-SHA256 of the exact raw request body with the configured webhook signing secret.
- Wise Platform uses `X-Signature-SHA256`: RSA-SHA256 of the exact raw request body, Base64 encoded, verified against Wise's published environment-specific public key. `X-Delivery-Id` is used for idempotency.
- Verified events are stored as `manual_review` only. They do not automatically create revenue, mark bank settlement as paid, or change a payout status. Provider-specific payload semantics, merchant ownership and bank reconciliation must be validated before any accounting action.

## Separate buyer payment rails

Migration `018_alternative_wallet_payment_rails.sql` adds wallet payment intents independent from owner/developer payout settings. Migrations `046_add_lemon_squeezy_buyer_topups.sql` and `047_provider_specific_wallet_clearing.sql` add the Lemon Squeezy Buyer checkout rail and separate clearing accounts per provider; historical wallet top-up clearing debits are reclassified by provider.

- **PayPal:** server creates an Orders v2 order and captures it server-to-server after payer approval. Wallet credit requires PayPal's capture response to be `COMPLETED`, with exact order reference, amount and USD currency. Never trust the browser redirect.
- **Lemon Squeezy:** server creates a USD hosted checkout with a unique internal intent ID in `checkout_data.custom`. Wallet credit is issued only from a signed `order_created` webhook after checking store, variant, USD amount, paid status, refund state, test/live mode, expiry and intent identity. `order_refunded` and other non-payment events are retained for manual review; they never auto-credit or silently reverse a wallet balance.
- **USDT TRC-20:** buyer sends the exact unique amount to the configured TRON treasury address. Server checks the solidified TRON receipt, official Tether TRC-20 contract, canonical indexed recipient and exact token units.
- **USDT BEP-20:** buyer sends the exact unique amount to the configured BSC treasury address. Server checks BSC chain ID 56, the pinned official Tether USDT contract (0x55d398326f99059ff775485246999027b3197955), HTTPS RPC, recipient Transfer log, exact 18-decimal token units, successful receipt and configured confirmation depth.
- **USDC Solana:** buyer sends the exact unique amount to the configured Solana treasury wallet. Server checks a finalized Solana mainnet transaction, the pinned official Circle USDC mint (EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v), HTTPS RPC, destination token-account owner and exact 6-decimal token balance delta.
- **Wise transfer:** buyer transfers the exact IDR amount to the PT's receiving bank account and includes the generated reference. An independent admin confirms the matching bank statement before the wallet is credited. This is not a Wise API integration and does not require a Wise Business account for the PT to be onboarded as a sender. Expired Wise intents are moved to manual review and cannot be credited through the ordinary confirmation route; late transfers require separate documented reconciliation.

Each crypto intent includes a small unique fractional token amount beyond the displayed USD cents to reduce payment-claim races. The fractional identifier is not credited; only the displayed USD amount is added to the wallet. Transaction hashes are unique across intents and cannot be claimed twice. Expired intents cannot be credited automatically and require manual review if a late payment is detected. Wallet balances remain currency-separated (USD and IDR).

Configure all treasury addresses, RPC endpoints, token contracts/mints and PayPal credentials only in a secret manager. Use a dedicated treasury wallet, verify token contracts against the canonical network, and test on sandbox/testnet before production. The implementation does not hardcode token addresses or accept arbitrary RPC/contract values from buyers. No on-chain private key is stored or needed by this application.

Provider security is intentionally not forced into one HMAC scheme: PayPal uses authenticated server-side Orders API capture; Lemon Squeezy uses HMAC-SHA256 over the exact raw webhook body; BSC and Solana payments are verified against chain state; TRON payments require a solidified receipt; Wise bank transfers require independent bank-statement review. Owner settlement webhooks remain manual-review signals and are not treated as Buyer wallet payment evidence.

## Buyer API purchase and entitlement flow

Migration `019_api_purchase_checkout.sql` adds idempotency keys, immutable purchase-time pricing snapshots and subscription expiry timestamps.

- Buyers can list their orders at `GET /api/v1/customers/orders` and active entitlements at `GET /api/v1/customers/entitlements`.
- Purchase an approved, security-reviewed API with `POST /api/v1/customers/orders` using `listingId` and a client-generated `idempotencyKey`.
- Freemium plans grant their configured call quota at no charge. Subscription plans debit the buyer wallet in the listing currency (currently IDR or USD), grant the configured call quota and expire at the month/year interval.
- A customer cannot buy the same API again while an entitlement is active. An idempotent retry returns the original order instead of charging twice.
- Platform commission is configured in basis points; default `1500` means 15%. The remainder is recorded as developer payable. Both are posted in one balanced ledger transaction, and the legacy marketplace ledger entries are written in the same database transaction.
- Subscription expiry is enforced when building the buyer's MCP tool list. Call quotas are reserved transactionally by the existing gateway.
- Pay-as-you-go pricing is not yet enabled for buyer checkout; the endpoint explicitly rejects it instead of silently offering an unmetered or unbilled plan.
- USD and IDR wallet balances are not converted automatically. The buyer must fund the wallet in the listing's currency.

Do not advertise a listing as purchasable until its pricing model, currency, quota and developer verification are complete.


### Buyer wallet refund and dispute holds

Verified Lemon Squeezy `order_refunded`, `subscription_payment_refunded`, `dispute_created` and `dispute_resolved` webhooks create a persistent wallet spending hold for the linked Buyer and currency. The hold is serialized against paid purchases and metered MCP calls using the same customer/currency advisory lock. It remains active until an admin records an independent resolution reference and note; no webhook automatically releases it and hold release does not create a ledger refund. It is a spending-containment control only: it does not automatically claw back Seller payable or Owner payable amounts already allocated from previously spent wallet funds, and it does not currently freeze unrelated Seller/Owner payout queues. Keep Lemon Squeezy live wallet funding disabled until a separate chargeback-loss and payout-reserve policy is approved and tested. Signed events that cannot be linked to a wallet intent remain visible as unlinked manual-review exceptions and must be reconciled before enabling the rail in production. Apply migration `049_wallet_payment_exception_holds.sql` after migration 048. Apply `050_wallet_payment_exception_reviews.sql` to record audited dispositions for signed provider exceptions that cannot be linked to an internal wallet intent.
