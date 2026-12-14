-- Enforce immutable commercial terms and controlled publication transitions for Polar catalog versions.
-- Existing subscriptions continue to reference the exact catalog_key/version they purchased.
CREATE UNIQUE INDEX IF NOT EXISTS marketplace_polar_catalog_one_active_version_uq
 ON marketplace_polar_catalog_versions(catalog_key)
 WHERE status='active';

CREATE OR REPLACE FUNCTION guard_polar_catalog_version_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
 IF TG_OP='DELETE' THEN
  RAISE EXCEPTION 'Polar catalog versions are immutable and cannot be deleted';
 END IF;

 IF ROW(NEW.catalog_key,NEW.version,NEW.tier,NEW.charge_model,NEW.recurring_interval,
        NEW.recurring_interval_count,NEW.currency,NEW.price_amount_minor,
        NEW.polar_product_id,NEW.polar_price_id,NEW.entitlement_config,NEW.metadata,NEW.created_by)
    IS DISTINCT FROM
    ROW(OLD.catalog_key,OLD.version,OLD.tier,OLD.charge_model,OLD.recurring_interval,
        OLD.recurring_interval_count,OLD.currency,OLD.price_amount_minor,
        OLD.polar_product_id,OLD.polar_price_id,OLD.entitlement_config,OLD.metadata,OLD.created_by) THEN
  RAISE EXCEPTION 'Polar catalog commercial terms are immutable; create a new version';
 END IF;

 IF NEW.status IS DISTINCT FROM OLD.status THEN
  IF NOT (
   (OLD.status='draft' AND NEW.status IN ('active','blocked')) OR
   (OLD.status='active' AND NEW.status IN ('retired','blocked')) OR
   (OLD.status='retired' AND NEW.status='blocked')
  ) THEN
   RAISE EXCEPTION 'Invalid Polar catalog status transition: % -> %',OLD.status,NEW.status;
  END IF;
 END IF;

 IF NEW.visibility IS DISTINCT FROM OLD.visibility THEN
  IF NOT (
   (OLD.visibility='draft' AND NEW.visibility IN ('private','public')) OR
   (OLD.visibility='private' AND NEW.visibility IN ('public','hidden')) OR
   (OLD.visibility='public' AND NEW.visibility='hidden')
  ) THEN
   RAISE EXCEPTION 'Invalid Polar catalog visibility transition: % -> %',OLD.visibility,NEW.visibility;
  END IF;
 END IF;

 IF OLD.status='draft' AND NEW.status='active' THEN
  NEW.activated_at=COALESCE(NEW.activated_at,now());
 END IF;
 IF OLD.status='active' AND NEW.status='retired' THEN
  NEW.retired_at=COALESCE(NEW.retired_at,now());
 END IF;
 NEW.updated_at=now();
 RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS marketplace_polar_catalog_version_guard ON marketplace_polar_catalog_versions;
CREATE TRIGGER marketplace_polar_catalog_version_guard
 BEFORE UPDATE OR DELETE ON marketplace_polar_catalog_versions
 FOR EACH ROW EXECUTE FUNCTION guard_polar_catalog_version_mutation();

COMMENT ON FUNCTION guard_polar_catalog_version_mutation() IS
 'Prevents changing/deleting published Polar commercial terms; only explicit lifecycle transitions are allowed.';
