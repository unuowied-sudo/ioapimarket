-- Buyer API credentials and seller-owned remote MCP servers.
CREATE TABLE IF NOT EXISTS marketplace_buyer_api_keys (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 customer_id uuid NOT NULL REFERENCES marketplace_customers(id) ON DELETE CASCADE,
 name text NOT NULL CHECK(length(trim(name)) BETWEEN 2 AND 80),
 key_prefix text NOT NULL UNIQUE,
 token_hash text NOT NULL UNIQUE,
 status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','revoked')),
 expires_at timestamptz,
 last_used_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 revoked_at timestamptz
);
CREATE INDEX IF NOT EXISTS marketplace_buyer_api_keys_customer_idx
 ON marketplace_buyer_api_keys(customer_id,status,created_at DESC);

CREATE TABLE IF NOT EXISTS seller_mcp_servers (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 developer_id uuid NOT NULL REFERENCES developer_profiles(id) ON DELETE CASCADE,
 name text NOT NULL CHECK(length(trim(name)) BETWEEN 2 AND 120),
 endpoint text NOT NULL,
 secret_ref text,
 status text NOT NULL DEFAULT 'pending'
  CHECK(status IN ('pending','approved','rejected','suspended')),
 discovered_tools jsonb NOT NULL DEFAULT '[]'::jsonb,
 last_connected_at timestamptz,
 last_error_code text,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(developer_id,endpoint)
);
ALTER TABLE api_listings ADD COLUMN IF NOT EXISTS seller_mcp_server_id uuid
 REFERENCES seller_mcp_servers(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS api_listings_seller_mcp_idx ON api_listings(seller_mcp_server_id)
 WHERE seller_mcp_server_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS marketplace_buyer_tool_usage (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 buyer_api_key_id uuid NOT NULL REFERENCES marketplace_buyer_api_keys(id) ON DELETE RESTRICT,
 customer_id uuid NOT NULL REFERENCES marketplace_customers(id) ON DELETE RESTRICT,
 listing_id uuid NOT NULL REFERENCES api_listings(id) ON DELETE RESTRICT,
 tool_name text NOT NULL,
 outcome text NOT NULL CHECK(outcome IN ('pending','success','failure')),
 duration_ms integer NOT NULL CHECK(duration_ms >= 0),
 occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS marketplace_buyer_tool_usage_customer_idx
 ON marketplace_buyer_tool_usage(customer_id,occurred_at DESC);

ALTER TABLE api_purchase_entitlements
 ADD COLUMN IF NOT EXISTS call_limit bigint NOT NULL DEFAULT 0 CHECK(call_limit >= 0),
 ADD COLUMN IF NOT EXISTS calls_used bigint NOT NULL DEFAULT 0 CHECK(calls_used >= 0 AND calls_used <= call_limit);

CREATE OR REPLACE FUNCTION initialize_marketplace_entitlement_quota() RETURNS trigger AS $$
DECLARE model text; included integer; free_count integer;
BEGIN
 SELECT p.model,p.included_calls,p.free_calls INTO model,included,free_count
 FROM marketplace_order_items oi
 JOIN LATERAL (SELECT model,included_calls,free_calls FROM api_listing_pricing
  WHERE listing_id=oi.listing_id AND is_active=true ORDER BY created_at DESC LIMIT 1) p ON true
 WHERE oi.id=NEW.order_item_id;
 NEW.call_limit := CASE
  WHEN model='freemium' THEN GREATEST(COALESCE(included,0),COALESCE(free_count,0))
  WHEN model='subscription' THEN COALESCE(included,0)
  ELSE 0
 END;
 RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS marketplace_entitlement_quota_init ON api_purchase_entitlements;
CREATE TRIGGER marketplace_entitlement_quota_init
BEFORE INSERT ON api_purchase_entitlements
FOR EACH ROW EXECUTE FUNCTION initialize_marketplace_entitlement_quota();
