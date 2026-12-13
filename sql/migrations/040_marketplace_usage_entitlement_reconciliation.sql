-- Preserve the exact entitlement consumed by every Skill call, including free/included calls.
-- This lets admin reconciliation restore the correct quota without guessing among renewals.
ALTER TABLE marketplace_buyer_tool_usage
 ADD COLUMN IF NOT EXISTS entitlement_id uuid REFERENCES api_purchase_entitlements(id) ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS marketplace_buyer_tool_usage_entitlement_idx
 ON marketplace_buyer_tool_usage(entitlement_id,occurred_at DESC)
 WHERE entitlement_id IS NOT NULL;
