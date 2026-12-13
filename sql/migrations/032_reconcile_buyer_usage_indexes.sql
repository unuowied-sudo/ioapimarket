-- Forward-only replay of buyer usage indexes after preserving legacy migration 028.
-- CREATE INDEX IF NOT EXISTS keeps this safe for databases where the original 028
-- already created either index, while repairing databases that did not.
CREATE INDEX IF NOT EXISTS marketplace_buyer_tool_usage_rate_limit_idx
 ON marketplace_buyer_tool_usage(customer_id,listing_id,occurred_at DESC);

CREATE INDEX IF NOT EXISTS marketplace_buyer_tool_usage_pending_idx
 ON marketplace_buyer_tool_usage(occurred_at)
 WHERE outcome='pending';
