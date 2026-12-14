-- Bind immutable Polar product/price snapshots to exact marketplace listing plans.
-- Generic Polar products may remain unmapped; marketplace checkout requires a mapped active plan.
ALTER TABLE marketplace_polar_catalog_versions
 ADD COLUMN listing_id uuid NULL REFERENCES api_listings(id) ON DELETE RESTRICT,
 ADD COLUMN plan_id uuid NULL REFERENCES api_listing_plans(id) ON DELETE RESTRICT,
 ADD CONSTRAINT marketplace_polar_catalog_listing_plan_pair_check
  CHECK ((listing_id IS NULL AND plan_id IS NULL) OR (listing_id IS NOT NULL AND plan_id IS NOT NULL)),
 ADD CONSTRAINT marketplace_polar_catalog_marketplace_terms_check
  CHECK (plan_id IS NULL OR (charge_model='subscription' AND recurring_interval_count=1 AND tier IN ('basic','plus','pro')));

ALTER TABLE marketplace_polar_purchase_intents
 ADD COLUMN catalog_version_id uuid NULL REFERENCES marketplace_polar_catalog_versions(id) ON DELETE RESTRICT;


CREATE OR REPLACE FUNCTION marketplace_polar_purchase_intent_catalog_guard()
RETURNS trigger LANGUAGE plpgsql AS $polar_intent_guard$
DECLARE
 catalog marketplace_polar_catalog_versions%ROWTYPE;
BEGIN
 IF TG_OP='UPDATE' THEN
  IF ROW(NEW.catalog_version_id,NEW.listing_id,NEW.plan_id,NEW.amount_minor,NEW.currency,NEW.billing_interval,NEW.pricing_snapshot)
     IS DISTINCT FROM
     ROW(OLD.catalog_version_id,OLD.listing_id,OLD.plan_id,OLD.amount_minor,OLD.currency,OLD.billing_interval,OLD.pricing_snapshot) THEN
   RAISE EXCEPTION 'Polar purchase intent catalog and pricing snapshot are immutable';
  END IF;
  RETURN NEW;
 END IF;
 IF NEW.catalog_version_id IS NULL THEN RETURN NEW; END IF;
 SELECT * INTO catalog FROM marketplace_polar_catalog_versions
  WHERE id=NEW.catalog_version_id FOR SHARE;
 IF NOT FOUND OR catalog.status<>'active' OR catalog.visibility<>'public'
    OR catalog.listing_id IS DISTINCT FROM NEW.listing_id
    OR catalog.plan_id IS DISTINCT FROM NEW.plan_id
    OR catalog.price_amount_minor IS DISTINCT FROM NEW.amount_minor
    OR catalog.currency IS DISTINCT FROM NEW.currency
    OR catalog.recurring_interval IS DISTINCT FROM NEW.billing_interval
    OR catalog.charge_model<>'subscription' THEN
  RAISE EXCEPTION 'Polar purchase intent must match an active published immutable catalog version';
 END IF;
 RETURN NEW;
END $polar_intent_guard$;

CREATE TRIGGER marketplace_polar_purchase_intent_catalog_guard_trg
BEFORE INSERT OR UPDATE ON marketplace_polar_purchase_intents
FOR EACH ROW EXECUTE FUNCTION marketplace_polar_purchase_intent_catalog_guard();

CREATE UNIQUE INDEX marketplace_polar_catalog_one_active_plan_idx
 ON marketplace_polar_catalog_versions(plan_id) WHERE status='active' AND plan_id IS NOT NULL;
CREATE INDEX marketplace_polar_catalog_listing_plan_idx
 ON marketplace_polar_catalog_versions(listing_id,plan_id,status,version DESC)
 WHERE plan_id IS NOT NULL;

CREATE OR REPLACE FUNCTION marketplace_polar_catalog_plan_mapping_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
 plan api_listing_plans%ROWTYPE;
BEGIN
 IF NEW.plan_id IS NULL THEN RETURN NEW; END IF;
 SELECT * INTO plan FROM api_listing_plans WHERE id=NEW.plan_id FOR SHARE;
 IF NOT FOUND OR plan.listing_id IS DISTINCT FROM NEW.listing_id THEN
  RAISE EXCEPTION 'Polar catalog mapping must reference the selected listing plan';
 END IF;
 IF plan.is_active IS NOT TRUE OR plan.charge_model<>'per_skill' OR plan.currency<>'USD'
    OR plan.tier IS DISTINCT FROM NEW.tier
    OR plan.billing_interval IS DISTINCT FROM NEW.recurring_interval
    OR NEW.recurring_interval_count<>1
    OR plan.price_minor IS DISTINCT FROM NEW.price_amount_minor THEN
  RAISE EXCEPTION 'Polar catalog mapping does not match the active USD per-skill plan terms';
 END IF;
 RETURN NEW;
END $$;

CREATE TRIGGER marketplace_polar_catalog_plan_mapping_guard_trg
BEFORE INSERT ON marketplace_polar_catalog_versions
FOR EACH ROW EXECUTE FUNCTION marketplace_polar_catalog_plan_mapping_guard();

-- Extend the canonical immutability guard so listing/plan identity cannot drift between versions.
CREATE OR REPLACE FUNCTION marketplace_polar_catalog_immutable_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Polar catalog versions are immutable and cannot be deleted'; END IF;
 IF ROW(NEW.catalog_key,NEW.version,NEW.tier,NEW.charge_model,NEW.recurring_interval,
        NEW.recurring_interval_count,NEW.currency,NEW.price_amount_minor,
        NEW.polar_product_id,NEW.polar_price_id,NEW.entitlement_config,NEW.metadata,
        NEW.created_by,NEW.listing_id,NEW.plan_id)
    IS DISTINCT FROM
    ROW(OLD.catalog_key,OLD.version,OLD.tier,OLD.charge_model,OLD.recurring_interval,
        OLD.recurring_interval_count,OLD.currency,OLD.price_amount_minor,
        OLD.polar_product_id,OLD.polar_price_id,OLD.entitlement_config,OLD.metadata,
        OLD.created_by,OLD.listing_id,OLD.plan_id) THEN
  RAISE EXCEPTION 'Polar catalog commercial terms are immutable; create a new catalog version';
 END IF;
 IF OLD.activated_by IS NOT NULL AND NEW.activated_by IS DISTINCT FROM OLD.activated_by THEN RAISE EXCEPTION 'Polar catalog activation approval is immutable'; END IF;
 IF OLD.activated_at IS NOT NULL AND NEW.activated_at IS DISTINCT FROM OLD.activated_at THEN RAISE EXCEPTION 'Polar catalog activation timestamp is immutable'; END IF;
 IF OLD.retired_at IS NOT NULL AND NEW.retired_at IS DISTINCT FROM OLD.retired_at THEN RAISE EXCEPTION 'Polar catalog retirement timestamp is immutable'; END IF;
 IF OLD.status='active' AND NEW.status NOT IN ('active','retired','blocked') THEN RAISE EXCEPTION 'Invalid Polar catalog status transition'; END IF;
 IF OLD.status='retired' AND NEW.status NOT IN ('retired','blocked') THEN RAISE EXCEPTION 'Retired Polar catalog versions cannot be reactivated'; END IF;
 IF OLD.status='blocked' AND NEW.status<>'blocked' THEN RAISE EXCEPTION 'Blocked Polar catalog versions cannot be reactivated'; END IF;
 IF OLD.status='draft' AND NEW.status NOT IN ('draft','active','blocked') THEN RAISE EXCEPTION 'Invalid Polar catalog status transition'; END IF;
 IF OLD.visibility='draft' AND NEW.visibility NOT IN ('draft','private','public') THEN RAISE EXCEPTION 'Invalid Polar catalog visibility transition'; END IF;
 IF OLD.visibility IN ('private','public') AND NEW.visibility NOT IN ('private','public') THEN RAISE EXCEPTION 'Polar catalog visibility cannot return to draft'; END IF;
 IF NEW.status IN ('retired','blocked') AND NEW.visibility='public' THEN RAISE EXCEPTION 'Retired or blocked Polar catalog versions must be private before status transition'; END IF;
 IF OLD.status='draft' AND NEW.status='active' AND
    (NEW.activated_by IS NULL OR NEW.activated_at IS NULL OR NEW.visibility NOT IN ('private','public')) THEN
  RAISE EXCEPTION 'Polar catalog activation requires an approving admin, timestamp and reviewed visibility';
 END IF;
 IF OLD.status='active' AND NEW.status='retired' THEN NEW.retired_at=COALESCE(NEW.retired_at,now()); END IF;
 NEW.updated_at=now();
 RETURN NEW;
END $$;

COMMENT ON COLUMN marketplace_polar_catalog_versions.plan_id IS
 'Exact immutable api_listing_plans identity used for Polar marketplace checkout; checkout must revalidate current plan terms.';
