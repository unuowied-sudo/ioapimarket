-- Tighten the canonical catalog guard without creating duplicate catalog tables or indexes.
CREATE OR REPLACE FUNCTION marketplace_polar_catalog_immutable_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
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
  RAISE EXCEPTION 'Polar catalog commercial terms are immutable; create a new catalog version';
 END IF;

 IF OLD.activated_by IS NOT NULL AND NEW.activated_by IS DISTINCT FROM OLD.activated_by THEN
  RAISE EXCEPTION 'Polar catalog activation approval is immutable';
 END IF;
 IF OLD.activated_at IS NOT NULL AND NEW.activated_at IS DISTINCT FROM OLD.activated_at THEN
  RAISE EXCEPTION 'Polar catalog activation timestamp is immutable';
 END IF;
 IF OLD.retired_at IS NOT NULL AND NEW.retired_at IS DISTINCT FROM OLD.retired_at THEN
  RAISE EXCEPTION 'Polar catalog retirement timestamp is immutable';
 END IF;

 IF OLD.status='active' AND NEW.status NOT IN ('active','retired','blocked') THEN
  RAISE EXCEPTION 'Invalid Polar catalog status transition';
 END IF;
 IF OLD.status='retired' AND NEW.status<>'retired' AND NEW.status<>'blocked' THEN
  RAISE EXCEPTION 'Retired Polar catalog versions cannot be reactivated';
 END IF;
 IF OLD.status='blocked' AND NEW.status<>'blocked' THEN
  RAISE EXCEPTION 'Blocked Polar catalog versions cannot be reactivated';
 END IF;
 IF OLD.status='draft' AND NEW.status NOT IN ('draft','active','blocked') THEN
  RAISE EXCEPTION 'Invalid Polar catalog status transition';
 END IF;

 IF OLD.visibility='draft' AND NEW.visibility NOT IN ('draft','private','public') THEN
  RAISE EXCEPTION 'Invalid Polar catalog visibility transition';
 END IF;
 IF OLD.visibility IN ('private','public') AND NEW.visibility NOT IN ('private','public') THEN
  RAISE EXCEPTION 'Polar catalog visibility cannot return to draft';
 END IF;

 IF NEW.status IN ('retired','blocked') AND NEW.visibility='public' THEN
  RAISE EXCEPTION 'Retired or blocked Polar catalog versions must be private before status transition';
 END IF;

 IF OLD.status='draft' AND NEW.status='active' THEN
  IF NEW.activated_by IS NULL OR NEW.activated_at IS NULL OR NEW.visibility NOT IN ('private','public') THEN
   RAISE EXCEPTION 'Polar catalog activation requires an approving admin, timestamp and reviewed visibility';
  END IF;
 END IF;
 IF OLD.status='active' AND NEW.status='retired' THEN
  NEW.retired_at=COALESCE(NEW.retired_at,now());
 END IF;
 NEW.updated_at=now();
 RETURN NEW;
END $$;
