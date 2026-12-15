# Polar Native Billing Architecture

Status: implementation contract for the Polar rail. This document does not activate production billing, create Polar catalog objects, or change the other payment providers.

## Provider boundary

Polar is one independent payment rail in IO API Market. PayPal, USDT TRON (TRC-20), USDT BEP-20, and USDC Solana remain independent parallel rails with their own checkout/verification, webhook or chain confirmation, clearing account, fees, reconciliation, and payout rules. Lemon Squeezy and Payoneer remain optional and gated. No provider may depend on Polar availability.

All providers may feed the shared internal accounting layer, but provider-specific source records and clearing balances must remain isolated. Never treat a Polar balance as a PayPal balance, crypto treasury balance, Seller payable, or Owner payable.

## Use Polar as Polar intends

Polar is the Merchant of Record for transactions that actually pass through Polar. IO API Market remains responsible for delivering the purchased API/skill and enforcing product access. Buyer-facing checkout must use Polar-hosted checkout and Polar catalog products/prices; do not model recurring plans as repeated wallet top-ups or create arbitrary local recurring charges outside Polar.

Use the matching Polar capability for each commercial model:

- One-time API/skill purchase: Polar product with a one-time price and hosted checkout.
- Basic / Plus / Pro subscriptions: Polar product prices with monthly or yearly recurrence. Preserve the exact Polar product, price, and subscription identifiers locally.
- Per-call or usage-based pricing: record successful billable usage as immutable events and ingest those events into Polar using the Buyer external customer ID. Do not send failed, rejected, or refunded calls as billable events.
- Included quota / prepaid credits: use Polar credits and meters where they match the product contract. Keep local authorization checks authoritative for immediate request gating; reconcile local usage and Polar meter state.
- Overage: only charge over-limit usage where the Buyer explicitly accepted the applicable pricing and the Polar meter/price configuration supports it. Never silently turn a hard quota into a paid overage.
- Customer self-service: prefer Polar customer state / customer portal capabilities for Polar subscriptions, invoices, and cancellation where available. Mirror verified state locally for API authorization.

Catalog changes must be reviewed and versioned before publishing. Existing subscribers must retain their agreed catalog version unless a deliberate migration is approved. Use Polar's Products API (`GET /v1/products/`, `POST /v1/products/`) as the provider catalog source of truth. New products are created as `draft`; never auto-publish. Pin each local immutable catalog version to the Polar product UUID and exact price UUID/amount/currency/recurrence. Do not mutate an existing price used by active subscribers; create a new version instead. Product creation requires a PostgreSQL advisory lock keyed by catalog key and a complete duplicate scan before the provider POST. If the provider response is uncertain, stop and reconcile by `iom_catalog_key` before retrying; do not blindly POST again. The current fixed-price catalog helper intentionally supports one fixed USD price per version; metered/seat-based prices are a separate future implementation.

## Required Polar access-token scopes

Grant only the scopes required by enabled features. The current customer synchronization and portal work requires `customers:read`, `customers:write`, and `customer_sessions:write`; catalog listing/creation requires `products:read` and `products:write`; checkout requires `checkouts:write`; authoritative order verification requires `orders:read`; authoritative subscription lookup requires `subscriptions:read`. Do not request unrelated administrative scopes. Keep production credentials separate from sandbox credentials and never expose the access token to browser code.

## Event and entitlement flow

1. Create or resolve the Polar customer using the stable internal Buyer UUID as external customer ID. Do not use email as the external ID. Existing customer email mismatches and deleted Polar customers stop checkout for manual reconciliation; a concurrent create conflict is resolved by re-fetching the same external ID.
2. Customer billing self-service uses a short-lived Polar customer session created server-side for the matched Polar customer. The browser receives only the trusted Polar portal URL; it never receives the organization access token or raw session token.
3. Create checkout against the intended Polar product/price; store the local intent before calling Polar.
4. Require a Buyer-scoped idempotency key. A retry must reuse the same local intent and must never create a second checkout while the first outcome is uncertain.
5. Verify webhook signatures against the exact raw request body, enforce timestamp tolerance, and persist delivery IDs with payload-hash conflict detection.
6. Treat webhooks as notifications, not sufficient financial proof. Retrieve the authoritative Polar resource when required and match Buyer, product, price, currency, checkout/order, amount, and local intent.
7. For subscription lifecycle events, retrieve the authoritative subscription using `GET /v1/subscriptions/{id}` and match internal Buyer UUID, Polar customer, product, exact price UUID/amount, currency, recurrence, and billing period. Record event ID plus payload hash and reject conflicting replays. Apply subscription snapshot updates idempotently and only when the provider event timestamp is newer. Handle active, trialing, past_due, paused, canceled, unpaid, trial_ended, revoked, refunded, and disputed states explicitly.
8. Keep unknown or conflicting outcomes in manual review. Never credit a Buyer wallet, Seller payable, or Owner payable merely because a browser returned to a success URL.

## Financial accounting

- Keep Polar provider clearing separate from every other provider clearing account.
- Record the gross transaction, Polar fees, taxes withheld/remitted by Polar, refunds, disputes, and net supplier settlement as distinct source facts. Do not infer net settlement from the checkout amount.
- Polar's supplier payouts are requested/initiated through Polar's own payout workflow and are manual; they are not a generic Owner bank withdrawal and must not be modeled as an arbitrary payout destination.
- Seller earnings and Owner revenue allocations are internal obligations only after the applicable commercial and settlement policy has been verified. Do not confuse Polar's supplier payout to IO API Market with a payout from IO API Market to a Seller.
- Reconcile Polar's USD settlement statements and payout references before clearing the receivable. Fees must post to a fee-expense account, not be silently deducted from Buyer credit or counted as platform revenue.
- Refunds and disputes create durable exception records/holds and must prevent further credit or payout until reconciled. A refund/dispute event must never be silently ignored.

## Release gates

Do not enable live billing or production settlement until all are true:

- Polar organization, product catalog, prices, meters, credits, webhook endpoint, and payout account are verified in the Polar dashboard/API.
- Sandbox checkout and webhook tests pass for one-time, monthly, yearly, usage, refund, and dispute cases.
- Full migration chain and rollback/forward-recovery procedure are tested.
- Unit, integration, browser, security, and CI checks pass.
- Reconciliation proves gross-to-net amounts, fee accounting, refunds, disputes, and manual payout references.
- Provider isolation tests prove that Polar outages or malformed events do not affect PayPal or any crypto rail.

## Current implementation boundary

The existing Polar foundation covers a custom-price Buyer wallet checkout, signed webhook inbox, authoritative paid-order lookup, Buyer-scoped idempotency, and a gated Owner Polar settlement-account record. A separate marketplace checkout route now requires an explicit listing plan and resolves only an active, public immutable Polar catalog version mapped to that exact USD per-skill plan. It uses the catalog's fixed Polar product and price IDs (without sending a custom amount override), pins the catalog version and exact price into the Buyer purchase intent, and keeps verified paid orders in manual review without granting entitlements or posting ledger entries. Verified orders intentionally remain in manual review. This is a safe foundation, not completion of Polar-native subscriptions, meters, usage ingestion, credits, customer portal, refunds/disputes, or automated ledger allocation.

The next implementation stage must build those native Polar capabilities as separate, testable workstreams. Catalog helper primitives validate USD fixed-price products, monthly/yearly recurrence, immutable catalog keys, draft-only visibility, and capture the exact Polar price UUID. Product publication is an explicit admin-confirmed action: the server locks the local draft, verifies the exact Polar product/price/amount/recurrence, publishes the product through Polar's Products API, then activates the immutable local version with an audit event. Provider timeouts are reconciled by re-reading the same product; uncertain outcomes remain pending review and never create a replacement product. Migration 062 adds immutable Polar catalog-version mappings, authoritative subscription snapshots, and an idempotent subscription-event inbox. Migration 063 adds durable, Buyer-scoped Polar marketplace purchase intents with immutable pricing snapshots and manual-review-only paid-order verification. Migration 065 binds catalog versions to exact listing/plan IDs, validates USD per-skill price/tier/interval equality against the plan at insert time, prevents more than one active Polar catalog version per plan, and pins each marketplace purchase intent to its catalog version. Checkout revalidates the plan's current terms; if a Seller changes the plan price or interval, the old catalog version cannot be used until a new version is reviewed and published. Subscription lifecycle webhooks now retrieve the authoritative subscription and persist only when Buyer identity, Polar customer, product, exact fixed price, USD amount, recurrence and billing period match the immutable catalog version. Out-of-order snapshots are not allowed to overwrite newer state; event ID/payload conflicts are rejected; conflicting active subscriptions go to manual review. This persistence does not itself grant entitlements or post ledger entries. Admin-controlled catalog activation/publish, entitlement enforcement, and financial reconciliation remain release gates. It must not replace or merge the parallel payment rails.


## Polar catalog publication API reference

- Product retrieval and publication use Polar's official Products API. The explicit admin publish action uses `PATCH /v1/products/{id}` with `visibility: public` and the existing price ID preserved in the update payload. Required scope: `products:write`.
- Official API reference: https://polar.sh/docs/api-reference/2026-10/products/update-product

## Native usage metering design (not yet enabled for production)

Polar usage billing is a separate native workstream from fixed-price per-skill subscriptions:

- Metered usage is represented by immutable usage events ingested through `POST /v1/events/ingest` with the least-privilege `events:write` scope. Events use the stable internal Buyer UUID as `external_customer_id` and the immutable local usage UUID as `external_id`; Polar's ingestion response must acknowledge exactly one inserted or duplicate event before the local outbox can be marked delivered.
- The canonical event name is `ioapimarket.api_call.completed`. Only confirmed billable successful calls may emit this event. Failed calls, unknown upstream outcomes, admin-reconciled failures, free/included calls, and refunded calls must not be emitted as billable usage.
- Meter filters and aggregation define the billable unit. A count meter is the intended first model for one API call = one unit. Metered product prices are attached to recurring products; they are not a custom checkout amount and do not replace the fixed per-skill subscription price.
- A local durable outbox must be committed with the successful call record before attempting Polar ingestion. Retries must reuse the same `external_id`; ambiguous network outcomes remain pending and are retried with the same ID. Do not issue a new event ID on retry.
- The local API gateway remains authoritative for hard quotas, included calls, over-limit policy and service access. Polar meters aggregate and bill usage but do not block API execution at a quota boundary. Overage policy must be checked before execution and surfaced to the Buyer; no hidden unlimited usage.
- A usage event is eligible only when an active Polar subscription is bound to the exact listing, plan and immutable catalog version. Do not meter PayPal, TRON, BEP-20, Solana, Lemon Squeezy or Payoneer activity through Polar.
- Per-call metered prices, meter creation, product attachment, customer meter reads, local outbox delivery worker, quota/overage enforcement, refund/dispute reversals and reconciliation are not yet enabled. The helper currently validates and submits one event only; it is not wired into API execution and must not be described as live billing.

Official API references:
- Event ingestion: https://polar.sh/docs/api-reference/2026-10/events/ingest-events
- Meter creation: https://polar.sh/docs/api-reference/2026-10/meters/create-meter
- Product creation and metered price support: https://polar.sh/docs/api-reference/2026-10/products/create-product
