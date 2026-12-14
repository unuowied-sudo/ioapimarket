-- Extend the Owner provider-settlement registry to represent Polar's native supplier payout path.
-- Polar Connect settlement is intentionally not a generic bank/PayPal/crypto payout destination.
ALTER TABLE marketplace_owner_settlement_accounts
  DROP CONSTRAINT IF EXISTS marketplace_owner_settlement_accounts_provider_check,
  DROP CONSTRAINT IF EXISTS marketplace_owner_settlement_accounts_payout_method_check;
ALTER TABLE marketplace_owner_settlement_accounts
  ADD CONSTRAINT marketplace_owner_settlement_accounts_provider_check
    CHECK(provider IN ('polar','lemon_squeezy','payoneer_business','wise_business')),
  ADD CONSTRAINT marketplace_owner_settlement_accounts_payout_method_check
    CHECK(payout_method IN ('bank_transfer','paypal','receiving_account','wise_balance','polar_connect'));

ALTER TABLE marketplace_owner_settlement_records
  DROP CONSTRAINT IF EXISTS marketplace_owner_settlement_records_provider_check;
ALTER TABLE marketplace_owner_settlement_records
  ADD CONSTRAINT marketplace_owner_settlement_records_provider_check
    CHECK(provider IN ('polar','lemon_squeezy','payoneer_business','wise_business'));

ALTER TABLE marketplace_provider_webhook_events
  DROP CONSTRAINT IF EXISTS marketplace_provider_webhook_events_provider_check;
ALTER TABLE marketplace_provider_webhook_events
  ADD CONSTRAINT marketplace_provider_webhook_events_provider_check
    CHECK(provider IN ('polar','lemon_squeezy','payoneer_business','wise_business'));

COMMENT ON CONSTRAINT marketplace_owner_settlement_accounts_provider_check
  ON marketplace_owner_settlement_accounts IS
  'Polar supplier payouts are a distinct native settlement path; Wise remains historical only and cannot be reactivated.';
