# IO API Market

MCP-first marketing operations platform for API products.

## Current milestone

- Fastify API with security headers, bounded request size and rate limiting.
- Bearer-token protection for administrative API routes.
- PostgreSQL-backed MCP connection registry when DATABASE_URL is configured; in-memory fallback is for local UI/API development only.
- Remote MCP Streamable HTTP connection, tool discovery, connect/disconnect and deletion.
- Secret references restricted to configured `MCP_SECRET_*` environment variables; secret values never pass through the API.
- Exact outbound hostname allowlist through `MCP_ALLOWED_HOSTS`.

## Run locally

```bash
cp .env.example .env
npm install
# Set a unique ADMIN_API_TOKEN. Configure PostgreSQL and apply sql/schema.sql,
# then sql/migrations/002_mcp_registry_indexes.sql.
npm run check
npm test
npm run dev
```

## MCP API

All `/api` routes require `Authorization: Bearer <ADMIN_API_TOKEN>`.

- `GET /api/v1/mcp/connections`
- `POST /api/v1/mcp/connections`
- `POST /api/v1/mcp/connections/:id/connect`
- `POST /api/v1/mcp/connections/:id/disconnect`
- `GET /api/v1/mcp/connections/:id/tools`
- `DELETE /api/v1/mcp/connections/:id`

Example body: `{"name":"My MCP","transport":"streamable-http","endpoint":"https://mcp.example.com/mcp","secretEnv":"MCP_SECRET_MARKETING"}`. The endpoint hostname must be explicitly allowlisted. The referenced environment variable must exist on the server.

## Limitations and security

MCP registry persistence is implemented; tool invocation and per-tool permission enforcement are not yet enabled. Do not expose publicly before TLS, persistent user identity/RBAC, encrypted secret management, egress firewall/DNS rebinding controls, backups, monitoring and security tests. Host allowlisting alone is not a complete SSRF defense. External MCP output is untrusted. Publishing must require server-side approval. No system can be guaranteed vulnerability-free.


## Security baseline (work in progress)

- Target: SLSA Build Track L1 (v1.2), with provenance for each release artifact.
- Target: OWASP ASVS 5.0.0 Level 2; see `security/ASVS-5.0.0-L2.csv` for the complete L1/L2 requirement register.
- CI workflow: `.github/workflows/security-baseline.yml`.
- A passing CI run does not equal ASVS compliance. Current gaps and release conditions are documented in `security/BASELINE.md`.
