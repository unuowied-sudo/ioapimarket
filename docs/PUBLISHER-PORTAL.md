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

This stage creates the customer identity, entitlement and usage event foundations. A real checkout/payment webhook integration, email verification, customer session revocation endpoint, order management UI, and automated refund reconciliation remain required before opening paid buyer accounts to the public. Migration 012 adds database triggers that only allow entitlements to be granted against a paid order item belonging to the same customer and API listing, and automatically revoke active entitlements when an order is refunded, failed or cancelled. The schema alone does not prove a payment was collected.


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
