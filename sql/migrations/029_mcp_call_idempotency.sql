-- Durable request identity for buyer MCP calls. A caller-provided key is required;
-- JSON-RPC ids are not globally unique and must never be treated as billing idempotency keys.
CREATE TABLE IF NOT EXISTS marketplace_mcp_call_idempotency (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 buyer_api_key_id uuid NOT NULL REFERENCES marketplace_buyer_api_keys(id) ON DELETE RESTRICT,
 key_hash text NOT NULL CHECK(key_hash ~ '^[a-f0-9]{64}$'),
 request_hash text NOT NULL CHECK(request_hash ~ '^[a-f0-9]{64}$'),
 usage_id uuid REFERENCES marketplace_buyer_tool_usage(id) ON DELETE RESTRICT,
 status text NOT NULL DEFAULT 'processing' CHECK(status IN ('processing','completed','unknown')),
 response jsonb,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(buyer_api_key_id,key_hash),
 CHECK((status='completed' AND response IS NOT NULL) OR (status<>'completed' AND response IS NULL))
);
CREATE INDEX IF NOT EXISTS marketplace_mcp_call_idempotency_created_idx
 ON marketplace_mcp_call_idempotency(created_at);
