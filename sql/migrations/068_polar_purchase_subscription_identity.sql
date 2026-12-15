-- Persist the authoritative Polar subscription identity alongside a verified first order.
-- This is evidence only; it does not create an order, post ledger entries, or grant an entitlement.
ALTER TABLE marketplace_polar_purchase_intents
 ADD COLUMN polar_subscription_id uuid NULL;

CREATE UNIQUE INDEX marketplace_polar_purchase_intents_subscription_uq
 ON marketplace_polar_purchase_intents(polar_subscription_id)
 WHERE polar_subscription_id IS NOT NULL;

ALTER TABLE marketplace_polar_purchase_intents
 ADD CONSTRAINT marketplace_polar_purchase_subscription_requires_order_check
 CHECK (polar_subscription_id IS NULL OR polar_order_id IS NOT NULL);

CREATE OR REPLACE FUNCTION marketplace_polar_purchase_intent_identity_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' THEN
  IF OLD.provider_checkout_id IS NOT NULL
     AND NEW.provider_checkout_id IS DISTINCT FROM OLD.provider_checkout_id THEN
   RAISE EXCEPTION 'Verified Polar checkout identity cannot be replaced';
  END IF;
  IF OLD.polar_order_id IS NOT NULL
     AND NEW.polar_order_id IS DISTINCT FROM OLD.polar_order_id THEN
   RAISE EXCEPTION 'Verified Polar order identity cannot be replaced';
  END IF;
  IF OLD.polar_subscription_id IS NOT NULL
     AND NEW.polar_subscription_id IS DISTINCT FROM OLD.polar_subscription_id THEN
   RAISE EXCEPTION 'Verified Polar subscription identity cannot be replaced';
  END IF;
 END IF;
 RETURN NEW;
END $$;

CREATE TRIGGER marketplace_polar_purchase_intent_identity_guard_trg
BEFORE UPDATE ON marketplace_polar_purchase_intents
FOR EACH ROW EXECUTE FUNCTION marketplace_polar_purchase_intent_identity_guard();

COMMENT ON COLUMN marketplace_polar_purchase_intents.polar_subscription_id IS
 'Authoritative subscription UUID copied from the verified Polar order response; identity evidence only until a separately reviewed ledger and entitlement bridge settles it.';
