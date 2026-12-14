# Production readiness and release runbook

**Release state: BLOCKED — not deployed.** This document distinguishes code-level safeguards from controls that require access to production infrastructure or provider sandbox accounts.

## Implemented in the application

- Production startup fails closed without PostgreSQL, PostgreSQL TLS, explicit HTTPS CORS origins, a valid HTTPS public URL, and at least one active owner/admin identity.
- Reverse-proxy trust is bounded by `TRUST_PROXY_HOPS` (0–5); do not use unrestricted forwarded-header trust.
- HSTS is enabled in production; structured logger redaction covers authorization/cookies, passwords and common callback secrets.
- `/health` is liveness; `/health/ready` is readiness and returns HTTP 503 if the database is absent or unavailable.
- Database schema changes remain an explicit release operation; app startup does not run numbered migrations.
- SIGINT/SIGTERM trigger graceful Fastify shutdown.
- Browser smoke tests exercise Buyer, Seller, Owner and Admin page availability and light/dark theme switching on desktop and mobile Chromium profiles.
- Docker image runs as the unprivileged Node user and has a database readiness healthcheck.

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
- Rotate and provision all required HMAC, webhook, encryption and provider secrets through the secret manager. Never paste them into GitHub issues, chat, build arguments or image layers.

Keep `MCP_ALLOWED_HOSTS` empty until a controlled egress proxy/firewall blocks loopback, private, link-local, metadata, reserved and non-approved destinations at connection time. Application DNS checks alone do not stop DNS rebinding.

## Database release sequence

1. Provision an encrypted PostgreSQL instance with automated point-in-time recovery and a separate application role.
2. Take a pre-release backup and record its restore point.
3. Inventory the existing schema. The migration runner intentionally refuses to guess the state of a database that has tables but no migration ledger.
4. On a fresh database, run `npm run db:migrate:dry-run`, review the full output, then `npm run db:migrate`.
5. For an existing database without a ledger, do not run the migration runner until a DBA has reconciled every applied migration and established a verified baseline.
6. Run a restore drill into an isolated database and verify application-level records and ledger balances before release.
7. Do not let the application database role own the database or have superuser privileges.

## Provider and money movement gates

- Xendit hosted wallet top-ups use the native callback-token validation path. Test payment creation, callback authentication, amount/currency/reference binding, duplicate callbacks, expired sessions and ledger balancing in Xendit test mode.
- Lemon Squeezy webhooks verify signatures and persist events as `manual_review`. Payoneer Buyer receiving-account transfers and Owner payouts are manual-review flows. The receiving-account feature is disabled by default; `PAYONEER_RECEIVING_ACCOUNT_ENABLED` gates incoming Buyer top-ups and Owner settlement-account setup, while `PAYONEER_OUTGOING_PAYOUT_ENABLED` separately gates Owner USD payouts through the approved Payoneer Mass Payout program and a registered Payee ID. Only Payoneer-approved payers may send to a receiving account. No Payoneer webhook/API integration is enabled until the PT has the appropriate partner access and provider-specific signature/status documentation.
- Owner payout requests are requests, not provider transfers. Keep payouts manual until provider sandbox onboarding, destination verification, independent reviewer controls, failure/return handling and statement reconciliation have been tested end-to-end.
- Do not use production funds for tests. Do not mark settlement accounts eligible/verified based only on user-entered details.
- The separate timestamped payment HMAC adapter in PR #26 remains unmerged and is not active in this branch. Do not configure it as an active callback until its code and migration are reviewed, integrated and tested.

## Required external verification (not evidenced by repository access)

- DNS, TLS certificate chain, redirect behavior, HSTS at the public edge, and secure cookie/header behavior.
- WAF/reverse-proxy limits, trusted proxy IP/hop configuration, request timeouts, body limits, and distributed rate limiting if horizontally scaled.
- Network egress policy, including DNS rebinding-resistant destination enforcement for MCP and seller upstream calls.
- Secret-manager access policy, audit trail, rotation, backup and recovery.
- Database encryption, network ACLs, least-privilege grants, PITR, encrypted backup retention and restore drill.
- Monitoring/alerting, log redaction/retention, incident response and on-call ownership.
- ASVS 5.0.0 L1/L2 register: every applicable requirement needs evidence and independent review. No compliance claim is made by this project.
- Branch protection on `main`, required successful CI, signed release policy and provenance verification.
- Full authenticated E2E tests with buyer/seller/owner/admin identities, including cross-tenant IDOR and negative authorization tests.
- Payoneer receiving-account approval and exact IDR details, Payoneer Mass Payout program access and active payee registration for Owner USD payouts, Lemon Squeezy sandbox credentials, verified webhook fixtures, payout/settlement test cases and bank reconciliation evidence.

## Release decision checklist

Release remains **NO-GO** until:
- [ ] All CI checks pass on the exact release commit.
- [ ] Browser and authenticated API E2E tests pass.
- [ ] PR #27 and the separate HMAC payment callback change have been reviewed and integrated deliberately.
- [ ] ASVS L2 assessment is completed or all residual requirements are explicitly accepted by the accountable owner; do not claim compliance prematurely.
- [ ] Infrastructure, egress, backup/restore and monitoring evidence is recorded.
- [ ] Provider sandbox and ledger reconciliation tests pass.
- [ ] Branch protection and provenance verification are enabled.
- [ ] Owner explicitly approves merge and deployment.

No production deployment, database migration or real-money transfer is authorized by this runbook.
