# IO API Market

MCP-first marketing operations platform for API products.

## Current security foundation

- Fastify API with a restrictive Content Security Policy, security headers, bounded request size and global rate limiting; login and AI generation also have route-specific rate limits.
- PostgreSQL-backed admin identities, scrypt password hashes, hashed opaque session tokens and role-based access control.
- Persistent MCP connection registry and remote Streamable HTTP tool discovery.
- MCP endpoint hostname allowlist, HTTPS requirement for remote hosts, redirect rejection, DNS resolution checks and rejection of non-public IP ranges.
- MCP per-tool permissions default to deny. Tool execution requires an explicit permission; publish/admin actions always require a separate human approval.
- Approval requests are persisted, self-approval is blocked, execution is a separate action, and security events are written to the audit table.
- Seller-owned MCP connections support per-seller Bearer credentials encrypted at rest with AES-256-GCM; legacy `MCP_SECRET_*` references remain supported. Credential values are never returned by the API or written to logs.

## Seller AI Agent / MCP connections

Sellers can register a remote Streamable HTTP MCP endpoint from the Seller workspace. The server performs an MCP handshake and `tools/list` discovery immediately after registration, then stores the discovered tool metadata against the Seller-owned connection.

- Authentication modes currently supported: no authentication or Bearer token. OAuth-based remote MCP authorization is not implemented yet.
- Bearer tokens are encrypted with AES-256-GCM before being stored in PostgreSQL. Configure `MCP_CREDENTIALS_ENCRYPTION_KEY` as canonical base64 for exactly 32 random bytes in the deployment secret store. Keep a secure backup; rotating this key requires re-encrypting all stored credentials first.
- Each remote hostname must be explicitly added to `MCP_ALLOWED_HOSTS`. HTTPS is mandatory for remote endpoints. Private/reserved IP ranges and redirects are rejected.
- A successful connection only discovers tools. Seller tools remain private and require platform review/approval before marketplace exposure.
- Runtime sessions are process-local and must be re-established after a service restart. Persistent connection metadata and encrypted credentials remain in PostgreSQL.

## Owner PayPal and crypto payouts

Owner payouts are separate from Seller payouts and use the Owner payable ledger only.

- Direct bank-transfer payouts remain IDR.
- PayPal Business destinations use a USD owner-payable balance. PayPal email ownership is independently reviewed by an admin using an external evidence reference. The actual PayPal transfer is manual in the PayPal Business portal; the payout is recorded only after a separate admin enters the PayPal transfer reference and evidence. The PayPal Payouts API is not currently integrated.
- USDT TRC-20, Binance-Peg USDT on BEP-20 (BSC-USD), and native USDC Solana destinations require a short-lived signed-message ownership challenge. EVM and TRON signatures are recovered against the exact destination address; Solana uses Ed25519 verification.
- Crypto requests use USD minor units and exact token base units: USDT TRC-20 (6 decimals), USDT BEP-20 (18 decimals), USDC Solana (6 decimals). No FX conversion or randomized dust is applied.
- Crypto settlement verifies the outgoing token transfer against the exact recipient, treasury sender, token contract / mint, amount and network. BSC requires 15 confirmations; TRON uses the solidified transaction endpoint; Solana requires finalized commitment and the mainnet genesis hash.
- A payout must be claimed for execution by an admin different from the reviewer. Only the claim holder can reveal the destination and settle the payout. There is no automatic claim timeout; another admin can release a claim only with a recorded reason after independently checking that no transfer was sent. A different admin must settle a payout from the admin who approved it. On-chain verification runs before the database transaction is opened; the payout and destination are then re-locked and revalidated before the ledger settlement.
- Treasury signing keys are never stored in IO API Market. Treasury wallets execute transfers outside the application. The application only verifies public chain evidence and records balanced ledger entries.
- Configure BEP20_PAYOUT_TREASURY_ADDRESS, TRON_PAYOUT_TREASURY_ADDRESS, SOLANA_PAYOUT_TREASURY_OWNER, the relevant RPC URLs, and optional TRON_PRO_API_KEY in Railway Variables before enabling crypto payout settlement. The treasury addresses must be the actual source wallets used to send payouts. Missing configuration fails closed.
- The verified token contracts are pinned in the application: Binance-Peg USDT on BNB Smart Chain, official Tether USDT on TRON, and the official Circle USDC mint on Solana. Do not change them to untrusted token contracts.
- PayPal and crypto payout requests require a verified PT Perorangan owner profile and a positive USD Owner payable balance. No IDR-to-USD conversion is performed.

## Run locally

```bash
cp .env.example .env
npm install
# Configure DATABASE_URL, BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD.
# Preview and apply the numbered migration sequence on a fresh database.
npm run db:migrate:dry-run
npm run db:migrate
# Existing databases without a migration ledger must be inventoried and baselined manually after backup.
npm run check
npm test
npm run dev
```

The bootstrap owner is created only when no admin user exists. Use a unique password of at least 14 characters. Keep `.env` outside source control.

## Database migration runner

- `npm run db:migrate:dry-run` previews the base schema and pending migrations without writing to PostgreSQL.
- `npm run db:migrate` applies `sql/schema.sql` on an empty database, then applies numbered migrations in order.
- Each migration runs in its own transaction under a PostgreSQL advisory lock. The ledger stores the migration filename and SHA-256 checksum; changed historical migrations are rejected.
- The runner deliberately refuses to guess the state of an existing database that has tables but no migration ledger. Back up the database, inventory the applied SQL, and baseline it under a controlled operator-reviewed procedure before using the runner.
- The application does not auto-run migrations at startup. Production migration execution remains an explicit release operation.

## Authentication and roles

All `/api` routes except `/health` and `POST /api/v1/auth/login` require a database-backed bearer session. Login returns an opaque token; only its SHA-256 hash is stored in PostgreSQL. Sessions expire after 12 hours.

Roles are `owner`, `admin`, `operator`, and `viewer`. Viewers are read-only. MCP connection and permission management and approval review/execution are restricted to owner/admin. Operators have read-only registry visibility and may request read/draft tools when explicitly permitted; viewers cannot access MCP registry details or execute tools.

## Seller Skill packages and usage pricing

Apply migrations `025_skill_plan_pricing.sql` and `026_metered_skill_ledger_sources.sql` after migration 024.

Each API listing must have six active package options before it can pass owner/admin review: Basic, Plus and Pro, each with monthly and yearly terms. Each tier uses one currency and one charge model across both terms.

- **Per skill:** fixed monthly or yearly subscription price, with a positive included call allowance.
- **Per call:** each successful tool call is charged from the buyer wallet at the configured unit price; monthly/yearly term controls entitlement expiry.
- **Over-limit:** per-skill plans may permit additional calls at a configured per-call price, or block calls after the included quota.
- **Maximum calls:** optional hard cap applies even when paid over-limit usage is enabled.
- **Metering:** paid calls are debited from the buyer wallet and split between the seller payable and platform revenue using the configured marketplace commission. Failed upstream calls are credited back through a compensating, idempotent ledger transaction.
- **Renewal and tier changes:** a Buyer can hold one active package per API at a time. Renewal or tier changes are accepted after the current package expires; no automatic proration or duplicate active subscription is created.
- **Renewal:** terms expire monthly or yearly. Renewal is currently initiated manually by the buyer; automatic recurring wallet charging is not enabled.
- **Currency:** prices are entered in minor units (IDR uses whole rupiah; USD uses cents).

Plan settings are snapshotted into the order item and entitlement so changing a seller's future package prices does not rewrite existing buyer access. Buyers see the plan options and quota policy in API details before purchasing. The ledger source allowlist includes the metered call charge and refund transaction types.

## Buyer AI Agent / MCP client access

Buyers can create named, revocable MCP API keys from the Buyer workspace after Google sign-in. The raw key is shown once; only its SHA-256 hash is stored. The key is scoped to that buyer and exposes only currently active, paid API entitlements.

- Streamable HTTP endpoint: `POST https://<your-domain>/mcp/v1`
- Authentication: `Authorization: Bearer iom_live_...`
- Supported MCP methods include `initialize`, `ping`, `tools/list`, and `tools/call`.
- Tool calls are checked against the buyer's active purchase entitlement, remaining call quota, and per-listing rate limit.
- Every `tools/call` request must include an `Idempotency-Key` HTTP header (8–128 characters: letters, numbers, `.`, `_`, `:`, `-`). Keys are scoped to the buyer account across all of that buyer’s API keys, not to an individual credential. Reuse the same key only when retrying the exact same logical call; a different payload with the same key is rejected. Completed responses are replayed without another upstream call or charge, including after API-key rotation. Calls still processing or with an unknown upstream outcome are not replayed or re-executed automatically; callers must retain the key and contact support for reconciliation rather than retry with a new key.
- Revoke a key from Buyer workspace to immediately prevent further use.
- For Claude Desktop, the dashboard generates a client configuration using `mcp-remote`. Keep the generated API key private; anyone holding it can use the buyer's entitled tools until it expires or is revoked.
- A buyer API key does not grant access to admin, owner, seller, or unpublished listing tools.

## MCP API

- `POST /api/v1/auth/login`, `GET /api/v1/auth/me`, `POST /api/v1/auth/logout`
- `GET/POST /api/v1/mcp/connections`
- `POST /api/v1/mcp/connections/:id/connect`, `POST /disconnect`
- `GET /api/v1/mcp/connections/:id/tools`
- `GET/PUT /api/v1/mcp/connections/:id/permissions/:toolName`
- `POST /api/v1/mcp/connections/:id/tools/:toolName/call`
- `GET /api/v1/mcp/approvals`, `POST /api/v1/mcp/approvals/:id/review`, `POST /api/v1/mcp/approvals/:id/execute`

A tool with no configured permission is denied. Publish/admin permission always queues an approval; approving and executing are separate operations. The requester cannot review their own request.

## Security limitations and production gate

This is a security baseline, not a claim of OWASP ASVS compliance or a guarantee that the system is vulnerability-free.


- Login is rate-limited to 5 attempts per 15 minutes per client IP; AI draft generation is limited to 10 requests per 10 minutes per authenticated user. Configure `TRUST_PROXY=true` only behind a trusted reverse proxy that overwrites forwarded client-IP headers.
- The dashboard script is served as a same-origin external asset so the CSP can block inline JavaScript. Inline styles remain allowed for the current static stylesheet.

- DNS resolution checks are defense in depth. The HTTP transport performs its own resolution, so DNS rebinding is still possible unless production egress is pinned/filtered by a controlled proxy or firewall. Restrict outbound traffic to approved destinations and ports.
- Login is rate-limited to 5 attempts per 15 minutes per client IP; AI draft generation is limited to 10 requests per 10 minutes per authenticated user. Configure `TRUST_PROXY=true` only behind a trusted reverse proxy that overwrites forwarded client-IP headers.
- The dashboard script is served as a same-origin external asset so the CSP can block inline JavaScript. Inline styles remain allowed for the current static stylesheet.
- The ASVS 5.0.0 L1/L2 register is in `security/ASVS-5.0.0-L2.csv`; every requirement remains NOT_ASSESSED until an owner records applicability, implementation evidence and repeatable test evidence. Independent review is required before claiming L2 verification.
- Production still requires TLS termination/HSTS verification, managed secret storage, least-privilege database credentials, encrypted backups and a tested restore, monitoring/alerting, log retention/protection, deployment hardening and an independent security assessment.
- Configure protected branches and require the security workflow to pass before merge. The repository's branch protection must be enabled in GitHub settings.
- Verify the GitHub artifact attestation for every release artifact before deployment. A successful workflow is not, by itself, proof of ASVS compliance.

## Production readiness

See [`docs/PRODUCTION-READINESS.md`](docs/PRODUCTION-READINESS.md) for production environment requirements, database release sequencing, provider boundaries and the explicit NO-GO checklist. Production startup requires PostgreSQL TLS, HTTPS CORS origins, a valid HTTPS public URL and an active owner/admin account.

## CI

The workflow at `.github/workflows/security-baseline.yml` runs syntax checks, unit tests, Chromium desktop/mobile portal smoke tests and `npm audit --audit-level=high`. Build provenance is generated only after a successful push to `main`; pull-request jobs do not receive attestation write permissions.


## Campaign management (first feature module)

Apply `sql/migrations/005_campaign_management.sql` after the existing security migrations.

- `GET/POST /api/v1/campaigns`, `GET /api/v1/campaigns/:id`, `PATCH /api/v1/campaigns/:id`
- `POST /api/v1/campaigns/:id/submit` moves a draft to the review queue only when its channel has a confirmed authorization record.
- `POST /api/v1/campaigns/:id/review` allows a different owner/admin to approve or reject a submitted campaign.
- `GET/POST /api/v1/marketing/channels` manages channel authorization. Marking a channel authorized is an explicit admin attestation and is audited; it is not an automatic Telegram API check.
- Public publishing is intentionally not implemented in this module. The existing Telegram bot remains a separate integration target and should be connected through the MCP permission/approval layer.


## AI Content Studio and Community Research

Apply `sql/migrations/006_ai_content_community_research.sql` after migration 005. Configure `OPENAI_API_KEY` server-side for content generation.

- `POST /api/v1/content/generate`, `GET /api/v1/content/drafts`, `POST /api/v1/content/drafts/:id/apply`.
- `GET/POST /api/v1/research/communities`, `PATCH /api/v1/research/communities/:id/status`.
- Generated copy is saved as a draft; it never publishes. Unsupported claims are omitted and flagged for verification.
- Community fit is a transparent heuristic using topic relevance, estimated audience, engagement, language and region. Candidate data is manually supplied; the module does not scrape communities or send unsolicited messages.


## Campaign Performance Analytics

Apply `sql/migrations/007_campaign_analytics.sql` after migration 006.

- `GET /api/v1/analytics/summary` returns a rolling 30-day summary grouped by currency.
- `GET /api/v1/campaigns/:id/metrics` lists daily performance records.
- `POST /api/v1/campaigns/:id/metrics` inserts or updates a campaign/day/source metric record.
- Metrics include impressions, clicks, reactions, comments, leads, conversions, spend and revenue. CTR, lead rate, conversion rate and ROI are calculated from the recorded values.
- The campaign creator or an owner/admin may record metrics. Updates are audited.
- Source labels identify where an operator says the numbers came from; they do not prove an API connection. Until a platform connector is implemented, metrics are operator-entered and must be treated as unverified.


## Existing Telegram Bot Bridge

Apply `sql/migrations/008_telegram_bridge_events.sql` after migration 007. Set `TELEGRAM_BRIDGE_SECRET` to a random secret of at least 32 characters in both the platform and the existing Telegram bot environment. Do not reuse the Telegram Bot API token as this secret.

The platform exposes `POST /api/v1/integrations/telegram/events` for signed metric events only. It does not create a second Telegram bot, send messages, or publish campaigns.

Headers:
- `x-ioapimarket-timestamp`: Unix timestamp in seconds (maximum age 5 minutes).
- `x-ioapimarket-signature`: lowercase hex HMAC-SHA256 of `timestamp + "." + canonicalJson(payload)`.

Canonical JSON recursively sorts object keys lexicographically and preserves array order. Example sender-side Node.js signing:

```js
import { createHmac } from 'node:crypto';
const canonical = value => value === null || typeof value !== 'object'
  ? JSON.stringify(value)
  : Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']'
  : '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
const timestamp = Math.floor(Date.now() / 1000);
const signature = createHmac('sha256', process.env.TELEGRAM_BRIDGE_SECRET)
  .update(timestamp + '.' + canonical(payload)).digest('hex');
```

Supported event: `campaign_metric` with `eventId`, `campaignId`, `metricDate`, and a `metrics` object. Event IDs are idempotent; replayed IDs are acknowledged without reapplying metrics. Signatures expire after five minutes. Use a cryptographically random shared secret and rotate it if exposed.


## Approved Telegram Campaign Dispatch

Apply `sql/migrations/009_telegram_campaign_dispatch.sql` after migration 008. The existing Telegram bot can now act as the publishing worker; IO API Market does not send Telegram messages itself.

1. An admin approves a campaign. The campaign must target Telegram and its channel must have a confirmed `bot_admin` or `partner_authorized` permission.
2. The bot signs a `POST /api/v1/integrations/telegram/campaigns/claim` request using the same HMAC headers described above. Body: `{ requestId, workerId, limit }`. Use a fresh request ID for each poll; retrying the same request ID returns the same claim response.
3. The response contains only eligible approved campaigns, with `campaignId`, `channelId`, `content`, and a short-lived `claimToken`.
4. The bot publishes using its own Telegram Bot API token, then signs a `POST /api/v1/integrations/telegram/campaigns/result` callback. Report `outcome: "published"` with Telegram's message ID and HTTPS URL, or `outcome: "failed"` with a short error.
5. The platform validates the claim token and changes the campaign status to published or failed. Admins can requeue eligible failures with `POST /api/v1/campaigns/:id/requeue`.

Claims have a five-minute lease. Claim tokens are derived from the shared secret and request ID, while only their hashes are stored with the campaign. Claim/result event IDs are idempotent; reusing an ID with a different payload is rejected. The bot should persist its own send state and avoid repeating a Telegram send if it already received a successful Telegram response but has not yet received the platform callback: external delivery and callback cannot be made exactly-once as a single transaction.

The bridge only dispatches approved campaigns to explicitly authorized channels. The bot remains responsible for Telegram API delivery, retries and its own token security.


## MCP Skills Hub

The dashboard now exposes the existing MCP connection and permission APIs. Owners/admins can register allowlisted Streamable HTTP servers, connect and discover tools, set per-tool permission classes, and review/execute approvals. Operators can request tool execution where their role and configured permission allow it. Viewers remain read-only. Tool calls are always routed through the backend permission and approval checks; the dashboard never connects to MCP servers directly. Store credentials as server-side `MCP_SECRET_*` environment variables and configure the endpoint hostname in `MCP_ALLOWED_HOSTS`.

## Publisher Portal foundation

The Publisher Portal data model and API review helper are documented in [`docs/PUBLISHER-PORTAL.md`](docs/PUBLISHER-PORTAL.md). Migration `010_publisher_marketplace_foundation.sql` adds developer onboarding, payout destination records, API listings, pricing models, sandbox examples, review evidence, an append-only financial ledger and payout requests. It does not yet execute provider payments or expose the complete Publisher Portal API/UI.

Run the listing review unit tests with `npm test`. Static review can return PASS only when the required manual evidence (SSRF/egress, TLS, upstream authentication and health check) is explicitly recorded; a conditional or failed listing must not be published.

## Storefront discovery

Public browse endpoints expose approved APIs, categories, search, popularity and listing reviews. See [`docs/PUBLISHER-PORTAL.md`](docs/PUBLISHER-PORTAL.md) for endpoint contracts and the important note that popularity depends on gateway usage ingestion and buyer review eligibility needs dedicated customer identity plus verified purchases.

Migrations `011_storefront_discovery_reviews.sql` and `012_purchase_entitlement_integrity.sql` add marketplace customer accounts, verified-purchase review entitlements, signed API gateway usage metering, database-enforced entitlement integrity and refund revocation. Configure `MARKETPLACE_METERING_SECRET` on the platform and trusted gateway before sending usage events. See `docs/PUBLISHER-PORTAL.md` for the signature contract and payment-verification boundary.

Migration `013_buyer_seller_mcp_gateway.sql` enables buyer API keys, a marketplace MCP endpoint, seller REST/OpenAPI onboarding and Remote MCP registration. Configure `MARKETPLACE_UPSTREAM_ALLOWED_HOSTS` and `MCP_ALLOWED_HOSTS`; see `docs/PUBLISHER-PORTAL.md` for client setup and security limits.

Migration `014_billing_wallet_owner_payout.sql` adds the double-entry ledger and owner personal-bank payout workflow. Configure `MARKETPLACE_PAYOUT_ENCRYPTION_KEY`; see `docs/PUBLISHER-PORTAL.md` for owner onboarding and withdrawal steps.

Migration `015_xendit_wallet_topups.sql` is retained only for historical payment-intent compatibility. Xendit is not an enabled payment method; new buyer payments must use the canonical payment ecosystem.

Migration `016_pt_perorangan_merchant_identity.sql` adds PT merchant identity. Migration `017_owner_settlement_providers.sql` adds provider settlement reconciliation. Apply after `015_xendit_wallet_topups.sql` and in numeric order. See `docs/PUBLISHER-PORTAL.md`.

Migration `018_alternative_wallet_payment_rails.sql` adds separate PayPal, USDT BEP-20 and USDC Solana wallet payment intents. Configure provider credentials and treasury addresses in a secret manager; see `docs/PUBLISHER-PORTAL.md`. Migrations `046_add_lemon_squeezy_buyer_topups.sql` and `047_provider_specific_wallet_clearing.sql` add signed Lemon Squeezy Buyer checkout and provider-isolated clearing balances. Migration `048_provider_fee_expense_account.sql` adds the provider fee expense account used to reconcile net settlements without inventing revenue. Migration `049_retire_xendit_and_wise.sql` expires pending retired-provider intents, disables retired payout destinations and blocks new Xendit/Wise provider references while preserving historical financial records. Migration `050_wallet_payment_exception_holds.sql` adds durable Buyer spending holds for signed Lemon Squeezy refund/dispute exceptions. Migration `051_wallet_payment_exception_reviews.sql` records audited dispositions for signed refund/dispute events that cannot be linked to an internal wallet intent. Migration `052_payout_reconciliation_hold.sql` adds a non-executable hold state for payouts with uncertain external transfer outcomes. Migration `053_global_payout_provider_reference_uniqueness.sql` prevents reuse of normalized provider transfer references across Owner and Seller payouts. Migration `054_replace_wise_with_payoneer.sql` adds gated Payoneer Buyer/Owner rails, retires pending Wise requests, and holds Wise payouts with uncertain external outcomes. Migration `057_polar_provider_clearing.sql` registers Polar as an isolated provider clearing account. Migration `058_enable_polar_buyer_webhooks.sql` enables Polar payment intents and durable webhook inbox events while preserving Payoneer webhook compatibility; signed `order.paid` events now trigger an authenticated `GET /v1/orders/{id}` check against the stored Buyer intent and persist a verified order reference; wallet credit and seller allocation remain in manual review pending the ledger/refund/dispute controls. Migration `059_polar_owner_settlement_accounts.sql` adds Polar as a distinct, gated Owner supplier-settlement account and payout record rail. Migration `060_polar_checkout_idempotency.sql` adds Buyer-scoped Polar checkout idempotency so retries reuse the same intent and uncertain provider outcomes enter reconciliation instead of creating duplicate sessions. Migration `061_polar_paid_order_verification.sql` stores the authoritative Polar paid-order reference after API verification while keeping the wallet intent in manual review; it does not credit balances automatically. Migration `062_polar_marketplace_purchase_intents.sql` adds idempotent Polar checkout intents for paid USD monthly/annual per-skill subscriptions; verified orders remain in manual review and do not activate entitlements or post ledger credits automatically.

Migration `019_api_purchase_checkout.sql` adds idempotent API purchase orders, pricing snapshots and subscription entitlement expiry. Configure `MARKETPLACE_COMMISSION_BPS`; see `docs/PUBLISHER-PORTAL.md`.


## Payoneer integration

Payoneer integration preparation and activation gates: `docs/PAYONEER-INTEGRATION-PLAN.md`. Buyer IDR receiving-account transfers and Owner USD Mass Payout destinations are implemented as disabled-by-default manual workflows; no Payoneer API submission, webhook processing, or automatic credit/payout execution is enabled. Seller payouts remain Indonesian IDR bank transfer only.
