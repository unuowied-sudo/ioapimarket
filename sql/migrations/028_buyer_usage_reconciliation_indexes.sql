-- Cover the buyer gateway's per-customer/per-listing rolling rate-limit query and
-- keep pending upstream outcomes discoverable for reconciliation operations.
CREATE INDEX IF NOT EXISTS marketplace_buyer_tool_usage_rate_limit_idx
 ON marketplace_buyer_tool_usage(customer_id,listing_id,occurred_at DESC);

CREATE INDEX IF NOT EXISTS marketplace_buyer_tool_usage_pending_idx
 ON marketplace_buyer_tool_usage(occurred_at)
 WHERE outcome='pending';
