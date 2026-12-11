# IO API Market

MCP-first marketing operations platform for API products.

## Current milestone

- Fastify API with security headers, bounded request sizes and rate limiting.
- Bearer-token protection for administrative API routes.
- PostgreSQL schema foundation for users, MCP connections, tool permissions, campaigns, approvals and audit events.
- Remote MCP Streamable HTTP client with explicit hostname allowlisting.
- MCP connection registration, connect/disconnect and tool discovery endpoints.
- MCP credentials are referenced by environment-variable name; secret values are never accepted through the registry API or returned to clients.
- Initial dark admin dashboard shell.

## Requirements

- Node.js 20+
- PostgreSQL 15+ (schema is supplied; database persistence is the next milestone)

## Run locally

```bash
cp .env.example .env
# Set a unique ADMIN_API_TOKEN and MCP_ALLOWED_HOSTS before use.
npm install
npm run check
npm test
npm run dev
```

Open http://localhost:3000.

## API

All /api routes require `Authorization: Bearer <ADMIN_API_TOKEN>`.

- `GET /health`
- `GET /api/v1/overview`
- `GET /api/v1/mcp/connections`
- `POST /api/v1/mcp/connections`
- `POST /api/v1/mcp/connections/:id/connect`
- `POST /api/v1/mcp/connections/:id/disconnect`
- `GET /api/v1/mcp/connections/:id/tools`

Example connection request:

```json
{
  "name": "My Marketing MCP",
  "transport": "streamable-http",
  "endpoint": "https://mcp.example.com/mcp",
  "secretEnv": "MY_MARKETING_MCP_TOKEN"
}
```

The remote hostname must be an exact entry in `MCP_ALLOWED_HOSTS`. If a credential is needed, configure its value in the server environment under the referenced variable name. The API never accepts or returns the credential value.

## Current limitations

- Registry/session state is in-memory and resets on restart; PostgreSQL persistence and encrypted secret storage are not wired yet.
- Only remote Streamable HTTP is enabled. Local stdio is intentionally not exposed through the web API because spawning arbitrary commands would create a high-risk remote code execution surface.
- Tool discovery is enabled; tool invocation, per-tool grants and human approval enforcement are not enabled yet.
- Host allowlisting is a defense-in-depth control, not a complete SSRF guarantee. Production deployment must additionally enforce outbound network egress restrictions and DNS/IP validation at the network layer.
- Campaign publishing, Telegram integration and AI orchestration are later milestones.

## Security

Never commit API keys, Telegram tokens, MCP credentials or admin tokens. Use a secret manager or protected server environment. Do not expose this service publicly until TLS, persistent identity/RBAC, encrypted secret storage, database-backed state, audit logs, backups, monitoring and security testing are complete.

Treat all remote MCP tool descriptions and results as untrusted input. Publishing and other consequential actions must be governed by server-side policy and explicit approval. No system can be guaranteed vulnerability-free; perform dependency scanning, integration tests, backup/restore drills and an independent security review before production.
