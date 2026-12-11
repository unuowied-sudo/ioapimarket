# IO API Market

MCP-first marketing operations platform for API products. This repository is being built in milestones; the current branch contains the initial backend and data foundation.

## Current milestone

- Fastify API with security headers, bounded request sizes and rate limiting.
- Bearer-token protection for administrative API routes.
- Health endpoint and a minimal admin dashboard shell.
- PostgreSQL schema for MCP connections, tool permissions, campaigns, channel permissions, approvals and audit events.
- MCP integrations are represented as managed connection records; the actual MCP client/runtime is a later milestone.

## Requirements

- Node.js 20+
- PostgreSQL 15+ (optional for the initial health/dashboard shell; required for persistence in the next milestone)

## Run locally

```bash
cp .env.example .env
# Set ADMIN_API_TOKEN to a unique random value before exposing the service.
npm install
npm run check
npm test
npm run dev
```

Open http://localhost:3000. The dashboard asks for the admin token and keeps it in the current browser session only.

## API

- `GET /health` — liveness check.
- `GET /api/v1/overview` — authenticated platform overview.
- `GET /api/v1/mcp/connections` — authenticated MCP connection registry (currently an empty in-memory foundation).

Send `Authorization: Bearer <ADMIN_API_TOKEN>` to protected endpoints.

## Security notes

Never commit real credentials, provider API keys, Telegram bot tokens or MCP secrets. Store them in a secret manager or server environment. Do not expose this service directly to the public internet until TLS, persistent identity/RBAC, database-backed sessions, secret storage, backups, monitoring and deployment hardening are implemented and tested.

External MCP/tool output must be treated as untrusted data. Public publishing and other consequential actions must pass a server-side approval policy; a UI confirmation alone is not a security boundary.

No system can be guaranteed vulnerability-free. Run dependency scanning, automated tests, backup/restore drills and an independent security review before production.
