# Security baseline

This document records verification targets and known operational requirements. It does not claim compliance.

## SLSA Build Track — Level 1 (v1.2) target

- Build and release artifact creation uses the version-controlled GitHub Actions workflow.
- The workflow builds a source archive and requests a GitHub artifact build-provenance attestation.
- The workflow's `verify` and `provenance` jobs passed on main commit `9a0e3133c594ef7a3b87ef970a9ed5c3c0d3649d` in workflow run `49745489242` (2026-12-16). Verify that the attestation exists for the exact release artifact and validate it before deployment (for example, with the GitHub CLI).
- Protect workflow changes and require the workflow to pass before merge.
- Level 1 provenance does not establish a hardened build platform or guarantee that provenance is tamper-resistant. Do not claim a stronger level without checking every applicable requirement.

## OWASP ASVS 5.0.0 — Level 2 target

The register at `security/ASVS-5.0.0-L2.csv` contains the requirements marked Level 1 or Level 2 in the official OWASP ASVS v5.0.0 English flat JSON.

For each requirement:
1. Confirm applicability and document the reason for any N/A.
2. Link implementation evidence and a repeatable test or other objective evidence.
3. Record status as NOT_ASSESSED, PASS, FAIL, or NOT_APPLICABLE.
4. Do not mark PASS based only on a scanner result or this checklist.
5. Require independent security review before claiming ASVS L2 verification.

At the last repository review, all 253 requirement rows remained NOT_ASSESSED / REVIEW_REQUIRED. No independent ASVS assessment has been completed.

## Implemented application controls

- Database-backed admin users and 12-hour sessions; scrypt password hashes and SHA-256 hashes of opaque session tokens.
- RBAC roles: owner, admin, operator, viewer, with Buyer/Seller/Owner/Admin authorization paths.
- MCP permission default-deny; publish/admin always require human approval; approval review and execution are separate; requester self-review is blocked.
- Parameterized PostgreSQL queries, request schemas, request/body bounds, and rate limiting.
- Remote MCP endpoint allowlist, HTTPS requirement, redirect rejection, DNS resolution check, and rejection of non-public IP ranges.
- MCP secrets referenced through configured environment variable names, not supplied as raw API values in tool requests.
- CI syntax checks, tests, high-severity dependency audit, full migration-chain test against disposable PostgreSQL, browser smoke tests, source archive, and provenance attestation generation.
- Marketplace API import normalization and OpenAPI modernization/review flow, with runtime resilience policies and SSRF regression tests.
- Payment/payout controls for PayPal, Payoneer, USDT TRON, USDT BEP-20, and USDC Solana, including destination review and payout reconciliation safeguards. Provider eligibility and live settlement remain separately gated.

## Known gaps and release gate

- DNS lookup before connection does not pin the address used by the HTTP transport. DNS rebinding remains possible without an egress proxy/firewall that enforces approved destinations and ports. Keep `MCP_ALLOWED_HOSTS` empty until that network control is independently verified.
- No independent ASVS review; the full L1/L2 register remains NOT_ASSESSED.
- Production TLS/HSTS, managed secrets, DB least privilege, backup/restore, monitoring, log protection/retention, and deployment hardening require environment-level verification. Production startup checks do not prove external proxy, certificate, backup, or firewall configuration.
- GitHub branch protection and required status checks were observed disabled on `main`; this remains a release blocker.
- Verify each release's provenance attestation before deployment. The attestation job is restricted to pushes to `main`; pull-request CI does not receive attestation write permissions.
- Wise and Lemon Squeezy are retired and must not be represented as active payment/settlement rails. Current canonical methods are Payoneer (gated/optional), PayPal, USDT TRON, USDT BEP-20, and USDC Solana.
- Payout requests do not themselves execute provider transfers. Provider sandbox, destination ownership, eligibility, failure/return handling, independent review, and reconciliation evidence are required before live payouts.
- `/health` is liveness only. Use `/health/ready` for readiness and orchestrator health checks.
- Browser smoke tests cover page availability and theme switching; authenticated role workflows, cross-tenant IDOR, and complete payment sandbox journeys still require a dedicated staging environment and test identities.
- Do not expose production publicly until the above gaps are addressed and documented.
