-- Immutable provider catalog snapshots and Polar subscription lifecycle state.
-- This migration does not grant entitlements, create products, or move money.

CREATE TABLE marketplace_polar_catalog_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  catalog_key text NOT NULL CHECK (catalog_key ~ '^[a-z0-9][a-z0-9._-]{2,79}$'),
  version integer NOT NULL CHECK (version > 0),
  tier text NOT NULL CHECK (tier IN ('basic','plus','pro','custom')),
  charge_model text NOT NULL CHECK (charge_model IN ('one_time','subscription')),
  recurring_interval text CHECK (recurring_interval IN ('month','year')),
  recurring_interval_count integer CHECK (recurring_interval_count BETWEEN 1 AND 999),
  currency char(3) NOT NULL DEFAULT 'USD' CHECK (currency='USD'),
  price_amount_minor bigint NOT NULL CHECK (price_amount_minor > 0),
  polar_product_id uuid NOT NULL UNIQUE,
  polar_price_id uuid NOT NULL UNIQUE,
  visibility text NOT NULL DEFAULT 'draft' CHECK (visibility IN ('draft','private','public')),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','retired','blocked')),
  entitlement_config jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(entitlement_config)='object'),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata)='object'),
  created_by uuid REFERENCES admin_users(id),
  activated_by uuid REFERENCES admin_users(id),
  activated_at timestamptz,
  retired_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (catalog_key,version),
  UNIQUE (catalog_key,version,charge_model,polar_product_id,polar_price_id,currency,price_amount_minor,recurring_interval,recurring_interval_count),
  CHECK (
    (charge_model='subscription' AND recurring_interval IS NOT NULL AND recurring_interval_count IS NOT NULL)
    OR
    (charge_model='one_time' AND recurring_interval IS NULL AND recurring_interval_count IS NULL)
  ),
  CHECK (
    (status='active' AND visibility IN ('private','public') AND activated_at IS NOT NULL AND activated_by IS NOT NULL)
    OR status<>'active'
  ),
  CHECK (status<>'retired' OR retired_at IS NOT NULL),
  CHECK (status<>'draft' OR visibility='draft')
);

CREATE UNIQUE INDEX marketplace_polar_catalog_one_active_version_idx
  ON marketplace_polar_catalog_versions(catalog_key) WHERE status='active';
CREATE INDEX marketplace_polar_catalog_status_idx
  ON marketplace_polar_catalog_versions(status,catalog_key,version DESC);

CREATE OR REPLACE FUNCTION marketplace_polar_catalog_immutable_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN
    RAISE EXCEPTION 'Polar catalog versions are immutable and cannot be deleted';
  END IF;
  IF ROW(NEW.catalog_key,NEW.version,NEW.tier,NEW.charge_model,NEW.recurring_interval,
         NEW.recurring_interval_count,NEW.currency,NEW.price_amount_minor,
         NEW.polar_product_id,NEW.polar_price_id,NEW.entitlement_config,NEW.metadata)
     IS DISTINCT FROM
     ROW(OLD.catalog_key,OLD.version,OLD.tier,OLD.charge_model,OLD.recurring_interval,
         OLD.recurring_interval_count,OLD.currency,OLD.price_amount_minor,
         OLD.polar_product_id,OLD.polar_price_id,OLD.entitlement_config,OLD.metadata) THEN
    RAISE EXCEPTION 'Polar catalog terms are immutable; create a new catalog version';
  END IF;
  IF OLD.status='active' AND NEW.status NOT IN ('active','retired','blocked') THEN
    RAISE EXCEPTION 'Invalid Polar catalog status transition';
  END IF;
  IF OLD.status='retired' AND NEW.status<>'retired' THEN
    RAISE EXCEPTION 'Retired Polar catalog versions cannot be reactivated';
  END IF;
  IF OLD.status='blocked' AND NEW.status<>'blocked' THEN
    RAISE EXCEPTION 'Blocked Polar catalog versions cannot be reactivated';
  END IF;
  IF OLD.status='draft' AND NEW.status NOT IN ('draft','active','blocked') THEN
    RAISE EXCEPTION 'Invalid Polar catalog status transition';
  END IF;
  NEW.updated_at=now();
  RETURN NEW;
END $$;

CREATE TRIGGER marketplace_polar_catalog_immutable_guard_trg
BEFORE UPDATE OR DELETE ON marketplace_polar_catalog_versions
FOR EACH ROW EXECUTE FUNCTION marketplace_polar_catalog_immutable_guard();

CREATE TABLE marketplace_polar_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES marketplace_customers(id),
  polar_customer_id uuid NOT NULL,
  polar_subscription_id uuid NOT NULL UNIQUE,
  charge_model text NOT NULL DEFAULT 'subscription' CHECK (charge_model='subscription'),
  catalog_key text NOT NULL,
  catalog_version integer NOT NULL,
  polar_product_id uuid NOT NULL,
  polar_price_id uuid NOT NULL,
  currency char(3) NOT NULL CHECK (currency='USD'),
  price_amount_minor bigint NOT NULL CHECK (price_amount_minor > 0),
  recurring_interval text NOT NULL CHECK (recurring_interval IN ('month','year')),
  recurring_interval_count integer NOT NULL CHECK (recurring_interval_count BETWEEN 1 AND 999),
  status text NOT NULL CHECK (status IN ('incomplete','incomplete_expired','trialing','active','past_due','canceled','unpaid','paused','trial_ended','revoked')),
  current_period_start timestamptz,
  current_period_end timestamptz,
  cancel_at_period_end boolean NOT NULL DEFAULT false,
  canceled_at timestamptz,
  ended_at timestamptz,
  provider_created_at timestamptz,
  provider_modified_at timestamptz,
  last_event_created_at timestamptz NOT NULL,
  last_event_id text NOT NULL CHECK (length(last_event_id) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (catalog_key,catalog_version,charge_model,polar_product_id,polar_price_id,currency,price_amount_minor,recurring_interval,recurring_interval_count)
    REFERENCES marketplace_polar_catalog_versions(catalog_key,version,charge_model,polar_product_id,polar_price_id,currency,price_amount_minor,recurring_interval,recurring_interval_count),
  CHECK (current_period_end IS NULL OR current_period_start IS NULL OR current_period_end>current_period_start)
);

CREATE INDEX marketplace_polar_subscriptions_customer_status_idx
  ON marketplace_polar_subscriptions(customer_id,status,current_period_end DESC);
CREATE INDEX marketplace_polar_subscriptions_catalog_idx
  ON marketplace_polar_subscriptions(catalog_key,catalog_version,status);

CREATE UNIQUE INDEX marketplace_polar_subscriptions_one_current_per_sku_idx
  ON marketplace_polar_subscriptions(customer_id,catalog_key)
  WHERE status IN ('trialing','active','past_due','paused');

CREATE TABLE marketplace_polar_subscription_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_event_id text NOT NULL UNIQUE CHECK (length(provider_event_id) BETWEEN 1 AND 200),
  event_type text NOT NULL CHECK (length(event_type) BETWEEN 1 AND 120),
  payload_sha256 char(64) NOT NULL CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
  polar_subscription_id uuid,
  event_created_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  processing_status text NOT NULL DEFAULT 'received' CHECK (processing_status IN ('received','processed','manual_review','rejected')),
  processed_at timestamptz,
  error_code text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata)='object')
);
CREATE INDEX marketplace_polar_subscription_events_pending_idx
  ON marketplace_polar_subscription_events(received_at)
  WHERE processing_status IN ('received','manual_review');

CREATE OR REPLACE FUNCTION marketplace_polar_subscription_event_immutable_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP<>'UPDATE' THEN
    RAISE EXCEPTION 'Polar subscription event evidence cannot be deleted';
  END IF;
  IF ROW(NEW.provider_event_id,NEW.event_type,NEW.payload_sha256,NEW.polar_subscription_id,NEW.event_created_at,NEW.received_at)
     IS DISTINCT FROM
     ROW(OLD.provider_event_id,OLD.event_type,OLD.payload_sha256,OLD.polar_subscription_id,OLD.event_created_at,OLD.received_at) THEN
    RAISE EXCEPTION 'Polar subscription event evidence is immutable';
  END IF;
  IF OLD.processing_status IN ('processed','rejected') AND NEW.processing_status<>OLD.processing_status THEN
    RAISE EXCEPTION 'Finalized Polar subscription events cannot be reopened';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER marketplace_polar_subscription_event_immutable_guard_trg
BEFORE UPDATE OR DELETE ON marketplace_polar_subscription_events
FOR EACH ROW EXECUTE FUNCTION marketplace_polar_subscription_event_immutable_guard();

COMMENT ON TABLE marketplace_polar_catalog_versions IS
 'Immutable snapshots of approved Polar products/prices. New prices require a new version; active subscriptions retain their original snapshot.';
COMMENT ON TABLE marketplace_polar_subscriptions IS
 'Verified Polar subscription snapshots bound to an internal Buyer and immutable catalog version. This table alone does not grant API entitlements or post financial ledger entries.';
COMMENT ON TABLE marketplace_polar_subscription_events IS
 'Idempotent Polar subscription webhook evidence with payload hash conflict detection and immutable provider facts.';
