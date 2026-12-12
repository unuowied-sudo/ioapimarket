-- Idempotent API purchases, pricing snapshots and subscription entitlement expiry.
ALTER TABLE marketplace_orders
 ADD COLUMN IF NOT EXISTS idempotency_key text,
 ADD COLUMN IF NOT EXISTS request_hash text;
CREATE UNIQUE INDEX IF NOT EXISTS marketplace_orders_idempotency_uq
 ON marketplace_orders(idempotency_key) WHERE idempotency_key IS NOT NULL;

ALTER TABLE marketplace_order_items
 ADD COLUMN IF NOT EXISTS pricing_model text CHECK(pricing_model IN ('freemium','subscription','pay_as_you_go')),
 ADD COLUMN IF NOT EXISTS billing_interval text CHECK(billing_interval IN ('month','year')),
 ADD COLUMN IF NOT EXISTS unit_amount_minor bigint CHECK(unit_amount_minor>=0),
 ADD COLUMN IF NOT EXISTS platform_fee_minor bigint CHECK(platform_fee_minor>=0),
 ADD COLUMN IF NOT EXISTS developer_earning_minor bigint CHECK(developer_earning_minor>=0),
 ADD COLUMN IF NOT EXISTS currency text CHECK(currency ~ '^[A-Z]{3}$');

ALTER TABLE api_purchase_entitlements
 ADD COLUMN IF NOT EXISTS expires_at timestamptz,
 ADD COLUMN IF NOT EXISTS activated_at timestamptz NOT NULL DEFAULT now();
CREATE INDEX IF NOT EXISTS api_purchase_entitlements_expiry_idx
 ON api_purchase_entitlements(customer_id,listing_id,expires_at) WHERE status='active';
