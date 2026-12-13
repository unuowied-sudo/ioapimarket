-- Seller-defined Basic / Plus / Pro plans with recurring intervals and call metering policy.
CREATE TABLE IF NOT EXISTS api_listing_plans (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 listing_id uuid NOT NULL REFERENCES api_listings(id) ON DELETE CASCADE,
 tier text NOT NULL CHECK(tier IN ('basic','plus','pro')),
 charge_model text NOT NULL CHECK(charge_model IN ('per_skill','per_call')),
 currency text NOT NULL CHECK(currency IN ('IDR','USD')),
 billing_interval text NOT NULL CHECK(billing_interval IN ('month','year')),
 price_minor bigint NOT NULL DEFAULT 0 CHECK(price_minor>=0),
 included_calls bigint NOT NULL DEFAULT 0 CHECK(included_calls>=0),
 max_calls bigint CHECK(max_calls IS NULL OR max_calls>=included_calls),
 per_call_price_minor bigint NOT NULL DEFAULT 0 CHECK(per_call_price_minor>=0),
 overage_enabled boolean NOT NULL DEFAULT false,
 overage_price_minor bigint NOT NULL DEFAULT 0 CHECK(overage_price_minor>=0),
 is_active boolean NOT NULL DEFAULT true,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK((charge_model='per_skill' AND price_minor>0) OR
       (charge_model='per_call' AND per_call_price_minor>0)),
 CHECK(NOT overage_enabled OR overage_price_minor>0),
 UNIQUE(listing_id,tier,billing_interval,charge_model)
);
CREATE INDEX IF NOT EXISTS api_listing_plans_active_idx
 ON api_listing_plans(listing_id,is_active,tier,billing_interval);

ALTER TABLE marketplace_order_items
 ADD COLUMN IF NOT EXISTS plan_id uuid REFERENCES api_listing_plans(id) ON DELETE RESTRICT,
 ADD COLUMN IF NOT EXISTS plan_tier text CHECK(plan_tier IN ('basic','plus','pro')),
 ADD COLUMN IF NOT EXISTS charge_model text CHECK(charge_model IN ('per_skill','per_call')),
 ADD COLUMN IF NOT EXISTS included_calls bigint CHECK(included_calls>=0),
 ADD COLUMN IF NOT EXISTS max_calls bigint CHECK(max_calls IS NULL OR max_calls>=0),
 ADD COLUMN IF NOT EXISTS overage_enabled boolean NOT NULL DEFAULT false,
 ADD COLUMN IF NOT EXISTS overage_price_minor bigint NOT NULL DEFAULT 0 CHECK(overage_price_minor>=0),
 ADD COLUMN IF NOT EXISTS per_call_price_minor bigint NOT NULL DEFAULT 0 CHECK(per_call_price_minor>=0);

ALTER TABLE api_purchase_entitlements
 DROP CONSTRAINT IF EXISTS api_purchase_entitlements_calls_used_check;
ALTER TABLE api_purchase_entitlements
 ADD COLUMN IF NOT EXISTS plan_id uuid REFERENCES api_listing_plans(id) ON DELETE RESTRICT,
 ADD COLUMN IF NOT EXISTS plan_tier text CHECK(plan_tier IN ('basic','plus','pro')),
 ADD COLUMN IF NOT EXISTS charge_model text CHECK(charge_model IN ('per_skill','per_call')),
 ADD COLUMN IF NOT EXISTS included_calls bigint NOT NULL DEFAULT 0 CHECK(included_calls>=0),
 ADD COLUMN IF NOT EXISTS max_calls bigint CHECK(max_calls IS NULL OR max_calls>=0),
 ADD COLUMN IF NOT EXISTS overage_enabled boolean NOT NULL DEFAULT false,
 ADD COLUMN IF NOT EXISTS overage_price_minor bigint NOT NULL DEFAULT 0 CHECK(overage_price_minor>=0),
 ADD COLUMN IF NOT EXISTS per_call_price_minor bigint NOT NULL DEFAULT 0 CHECK(per_call_price_minor>=0),
 ADD COLUMN IF NOT EXISTS currency text CHECK(currency IS NULL OR currency IN ('IDR','USD')),
 ADD COLUMN IF NOT EXISTS billing_interval text CHECK(billing_interval IS NULL OR billing_interval IN ('month','year')),
 ADD COLUMN IF NOT EXISTS subscription_renews_at timestamptz;
ALTER TABLE api_purchase_entitlements
 ADD CONSTRAINT api_purchase_entitlements_calls_nonnegative CHECK(calls_used>=0);

CREATE INDEX IF NOT EXISTS api_purchase_entitlements_plan_idx
 ON api_purchase_entitlements(plan_id,status,expires_at);
