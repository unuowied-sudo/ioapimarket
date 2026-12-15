-- Separate Polar-funded entitlements from wallet-funded entitlements.
-- This is a guarded schema foundation only: it does not activate entitlements,
-- create orders, post ledger entries, or enable Polar usage ingestion.
ALTER TABLE api_purchase_entitlements
 ADD COLUMN billing_provider text NOT NULL DEFAULT 'wallet'
  CHECK (billing_provider IN ('wallet','polar')),
 ADD COLUMN polar_subscription_id uuid NULL
  REFERENCES marketplace_polar_subscriptions(polar_subscription_id) ON DELETE RESTRICT,
 ADD COLUMN polar_catalog_version_id uuid NULL
  REFERENCES marketplace_polar_catalog_versions(id) ON DELETE RESTRICT,
 ADD CONSTRAINT api_purchase_entitlements_provider_identity_check
  CHECK (
   (billing_provider='wallet' AND polar_subscription_id IS NULL AND polar_catalog_version_id IS NULL)
   OR
   (billing_provider='polar' AND polar_subscription_id IS NOT NULL AND polar_catalog_version_id IS NOT NULL)
  );

CREATE UNIQUE INDEX api_purchase_entitlements_one_active_polar_subscription_idx
 ON api_purchase_entitlements(polar_subscription_id,listing_id)
 WHERE billing_provider='polar' AND status='active';

CREATE OR REPLACE FUNCTION marketplace_entitlement_provider_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
 intent marketplace_polar_purchase_intents%ROWTYPE;
 subscription marketplace_polar_subscriptions%ROWTYPE;
 catalog marketplace_polar_catalog_versions%ROWTYPE;
BEGIN
 IF TG_OP='UPDATE' AND ROW(NEW.billing_provider,NEW.polar_subscription_id,NEW.polar_catalog_version_id)
    IS DISTINCT FROM ROW(OLD.billing_provider,OLD.polar_subscription_id,OLD.polar_catalog_version_id) THEN
  RAISE EXCEPTION 'Entitlement billing provider and provider identities are immutable';
 END IF;

 IF NEW.billing_provider='wallet' THEN
  IF NEW.polar_subscription_id IS NOT NULL OR NEW.polar_catalog_version_id IS NOT NULL THEN
   RAISE EXCEPTION 'Wallet entitlements cannot carry Polar subscription or catalog identities';
  END IF;
  RETURN NEW;
 END IF;

 IF NEW.plan_id IS NULL OR NEW.charge_model IS DISTINCT FROM 'per_skill'
    OR NEW.currency IS DISTINCT FROM 'USD'
    OR NEW.overage_enabled IS TRUE OR NEW.overage_price_minor<>0
    OR NEW.per_call_price_minor<>0 THEN
  RAISE EXCEPTION 'Polar entitlements require a fixed USD per-skill plan with local overage disabled';
 END IF;

 SELECT * INTO intent
 FROM marketplace_polar_purchase_intents
 WHERE customer_id=NEW.customer_id
   AND listing_id=NEW.listing_id
   AND plan_id=NEW.plan_id
   AND polar_subscription_id=NEW.polar_subscription_id
   AND catalog_version_id=NEW.polar_catalog_version_id
   AND status='manual_review_verified'
   AND polar_order_id IS NOT NULL
   AND polar_order_verified_at IS NOT NULL
 FOR SHARE;
 IF NOT FOUND THEN
  RAISE EXCEPTION 'Polar entitlement requires the exact verified paid purchase intent';
 END IF;

 SELECT * INTO catalog
 FROM marketplace_polar_catalog_versions
 WHERE id=NEW.polar_catalog_version_id
 FOR SHARE;
 IF NOT FOUND OR catalog.listing_id IS DISTINCT FROM NEW.listing_id
    OR catalog.plan_id IS DISTINCT FROM NEW.plan_id
    OR catalog.charge_model<>'subscription'
    OR catalog.currency<>'USD' THEN
  RAISE EXCEPTION 'Polar entitlement must match its immutable marketplace catalog version';
 END IF;

 SELECT * INTO subscription
 FROM marketplace_polar_subscriptions
 WHERE polar_subscription_id=NEW.polar_subscription_id
 FOR SHARE;
 IF NOT FOUND OR subscription.customer_id IS DISTINCT FROM NEW.customer_id
    OR subscription.catalog_key IS DISTINCT FROM catalog.catalog_key
    OR subscription.catalog_version IS DISTINCT FROM catalog.version
    OR subscription.polar_product_id IS DISTINCT FROM catalog.polar_product_id
    OR subscription.polar_price_id IS DISTINCT FROM catalog.polar_price_id
    OR subscription.status<>'active' THEN
  RAISE EXCEPTION 'Polar entitlement requires the matching active verified subscription';
 END IF;

 IF catalog.status NOT IN ('active','retired')
    OR (catalog.status='retired' AND
        (catalog.retired_at IS NULL OR subscription.provider_created_at IS NULL OR subscription.provider_created_at>=catalog.retired_at)) THEN
  RAISE EXCEPTION 'Polar entitlement cannot activate against a blocked or non-grandfathered catalog';
 END IF;

 RETURN NEW;
END $$;

CREATE TRIGGER marketplace_entitlement_provider_guard_trg
BEFORE INSERT OR UPDATE OF billing_provider,polar_subscription_id,polar_catalog_version_id,
 customer_id,listing_id,plan_id,charge_model,currency,overage_enabled,
 overage_price_minor,per_call_price_minor
ON api_purchase_entitlements
FOR EACH ROW EXECUTE FUNCTION marketplace_entitlement_provider_guard();

CREATE OR REPLACE FUNCTION marketplace_polar_usage_entitlement_provider_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE entitlement api_purchase_entitlements%ROWTYPE;
BEGIN
 SELECT * INTO entitlement
 FROM api_purchase_entitlements
 WHERE id=(SELECT entitlement_id FROM marketplace_buyer_tool_usage WHERE id=NEW.usage_id)
 FOR SHARE;
 IF NOT FOUND OR entitlement.billing_provider<>'polar'
    OR entitlement.polar_subscription_id IS DISTINCT FROM NEW.polar_subscription_id
    OR entitlement.polar_catalog_version_id IS DISTINCT FROM NEW.catalog_version_id THEN
  RAISE EXCEPTION 'Polar usage outbox requires an entitlement funded by the exact Polar subscription and catalog';
 END IF;
 RETURN NEW;
END $$;

CREATE TRIGGER marketplace_polar_usage_entitlement_provider_guard_trg
BEFORE INSERT ON marketplace_polar_usage_outbox
FOR EACH ROW EXECUTE FUNCTION marketplace_polar_usage_entitlement_provider_guard();

COMMENT ON COLUMN api_purchase_entitlements.billing_provider IS
 'Funding rail for usage: wallet remains the default; Polar requires separately verified paid-order and active-subscription identities.';
COMMENT ON COLUMN api_purchase_entitlements.polar_subscription_id IS
 'Immutable Polar subscription identity for Polar-funded entitlements; null for wallet-funded entitlements.';
COMMENT ON COLUMN api_purchase_entitlements.polar_catalog_version_id IS
 'Immutable Polar catalog snapshot identity for Polar-funded entitlements; null for wallet-funded entitlements.';
COMMENT ON TABLE marketplace_polar_usage_outbox IS
 'Durable Buyer-scoped Polar usage event outbox. Only Polar-funded entitlements may enqueue events; schema only until a separately reviewed worker is enabled.';
