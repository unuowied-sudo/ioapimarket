-- Durable, provider-isolated Polar usage outbox.
-- Schema only: no API-call hook, worker, Polar ingestion, or live metering is enabled.
CREATE TABLE marketplace_polar_usage_outbox (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 usage_id uuid NOT NULL UNIQUE REFERENCES marketplace_buyer_tool_usage(id) ON DELETE RESTRICT,
 customer_id uuid NOT NULL REFERENCES marketplace_customers(id) ON DELETE RESTRICT,
 listing_id uuid NOT NULL REFERENCES api_listings(id) ON DELETE RESTRICT,
 plan_id uuid NOT NULL REFERENCES api_listing_plans(id) ON DELETE RESTRICT,
 catalog_version_id uuid NOT NULL REFERENCES marketplace_polar_catalog_versions(id) ON DELETE RESTRICT,
 polar_subscription_id uuid NOT NULL REFERENCES marketplace_polar_subscriptions(polar_subscription_id) ON DELETE RESTRICT,
 event_name text NOT NULL DEFAULT 'ioapimarket.api_call.completed'
  CHECK(event_name='ioapimarket.api_call.completed'),
 external_id uuid NOT NULL UNIQUE,
 external_customer_id uuid NOT NULL,
 occurred_at timestamptz NOT NULL,
 metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK(jsonb_typeof(metadata)='object'),
 status text NOT NULL DEFAULT 'pending'
  CHECK(status IN ('pending','in_flight','delivered','manual_review')),
 attempt_count integer NOT NULL DEFAULT 0 CHECK(attempt_count>=0),
 available_at timestamptz NOT NULL DEFAULT now(),
 locked_at timestamptz,
 delivered_at timestamptz,
 last_error_code text CHECK(last_error_code IS NULL OR length(last_error_code)<=120),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK(external_id=usage_id),
 CHECK(external_customer_id=customer_id),
 CHECK((status='delivered')=(delivered_at IS NOT NULL)),
 CHECK((status='in_flight')=(locked_at IS NOT NULL))
);
CREATE INDEX marketplace_polar_usage_outbox_pending_idx
 ON marketplace_polar_usage_outbox(available_at,created_at)
 WHERE status='pending';
CREATE INDEX marketplace_polar_usage_outbox_review_idx
 ON marketplace_polar_usage_outbox(created_at)
 WHERE status='manual_review';

CREATE OR REPLACE FUNCTION marketplace_polar_usage_outbox_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
 usage_row marketplace_buyer_tool_usage%ROWTYPE;
 entitlement api_purchase_entitlements%ROWTYPE;
 subscription marketplace_polar_subscriptions%ROWTYPE;
 catalog marketplace_polar_catalog_versions%ROWTYPE;
BEGIN
 IF TG_OP='DELETE' THEN
  RAISE EXCEPTION 'Polar usage outbox evidence cannot be deleted';
 END IF;
 IF TG_OP='UPDATE' THEN
  IF ROW(NEW.usage_id,NEW.customer_id,NEW.listing_id,NEW.plan_id,NEW.catalog_version_id,
         NEW.polar_subscription_id,NEW.event_name,NEW.external_id,NEW.external_customer_id,
         NEW.occurred_at,NEW.metadata,NEW.created_at)
     IS DISTINCT FROM
     ROW(OLD.usage_id,OLD.customer_id,OLD.listing_id,OLD.plan_id,OLD.catalog_version_id,
         OLD.polar_subscription_id,OLD.event_name,OLD.external_id,OLD.external_customer_id,
         OLD.occurred_at,OLD.metadata,OLD.created_at) THEN
   RAISE EXCEPTION 'Polar usage outbox event identity and payload are immutable';
  END IF;
  IF OLD.status='delivered' AND NEW.status<>'delivered' THEN
   RAISE EXCEPTION 'Delivered Polar usage events cannot be reopened';
  END IF;
  IF OLD.status='manual_review' AND NEW.status<>'manual_review' THEN
   RAISE EXCEPTION 'Polar usage events in manual review cannot be auto-retried';
  END IF;
  IF OLD.status='pending' AND NEW.status NOT IN ('pending','in_flight','manual_review') THEN
   RAISE EXCEPTION 'Invalid Polar usage outbox state transition';
  END IF;
  IF OLD.status='in_flight' AND NEW.status NOT IN ('in_flight','pending','delivered','manual_review') THEN
   RAISE EXCEPTION 'Invalid Polar usage outbox state transition';
  END IF;
  NEW.updated_at=now();
  RETURN NEW;
 END IF;

 SELECT * INTO usage_row FROM marketplace_buyer_tool_usage WHERE id=NEW.usage_id FOR SHARE;
 IF NOT FOUND OR usage_row.outcome<>'success'
    OR usage_row.customer_id IS DISTINCT FROM NEW.customer_id
    OR usage_row.listing_id IS DISTINCT FROM NEW.listing_id THEN
  RAISE EXCEPTION 'Polar usage event must reference the exact successful Buyer call';
 END IF;
 SELECT * INTO entitlement FROM api_purchase_entitlements
  WHERE id=usage_row.entitlement_id FOR SHARE;
 IF NOT FOUND OR entitlement.customer_id IS DISTINCT FROM NEW.customer_id
    OR entitlement.listing_id IS DISTINCT FROM NEW.listing_id
    OR entitlement.plan_id IS DISTINCT FROM NEW.plan_id
    OR entitlement.status<>'active' THEN
  RAISE EXCEPTION 'Polar usage event requires the matching active marketplace entitlement';
 END IF;
 SELECT * INTO catalog FROM marketplace_polar_catalog_versions
  WHERE id=NEW.catalog_version_id FOR SHARE;
 IF NOT FOUND OR catalog.status<>'active' OR catalog.visibility<>'public'
    OR catalog.listing_id IS DISTINCT FROM NEW.listing_id
    OR catalog.plan_id IS DISTINCT FROM NEW.plan_id
    OR catalog.charge_model<>'subscription' THEN
  RAISE EXCEPTION 'Polar usage event requires the exact active published listing-plan catalog';
 END IF;
 SELECT * INTO subscription FROM marketplace_polar_subscriptions
  WHERE polar_subscription_id=NEW.polar_subscription_id FOR SHARE;
 IF NOT FOUND OR subscription.customer_id IS DISTINCT FROM NEW.customer_id
    OR subscription.catalog_key IS DISTINCT FROM catalog.catalog_key
    OR subscription.catalog_version IS DISTINCT FROM catalog.version
    OR subscription.polar_product_id IS DISTINCT FROM catalog.polar_product_id
    OR subscription.polar_price_id IS DISTINCT FROM catalog.polar_price_id
    OR subscription.status<>'active' THEN
  RAISE EXCEPTION 'Polar usage event requires the matching verified active subscription';
 END IF;
 IF NEW.external_id<>NEW.usage_id OR NEW.external_customer_id<>NEW.customer_id THEN
  RAISE EXCEPTION 'Polar usage event IDs must remain stable and Buyer-scoped';
 END IF;
 RETURN NEW;
END $$;

CREATE TRIGGER marketplace_polar_usage_outbox_guard_trg
BEFORE INSERT OR UPDATE OR DELETE ON marketplace_polar_usage_outbox
FOR EACH ROW EXECUTE FUNCTION marketplace_polar_usage_outbox_guard();

COMMENT ON TABLE marketplace_polar_usage_outbox IS
 'Durable Buyer-scoped Polar usage event outbox. Schema only: events are not enqueued or ingested until a separately reviewed worker and successful-call integration are enabled.';
COMMENT ON COLUMN marketplace_polar_usage_outbox.external_id IS
 'Stable Polar event external_id; must equal the immutable marketplace usage UUID for safe retries.';
