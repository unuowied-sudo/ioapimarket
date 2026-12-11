# Security baseline

This document records verification targets and known operational requirements. It does not claim compliance.

## SLSA Build Track — Level 1 (v1.2) target

- Build and release artifact creation uses the version-controlled GitHub Actions workflow.
- The workflow builds a source archive and requests a GitHub artifact build-provenance attestation.
- Verify that an attestation exists for each release artifact and validate it before deployment (for example, with the GitHub CLI).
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

All register rows currently remain NOT_ASSESSED / REVIEW_REQUIRED. No independent ASVS assessment has been completed.

## Implemented application controls

- Database-backed admin users and 12-hour sessions; scrypt password hashes and SHA-256 hashes of opaque session tokens.
- RBAC roles: owner, admin, operator, viewer.
- MCP permission default-deny; publish/admin always require human approval; approval review and execution are separate; requester self-review is blocked.
- Parameterized PostgreSQL queries, request schemas, request/body bounds and rate limiting.
- Remote MCP endpoint allowlist, HTTPS requirement, redirect rejection, DNS resolution check and rejection of non-public IP ranges.
- MCP secrets referenced through configured environment variable names, not supplied as raw API values in tool requests.
- CI syntax checks, tests, high-severity dependency audit, source archive and provenance attestation generation.

## Known gaps and release gate

- DNS lookup before connection does not pin the address used by the HTTP transport. DNS rebinding remains possible without an egress proxy/firewall that enforces approved destinations and ports.
- No independent ASVS review; the full L1/L2 register remains NOT_ASSESSED.
- Production TLS/HSTS, managed secrets, DB least privilege, backup/restore, monitoring, log protection/retention and deployment hardening require environment-level verification.
- Branch protection and required status checks must be enabled in GitHub repository settings.
- Verify each release's provenance attestation before deployment.
- Do not expose production publicly until the above gaps are addressed and documented.
