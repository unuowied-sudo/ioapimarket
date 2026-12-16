-- The quota trigger declared a PL/pgSQL variable named "model" while also selecting the
-- api_listing_pricing.model column. PostgreSQL rejects the ambiguous reference, so every
-- api_purchase_entitlements INSERT (that is, every Buyer purchase) failed. Rename the variables.
CREATE OR REPLACE FUNCTION initialize_marketplace_entitlement_quota() RETURNS trigger AS $$
DECLARE v_model text; v_included integer; v_free integer;
BEGIN
 SELECT p.model,p.included_calls,p.free_calls INTO v_model,v_included,v_free
 FROM marketplace_order_items oi
 JOIN LATERAL (SELECT lp.model,lp.included_calls,lp.free_calls FROM api_listing_pricing lp
  WHERE lp.listing_id=oi.listing_id AND lp.is_active=true ORDER BY lp.created_at DESC LIMIT 1) p ON true
 WHERE oi.id=NEW.order_item_id;
 NEW.call_limit := CASE
  WHEN v_model='freemium' THEN GREATEST(COALESCE(v_included,0),COALESCE(v_free,0))
  WHEN v_model='subscription' THEN COALESCE(v_included,0)
  ELSE 0
 END;
 RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Migration 025 meant to drop the "calls_used <= call_limit" check (per-call and over-limit plans
-- legitimately exceed the initial limit) but named the wrong constraint, so the first paid call on
-- a per-call plan was rejected. Drop it by definition rather than by guessed name.
DO $$
DECLARE c record;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint
            WHERE conrelid='api_purchase_entitlements'::regclass AND contype='c'
              AND pg_get_constraintdef(oid) LIKE '%calls_used <= call_limit%'
  LOOP
    EXECUTE format('ALTER TABLE api_purchase_entitlements DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;
