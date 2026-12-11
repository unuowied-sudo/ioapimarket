# Security baseline

This repository adopts the following verification targets. A target is not a claim of compliance.

## SLSA Build Track — Level 1 (v1.2)

- Build and release artifact creation must use the version-controlled GitHub Actions workflow.
- Every produced release artifact must have provenance identifying the source revision, builder/workflow, build process and artifact digest.
- Provenance must be retained with the release and verified by consumers before deployment.
- The workflow uses GitHub artifact attestations. Confirm the attestation exists for each artifact and validate it with the GitHub CLI before promotion.
- Level 1 does not establish a hardened build platform or guarantee that provenance is tamper-resistant. Protect workflow changes and upgrade the build track before making stronger claims.

## OWASP ASVS 5.0.0 — Level 2

The verification register at `security/ASVS-5.0.0-L2.csv` is generated from the official OWASP ASVS v5.0.0 English flat JSON. It includes every requirement marked Level 1 or Level 2 in that source.

For each requirement:
1. Determine applicability and document a reason for any N/A.
2. Link the implementation and a repeatable test or other objective evidence.
3. Record status as NOT_ASSESSED, PASS, FAIL, or NOT_APPLICABLE.
4. Do not mark PASS based only on a scanner result or this checklist.
5. Require review by an independent security reviewer before claiming ASVS L2 verification.

## Release gate

CI runs syntax checks, automated tests, npm audit (high severity and above), creates a source artifact, and requests a SLSA provenance attestation. A green CI run is not proof of ASVS L2 compliance. Production promotion remains blocked until the ASVS register is reviewed, critical findings are closed, deployment controls are verified, and the artifact attestation is present and validated.

## Current known gaps

- Authentication is currently a single shared bearer token, not persistent user identity or role-based authorization.
- MCP per-tool authorization and human approval enforcement are not implemented.
- Host allowlisting is not complete SSRF protection; DNS/IP resolution controls and network egress restrictions are required.
- No independent ASVS assessment has been completed.
- Database-backed operation, backup/restore, deployment hardening and production monitoring still require environment-level verification.
