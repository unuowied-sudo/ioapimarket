-- Immutable Polar catalog versions and authoritative subscription lifecycle snapshots.
-- This migration persists provider state only; it does not grant entitlements or post ledger entries.
CREATE TABLE IF NOT EXISTS marketplace_polar_subscription_events (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 provider_event_id text NOT NULL UNIQUE CHECK(length(provider_event_id) BETWEEN 1 AND 200),
 event_type text NOT NULL CHECK(event_type IN (
  'subscription.created','subscription.updated','subscription.active',
  'subscription.canceled','subscription.uncanceled','subscription.revoked','subscription.past_due'
 )),
 payload_sha256 char(64) NOT NULL CHECK(payload_sha256 ~ '^[0-9a-f]{64}$'),
 polar_subscription_id uuid NOT NULL,
 event_created_at timestamptz NOT NULL,
 processing_status text NOT NULL DEFAULT 'received'
  CHECK(processing_status IN ('received','processed','rejected','manual_review')),
 error_code text NULL,
 processed_at timestamptz NULL,
 metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK(jsonb_typeof(metadata)='object'),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS marketplace_polar_subscription_events_subscription_idx
 ON marketplace_polar_subscription_events(polar_subscription_id,event_created_at DESC);
CREATE INDEX IF NOT EXISTS marketplace_polar_subscription_events_review_idx
 ON marketplace_polar_subscription_events(processing_status,created_at)
 WHERE processing_status IN ('received','manual_review');

CREATE TABLE IF NOT EXISTS marketplace_polar_catalog_versions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 catalog_key text NOT NULL CHECK(catalog_key ~ '^[a-z0-9][a-z0-9._-]{2,79}$'),
 version integer NOT NULL CHECK(version>0),
 tier text NOT NULL CHECK(tier IN ('basic','plus','pro','custom')),
 charge_model text NOT NULL CHECK(charge_model IN ('one_time','subscription')),
 recurring_interval text NULL CHECK(recurring_interval IN ('month','year')),
 recurring_interval_count integer NULL CHECK(recurring_interval_count BETWEEN 1 AND 999),
 currency text NOT NULL DEFAULT 'USD' CHECK(currency='USD'),
 price_amount_minor bigint NOT NULL CHECK(price_amount_minor BETWEEN 1 AND 999999999),
 polar_product_id uuid NOT NULL UNIQUE,
 polar_price_id uuid NOT NULL UNIQUE,
 visibility text NOT NULL DEFAULT 'draft' CHECK(visibility IN ('draft','public','private','hidden')),
 status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','active','retired','blocked')),
 entitlement_config jsonb NOT NULL DEFAULT '{}'::jsonb CHECK(jsonb_typeof(entitlement_config)='object'),
 metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK(jsonb_typeof(metadata)='object'),
 created_by uuid NULL REFERENCES admin_users(id),
 activated_at timestamptz NULL,
 retired_at timestamptz NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(catalog_key,version),
 CHECK(
  (charge_model='subscription' AND recurring_interval IS NOT NULL AND recurring_interval_count IS NOT NULL)
  OR
  (charge_model='one_time' AND recurring_interval IS NULL AND recurring_interval_count IS NULL)
 )
);
CREATE INDEX IF NOT EXISTS marketplace_polar_catalog_versions_lookup_idx
 ON marketplace_polar_catalog_versions(catalog_key,status,version DESC);
COMMENT ON TABLE marketplace_polar_catalog_versions IS
 'Immutable provider-specific Polar product/price mapping. New commercial terms require a new version; active subscriber mappings remain pinned to the purchased version.';

CREATE TABLE IF NOT EXISTS marketplace_polar_subscriptions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 customer_id uuid NOT NULL REFERENCES marketplace_customers(id),
 polar_customer_id uuid NOT NULL,
 polar_subscription_id uuid NOT NULL UNIQUE,
 catalog_key text NOT NULL,
 catalog_version integer NOT NULL,
 polar_product_id uuid NOT NULL,
 polar_price_id uuid NOT NULL,
 currency text NOT NULL DEFAULT 'USD' CHECK(currency='USD'),
 price_amount_minor bigint NOT NULL CHECK(price_amount_minor BETWEEN 1 AND 999999999),
 recurring_interval text NOT NULL CHECK(recurring_interval IN ('month','year')),
 recurring_interval_count integer NOT NULL CHECK(recurring_interval_count BETWEEN 1 AND 999),
 status text NOT NULL CHECK(status IN ('incomplete','incomplete_expired','trialing','active','past_due','canceled','unpaid','paused','trial_ended','revoked')),
 current_period_start timestamptz NOT NULL,
 current_period_end timestamptz NOT NULL,
 cancel_at_period_end boolean NOT NULL DEFAULT false,
 canceled_at timestamptz NULL,
 ended_at timestamptz NULL,
 provider_created_at timestamptz NOT NULL,
 provider_modified_at timestamptz NOT NULL,
 last_event_created_at timestamptz NOT NULL,
 last_event_id text NOT NULL REFERENCES marketplace_polar_subscription_events(provider_event_id),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(catalog_key,catalog_version) REFERENCES marketplace_polar_catalog_versions(catalog_key,version),
 CHECK(current_period_end>current_period_start)
);
CREATE INDEX IF NOT EXISTS marketplace_polar_subscriptions_buyer_idx
 ON marketplace_polar_subscriptions(customer_id,status,current_period_end DESC);
CREATE INDEX IF NOT EXISTS marketplace_polar_subscriptions_catalog_idx
 ON marketplace_polar_subscriptions(catalog_key,catalog_version,status);
CREATE UNIQUE INDEX IF NOT EXISTS marketplace_polar_subscriptions_one_live_plan_per_buyer_uq
 ON marketplace_polar_subscriptions(customer_id,catalog_key)
 WHERE status IN ('trialing','active','past_due','paused');
COMMENT ON TABLE marketplace_polar_subscriptions IS
 'Authoritative Polar subscription snapshots pinned to immutable catalog versions. Entitlement activation and financial settlement are intentionally separate gated workflows.';
