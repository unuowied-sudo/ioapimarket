-- Protect Polar hosted-checkout creation from browser/network retries.
-- A retry with the same Buyer-scoped key must resolve to the same internal intent.
ALTER TABLE marketplace_alt_payment_intents
  ADD COLUMN IF NOT EXISTS polar_idempotency_key uuid;

CREATE UNIQUE INDEX IF NOT EXISTS marketplace_alt_payment_intents_polar_idempotency_idx
  ON marketplace_alt_payment_intents(customer_id,polar_idempotency_key)
  WHERE payment_method='polar' AND polar_idempotency_key IS NOT NULL;

COMMENT ON COLUMN marketplace_alt_payment_intents.polar_idempotency_key IS
  'Buyer-scoped request idempotency key for Polar checkout creation; uncertain provider outcomes remain attached to this same intent and are never blindly retried.';
