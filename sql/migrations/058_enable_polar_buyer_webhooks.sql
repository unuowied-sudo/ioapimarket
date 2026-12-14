-- Add Polar to the active Buyer intent and durable provider webhook inbox constraints.
-- Keep historical Wise values for audit compatibility; retirement triggers continue to block new Wise references.
ALTER TABLE marketplace_alt_payment_intents
  DROP CONSTRAINT IF EXISTS marketplace_alt_payment_intents_payment_method_check;
ALTER TABLE marketplace_alt_payment_intents
  ADD CONSTRAINT marketplace_alt_payment_intents_payment_method_check
  CHECK(payment_method IN ('polar','paypal','lemon_squeezy','usdt_trc20','usdt_bep20','usdc_solana','payoneer_transfer','wise_transfer'));

ALTER TABLE marketplace_provider_webhook_events
  DROP CONSTRAINT IF EXISTS marketplace_provider_webhook_events_provider_check;
ALTER TABLE marketplace_provider_webhook_events
  ADD CONSTRAINT marketplace_provider_webhook_events_provider_check
  CHECK(provider IN ('polar','lemon_squeezy','payoneer_business','wise_business'));

COMMENT ON CONSTRAINT marketplace_alt_payment_intents_payment_method_check
  ON marketplace_alt_payment_intents IS
  'Active rails include Polar, PayPal, optional Lemon Squeezy, three stablecoin networks, and gated Payoneer; Wise remains historical only.';
