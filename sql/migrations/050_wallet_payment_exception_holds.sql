-- Freeze Buyer wallet spending after signed Lemon Squeezy refund/dispute exceptions.
-- A hold is an operational control; it does not fabricate a ledger reversal.
-- Preserve the related order identity even when a refund/dispute webhook arrives before order_created.
ALTER TABLE marketplace_provider_webhook_events
 ADD COLUMN IF NOT EXISTS related_order_id text;
CREATE INDEX IF NOT EXISTS marketplace_provider_webhook_related_order_idx
 ON marketplace_provider_webhook_events(provider,related_order_id,event_type)
 WHERE related_order_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS marketplace_wallet_payment_holds (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 customer_id uuid NOT NULL REFERENCES marketplace_customers(id) ON DELETE RESTRICT,
 payment_intent_id uuid NOT NULL REFERENCES marketplace_alt_payment_intents(id) ON DELETE RESTRICT,
 provider text NOT NULL CHECK(provider IN ('lemon_squeezy')),
 external_event_id text NOT NULL,
 currency text NOT NULL CHECK(currency IN ('USD','IDR')),
 amount_minor bigint NOT NULL CHECK(amount_minor>0),
 reason text NOT NULL CHECK(length(trim(reason))>0),
 status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','released')),
 created_at timestamptz NOT NULL DEFAULT now(),
 released_at timestamptz,
 released_by uuid REFERENCES admin_users(id) ON DELETE RESTRICT,
 resolution_reference text,
 resolution_note text,
 CONSTRAINT marketplace_wallet_payment_holds_provider_event_unique UNIQUE(provider,external_event_id),
 CONSTRAINT marketplace_wallet_payment_holds_release_state_check CHECK(
  (status='active' AND released_at IS NULL AND released_by IS NULL AND resolution_reference IS NULL AND resolution_note IS NULL)
  OR
  (status='released' AND released_at IS NOT NULL AND released_by IS NOT NULL AND length(trim(COALESCE(resolution_reference,'')))>=3 AND length(trim(COALESCE(resolution_note,'')))>=8)
 )
);
CREATE INDEX IF NOT EXISTS marketplace_wallet_payment_holds_active_customer_idx
 ON marketplace_wallet_payment_holds(customer_id,currency,created_at)
 WHERE status='active';
COMMENT ON TABLE marketplace_wallet_payment_holds IS
 'Blocks Buyer wallet spending after a signed Lemon Squeezy refund/dispute exception until independently documented admin resolution; does not itself reverse funds.';

CREATE OR REPLACE FUNCTION guard_marketplace_wallet_payment_hold_mutation() RETURNS trigger AS $$
BEGIN
 IF TG_OP='INSERT' THEN
  IF NEW.status<>'active' OR NEW.released_at IS NOT NULL OR NEW.released_by IS NOT NULL OR NEW.resolution_reference IS NOT NULL OR NEW.resolution_note IS NOT NULL THEN
   RAISE EXCEPTION 'Wallet payment holds must be created active without release evidence';
  END IF;
  RETURN NEW;
 END IF;
 IF TG_OP='DELETE' THEN
  RAISE EXCEPTION 'Wallet payment holds are durable and cannot be deleted';
 END IF;
 IF OLD.status='released' THEN
  RAISE EXCEPTION 'Released wallet payment holds are immutable';
 END IF;
 IF ROW(NEW.id,NEW.customer_id,NEW.payment_intent_id,NEW.provider,NEW.external_event_id,NEW.currency,NEW.amount_minor,NEW.reason,NEW.created_at)
    IS DISTINCT FROM
    ROW(OLD.id,OLD.customer_id,OLD.payment_intent_id,OLD.provider,OLD.external_event_id,OLD.currency,OLD.amount_minor,OLD.reason,OLD.created_at) THEN
  RAISE EXCEPTION 'Wallet payment hold identity and evidence are immutable';
 END IF;
 IF NEW.status='active' AND (NEW.released_at IS NOT NULL OR NEW.released_by IS NOT NULL OR NEW.resolution_reference IS NOT NULL OR NEW.resolution_note IS NOT NULL) THEN
  RAISE EXCEPTION 'Active wallet payment holds cannot contain release evidence';
 END IF;
 IF NEW.status='released' AND (NEW.released_at IS NULL OR NEW.released_by IS NULL OR length(trim(COALESCE(NEW.resolution_reference,'')))<3 OR length(trim(COALESCE(NEW.resolution_note,'')))<8) THEN
  RAISE EXCEPTION 'Releasing a wallet payment hold requires durable evidence';
 END IF;
 RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS guard_marketplace_wallet_payment_hold_mutation ON marketplace_wallet_payment_holds;
CREATE TRIGGER guard_marketplace_wallet_payment_hold_mutation
 BEFORE INSERT OR UPDATE OR DELETE ON marketplace_wallet_payment_holds
 FOR EACH ROW EXECUTE FUNCTION guard_marketplace_wallet_payment_hold_mutation();
