-- Freeze Buyer wallet spending after signed Lemon Squeezy refund/dispute exceptions.
-- A hold is an operational control; it does not fabricate a ledger reversal.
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
