-- Persist authoritative Polar order verification separately from the checkout reference.
-- This migration intentionally does not grant wallet credit or seller/owner ledger balances.
ALTER TABLE marketplace_alt_payment_intents
  ADD COLUMN IF NOT EXISTS polar_order_id uuid,
  ADD COLUMN IF NOT EXISTS polar_order_verified_at timestamptz;

CREATE UNIQUE INDEX IF NOT EXISTS marketplace_alt_payment_intents_polar_order_id_uq
  ON marketplace_alt_payment_intents(polar_order_id)
  WHERE payment_method='polar' AND polar_order_id IS NOT NULL;

COMMENT ON COLUMN marketplace_alt_payment_intents.polar_order_id IS
  'Authoritative Polar order UUID verified through GET /v1/orders/{id}; not proof of internal wallet settlement by itself.';
COMMENT ON COLUMN marketplace_alt_payment_intents.polar_order_verified_at IS
  'Timestamp when the authoritative Polar API order response matched the Buyer intent; remains in manual review pending ledger reconciliation.';
