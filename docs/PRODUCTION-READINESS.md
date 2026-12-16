# Production readiness and release runbook

**Release state: BLOCKED — not deployed.** This runbook separates verified repository evidence from controls that require production infrastructure, provider accounts, or independent review.

## Verified repository state

- Release candidate: `main` at `9a0e3133c594ef7a3b87ef970a9ed5c3c0d3649d` (2026-12-16).
- PR #27 and PR #47 are merged. The API catalog importer, OpenAPI modernization workflow, and five-method payment/payout changes are part of the current mainline.
- The Security baseline and SLSA provenance workflow completed successfully for this exact main commit in workflow run `49745489242`; both `verify` and `provenance` jobs passed. Verify the attestation again for the exact release artifact before any deployment.
- The migration chain through `063_payout_provider_fee_acknowledgment.sql` is exercised by CI against disposable PostgreSQL. This is not evidence that a production database has been backed up, migrated, or restored.
- No production deployment, production migration, or real-money transfer has been performed or authorized by this runbook.

## Implemented application safeguards

- Production startup fails closed without PostgreSQL, PostgreSQL TLS, explicit HTTPS CORS origins, a valid HTTPS public URL, and at least one active owner/admin identity.
- Reverse-proxy trust is bounded by `TRUST_PROXY_HOPS` (0–5); do not use unrestricted forwarded-header trust.
- HSTS is enabled in production; structured logger redaction covers authorization/cookies, passwords, and common callback secrets.
- `/health` is liveness; `/health/ready` is readiness and returns HTTP 503 if the database is absent or unavailable.
- Database schema changes remain an explicit release operation; app startup does not run numbered migrations.
- SIGINT/SIGTERM trigger graceful Fastify shutdown.
- Browser smoke tests exercise Buyer, Seller, Owner, and Admin page availability and light/dark theme switching on desktop and mobile Chromium profiles.
- Docker image runs as the unprivileged Node user and has a database readiness healthcheck.
- API catalog imports are normalized and ownership-claim gated. OpenAPI imports pass through the modernization/review workflow and runtime resilience/SSRF controls; imported APIs must not be published merely because an upstream spec was fetched.
- Payment and payout code includes role checks, destination review, provider-reference validation, idempotency/reconciliation controls, retained-funds holds, and independent review paths. These code safeguards do not establish provider eligibility or production settlement readiness.

## Canonical payment rails

The active product payment/payout ecosystem is limited to:
- Payoneer (optional; program and receiving-account eligibility must be approved before enabling applicable flows).
- PayPal.
- USDT on TRON.
- USDT on BNB Smart Chain (BEP-20).
- USDC on Solana.

Wise and the retired hosted-checkout provider are retired and must not be reintroduced as active methods. Do not add Xendit or substitute another provider without an explicit product decision. Payoneer Mass Payout remains gated on provider program approval. Owner Payoneer withdrawals use a personal recipient where supported; Owner PayPal withdrawals remain on the business-account path. Seller and Buyer PayPal/crypto use is subject to the applicable destination verification and settlement controls.

Payout requests are not provider transfers. Keep payouts manual until provider sandbox onboarding, destination verification, independent reviewer controls, failure/return handling, and statement reconciliation have been tested end-to-end. Never use production funds for tests.

## Environment configuration

Use a secret manager, not a committed `.env` file. Minimum production settings:
- `NODE_ENV=production`
- `HOST=0.0.0.0`, `PORT=3000`
- `DATABASE_URL` for a dedicated least-privilege PostgreSQL role
- `DATABASE_SSL=true` with certificate validation enabled
- `CORS_ORIGINS=https://<exact-production-origin>` (comma-separated exact HTTPS origins)
- `APP_PUBLIC_URL=https://<production-origin>`
- `TRUST_PROXY_HOPS=1` only when exactly one trusted reverse proxy is in front and it overwrites incoming forwarded headers; otherwise use 0
- A previously provisioned active owner/admin account. Bootstrap credentials must not be retained after one-time account creation.
- Rotate and provision all required HMAC, webhook, encryption, and provider secrets through the secret manager. Never paste them into GitHub issues, chat, build arguments, or image layers.

Keep `MCP_ALLOWED_HOSTS` empty until a controlled egress proxy/firewall blocks loopback, private, link-local, metadata, reserved, and non-approved destinations at connection time. Application DNS checks alone do not stop DNS rebinding.

## Database release sequence

1. Provision an encrypted PostgreSQL instance with automated point-in-time recovery and a separate application role.
2. Take a pre-release backup and record its restore point.
3. Inventory the existing schema. The migration runner intentionally refuses to guess the state of a database that has tables but no migration ledger.
4. On a fresh database, run `npm run db:migrate:dry-run`, review the full output, then `npm run db:migrate`.
5. For an existing database without a ledger, do not run the migration runner until a DBA has reconciled every applied migration and established a verified baseline.
6. Run a restore drill into an isolated database and verify application-level records and ledger balances before release.
7. Do not let the application database role own the database or have superuser privileges.

## Required external verification

These items are not evidenced by repository CI and remain release blockers:
- DNS, TLS certificate chain, redirect behavior, HSTS at the public edge, and secure cookie/header behavior.
- WAF/reverse-proxy limits, trusted proxy IP/hop configuration, request timeouts, body limits, and distributed rate limiting if horizontally scaled.
- Network egress policy, including DNS-rebinding-resistant destination enforcement for MCP and seller upstream calls.
- Secret-manager access policy, audit trail, rotation, backup, and recovery.
- Database encryption, network ACLs, least-privilege grants, PITR, encrypted backup retention, and a successful restore drill.
- Monitoring/alerting, log redaction/retention, incident response, and on-call ownership.
- OWASP ASVS 5.0.0 L1/L2 assessment: every applicable requirement needs evidence and independent review. The current register remains NOT_ASSESSED / REVIEW_REQUIRED; no compliance claim is made.
- GitHub branch protection and required successful status checks on `main`. The branch was observed unprotected at the time of this review.
- Full authenticated E2E tests with Buyer/Seller/Owner/Admin identities, including cross-tenant IDOR and negative authorization tests. Existing role-matrix/unit and browser smoke tests are not a substitute.
- Payoneer program eligibility, approved receiving-account payer rules, Mass Payout access, Indonesia withdrawal eligibility, PayPal account/recipient rules, crypto network confirmations, and bank/on-chain reconciliation evidence must be independently verified before enabling the relevant live feature.
- Provider sandbox journeys for every enabled rail, including duplicate callbacks, timeouts, reversals, under/over-payments, wrong-network deposits, and reconciliation of ledger balances.

## Separate legacy callback work

The historical timestamped HMAC payment callback adapter associated with PR #26 is not part of the merged release candidate. Do not enable or configure it as an active callback unless it is separately re-evaluated against the canonical rails, reviewed, integrated deliberately, and tested. It is not a prerequisite to claim PR #27 is merged.

## Release decision checklist

Release remains **NO-GO** until all applicable items below have objective evidence:
- [ ] CI checks pass on the exact release commit and its provenance attestation is verified.
- [ ] Authenticated API and browser E2E tests pass, including cross-tenant IDOR and negative authorization.
- [ ] ASVS L1/L2 assessment is completed, or residual requirements are explicitly accepted by the accountable owner; do not claim compliance prematurely.
- [ ] Infrastructure, egress, backup/restore, monitoring, and incident-response evidence is recorded.
- [ ] Provider sandbox and ledger reconciliation tests pass for each enabled rail.
- [ ] Branch protection and required checks are enabled and verified.
- [ ] Accountable owner explicitly approves deployment and any live money movement.

No production deployment, database migration, or real-money transfer is authorized by this runbook.
